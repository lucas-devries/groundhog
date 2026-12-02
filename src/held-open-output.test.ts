import { delimiter } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { abortGuard } from './abort.ts'
import { fakeAgent } from './agent.ts'
import { claudeAgent } from './claude.ts'
import { manualClock } from './clock.ts'
import { driveRun, type Event, type RunInput } from './engine.ts'
import { passthrough } from './sandbox.ts'
import { type ClaudeAnswer, fakeClaude, untilHanging } from './testing/fake-claude.ts'
import { type Grandchild, leavesGrandchild } from './testing/process-group.ts'
import { commitFile, throwawayRepo, worktreeOf } from './testing/throwaway-repo.ts'
import { InMemoryTracker } from './tracker.ts'

const MINUTE = 60_000

const grandchildren: Grandchild[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const grandchild of grandchildren.splice(0)) grandchild.kill()
})

/** A command that leaves a process behind which keeps its output open. */
function grandchild() {
  const left = leavesGrandchild()
  grandchildren.push(left)
  return left
}

/** Resolves once the grandchild runs, so that its command is under way. */
const underWay = (left: Grandchild) =>
  vi.waitFor(() => expect(left.pid()).not.toBe(0), { timeout: 5_000 })

const execute = (command: string, signal = new AbortController().signal) =>
  passthrough.execute(command, { directory: process.cwd(), signal })

test('a command whose grandchild keeps the output open resolves shortly after it exits, with its output', async () => {
  const left = grandchild()

  const execution = await execute(`echo out; echo err >&2; ${left.command}; exit 3`)

  expect(execution.exitCode).toBe(3)
  expect(execution.output).toContain('out\n')
  expect(execution.output).toContain('err\n')
  // The grandchild still runs: the command did not wait for it.
  expect(process.kill(left.pid(), 0)).toBe(true)
})

test('a command without such a grandchild delivers its complete output', async () => {
  const execution = await execute(`head -c 5000000 /dev/zero | tr '\\0' x; printf end`)

  expect(execution.output).toHaveLength(5_000_003)
  expect(execution.output.endsWith('xend')).toBe(true)
})

test('an abort ends a hanging command whose grandchild keeps the output open', async () => {
  const left = grandchild()
  const abort = new AbortController()

  const running = execute(`echo out; ${left.command}; sleep 60`, abort.signal)
  await underWay(left)
  abort.abort()

  expect(await running).toMatchObject({ exitCode: 1, output: 'out\n' })
})

/** A Claude adapter against a fake `claude` in the `PATH`, without a sandbox. */
function claude(answers: ClaudeAnswer[]) {
  const fake = fakeClaude(answers)
  vi.stubEnv('PATH', `${fake.directory}${delimiter}${process.env.PATH}`)
  const agent = claudeAgent({
    repoUrl: 'https://github.com/o/r',
    token: 't',
    sandbox: undefined,
    model: 'opus',
    effort: 'high',
  })
  return { agent, calls: fake.calls }
}

test('a session whose output is held open keeps every line, also an unfinished last one', async () => {
  const left = grandchild()
  const { agent } = claude([{ first: left.command, unfinished: 'one\nlast words' }])
  const lines: string[] = []

  await agent.runSession({
    ticket: { number: 2, open: true, labels: [], assignees: [], blockers: [] },
    directory: process.cwd(),
    forkPoint: 'abc',
    signal: new AbortController().signal,
    output: (line) => {
      lines.push(line)
      return line
    },
  })

  expect(lines).toEqual(['one', 'last words'])
})

/** A run over spec 1 with ticket #2 on a manual clock. */
function run(input: Partial<RunInput>) {
  const { clone } = throwawayRepo()
  const clock = manualClock()
  const events: Event[] = []
  const result = driveRun({
    spec: 1,
    choice: { targetBranch: 'main', finish: 'none', model: 'opus', effort: 'high' },
    directory: clone,
    worktree: worktreeOf(clone),
    checks: ['true'],
    maxAttempts: 1,
    tracker: new InMemoryTracker('me', [
      { number: 2, open: true, labels: ['ready-for-agent'], assignees: [], blockers: [] },
    ]),
    agent: claude([]).agent,
    sandbox: passthrough,
    clock,
    report: (e) => events.push(e),
    ...input,
  })
  return { result, clock, events }
}

test('a session held open ends at its time limit, and the run goes on with the next attempt', async () => {
  const left = grandchild()
  const { agent, calls } = claude([{ first: left.command, hangs: true }, { exitCode: 1 }])
  const { result, clock, events } = run({ agent, maxAttempts: 2 })

  await untilHanging(calls)
  clock.advance(60 * MINUTE)
  await result

  expect(calls()).toHaveLength(2)
  expect(calls()[1]?.args[1]).toContain('the session was ended after 60 minutes')
  expect(events.filter((e) => e.type === 'attempt-started').map((e) => e.attempt)).toEqual([1, 2])
})

test('pressing Ctrl+C twice ends a session held open', async () => {
  const left = grandchild()
  const { agent, calls } = claude([{ first: left.command, hangs: true }])
  const guard = abortGuard({ clock: manualClock(), note: () => {}, hard: () => {} })
  const { result } = run({ agent, abort: guard.signal })

  await untilHanging(calls)
  guard.receive('SIGINT')
  guard.receive('SIGINT')

  expect(await result).toMatchObject({ halted: 'aborted' })
})

test('a check held open ends at its time limit', async () => {
  const left = grandchild()
  const agent = fakeAgent([
    ({ directory }) => {
      commitFile(directory, 'a.txt', 'a', 'Implement ticket 2')
      return { success: true }
    },
  ])
  const { result, clock, events } = run({ agent, checks: [`${left.command}; sleep 60`] })

  await underWay(left)
  clock.advance(15 * MINUTE)
  await result

  expect(events).toContainEqual(expect.objectContaining({ type: 'ticket-failed' }))
})

test('a setup command held open ends at its time limit', async () => {
  const left = grandchild()
  const { result, clock } = run({ setup: [`${left.command}; sleep 60`] })

  await underWay(left)
  clock.advance(15 * MINUTE)

  expect(await result).toMatchObject({ halted: 'setup' })
})
