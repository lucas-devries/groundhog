import { spawnSync } from 'node:child_process'
import * as p from '@clack/prompts'
import { abortGuard } from './abort.ts'
import { board, type Section, showBoard } from './board.ts'
import { claudeAgent } from './claude.ts'
import { systemClock } from './clock.ts'
import { display, guardedWriter, type Position } from './display.ts'
import { driveRun, type RunResult } from './engine.ts'
import { type Exec, herdrReporter } from './herdr.ts'
import { openLog } from './log.ts'
import type { Event } from './run-state.ts'
import { passthrough } from './sandbox.ts'
import { type Ready, start } from './start.ts'
import { frontierState } from './tracker.ts'
import { install, newerVersion, VERSION } from './update.ts'

/** The groundhog as pixel art: one letter per pixel, two pixel rows per line of the terminal. */
const PIXELS = [
  '.BB.......BB.',
  '.BBBBBBBBBBB.',
  'BBBBBBBBBBBBB',
  'BBBDBBBBBDBBB',
  'BBDBDBBBDBDBB',
  'BBBBLLDLLBBBB',
  'BBBBLLLLLBBBB',
  '.BBBBWLWBBBB.',
  '.BBBBWLWBBBB.',
  '..BBBBBBBBB..',
]

/** The 256-colour codes of the pixels: fur, eyes and nose, teeth, snout. Any other letter is empty. */
const PALETTE: Record<string, number> = { B: 137, D: 235, W: 230, L: 180 }

export const MASCOT = `\n${PIXELS.flatMap((top, row) => {
  const bottom = PIXELS[row + 1]
  if (row % 2 || !bottom) return []
  const cells = [...top].map((letter, column) => {
    const upper = PALETTE[letter]
    const lower = PALETTE[bottom[column] ?? '']
    if (upper && lower) return `\x1b[38;5;${upper};48;5;${lower}m▀\x1b[0m`
    if (upper) return `\x1b[38;5;${upper}m▀\x1b[0m`
    return lower ? `\x1b[38;5;${lower}m▄\x1b[0m` : ' '
  })
  return [` ${cells.join('')}`]
}).join('\n')}\n\n`

/** The effects of the process a batch runs in. Behind it: `process`, a fake in tests. */
export interface ProcessAdapter {
  env: NodeJS.ProcessEnv
  stdin: NodeJS.ReadStream
  stdout: NodeJS.WriteStream
  stderr: NodeJS.WriteStream
  /** Listens to a signal, or to `exit` at the end of the process. */
  on(event: NodeJS.Signals | 'exit', listener: (signal: NodeJS.Signals) => void): unknown
  off(event: NodeJS.Signals | 'exit', listener: (signal: NodeJS.Signals) => void): unknown
  /** Ends the process at once. */
  exit(code: number): void
  /** Runs the `herdr` CLI and waits for it. */
  exec: Exec
}

export const systemProcess: ProcessAdapter = {
  env: process.env,
  // Getters: only touching stdin already opens it.
  get stdin() {
    return process.stdin
  },
  get stdout() {
    return process.stdout
  },
  get stderr() {
    return process.stderr
  },
  on: (event, listener) => process.on(event, listener),
  off: (event, listener) => process.off(event, listener),
  exit: (code) => process.exit(code),
  exec: spawnSync,
}

/**
 * Starts a batch over the specs (empty: the human chooses them) and runs it: one run per spec,
 * each with its own log. Returns the exit code of the process.
 */
export async function runSpecs(
  specs: number[],
  io: ProcessAdapter,
  { start: startWith = start, drive = driveRun } = {},
): Promise<number> {
  // Before anything is written: from here on, no failing write to stdout or stderr ends the
  // process. Errors still go to stderr through `console`, which only needs the listener.
  const write = guardedWriter(io.stdout)
  io.stderr.on('error', () => {})
  const output = { output: io.stdout }
  if (io.stdout.isTTY) write(MASCOT)
  p.intro(`groundhog ${VERSION}`, output)
  const herdr = herdrReporter({
    env: io.env,
    isTerminal: io.stdout.isTTY === true,
    write,
    exec: io.exec,
  })
  // On 'exit', so that the pane is also freed after a hard exit or a crash.
  io.on('exit', herdr.release)
  const ready = await startWith({
    directory: process.cwd(),
    specs,
    dialog: { ...p, warn: p.log.warn },
    isTerminal: io.stdin.isTTY === true,
    update: { newerVersion, install },
  })
  if (!ready.ok) {
    if (ready.exitCode === 0) p.outro(ready.message, output)
    else p.cancel(ready.message, output)
    return ready.exitCode
  }
  let shown: BoardOnScreen | undefined
  let result: Awaited<ReturnType<typeof runBatch>>
  try {
    // One board for the whole batch, so the tickets of every spec stay in view.
    const model = io.stdout.isTTY ? board({ color: true }, await plan(ready)) : undefined
    /** Where Ctrl+C on the board goes: the abort of the current run. */
    let interrupt = () => {}
    const screen = model && {
      model,
      ...showBoard(io.stdout, io.stdin, () => interrupt(), model),
      onInterrupt: (to: () => void) => {
        interrupt = to
      },
    }
    shown = screen
    result = await runBatch(ready.specs, (spec, position) =>
      run({ ready, spec, position, io, write, report: herdr.report, shown: screen, drive }),
    )
  } finally {
    // No run works any more: the lock is free while the board waits for the human.
    ready.release()
  }
  const { exitCode, overview } = result
  if (!shown) {
    for (const line of overview) write(`${line}\n`)
    return exitCode
  }
  // A signal while the board waits leaves it like q, so 'exit' still releases Herdr.
  const leave = shown.close
  for (const s of SIGNALS) io.on(s, leave)
  await shown.finish(overview, exitCode)
  for (const s of SIGNALS) io.off(s, leave)
  return exitCode
}

/** The board of the batch on the screen, with where Ctrl+C goes during the current run. */
type BoardOnScreen = ReturnType<typeof showBoard> & {
  model: ReturnType<typeof board>
  onInterrupt: (to: () => void) => void
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * Runs the specs of a batch one after another and stops at the first run that does not end with
 * exit code 0. `run` drives one run and returns its exit code. Returns the exit code of the last
 * run that ran and the overview, one line per spec; a batch of one has no overview.
 */
export async function runBatch(
  specs: number[],
  run: (spec: number, position: Position) => Promise<number>,
): Promise<{ exitCode: number; overview: string[] }> {
  const codes: number[] = []
  let exitCode = 0
  for (const [i, spec] of specs.entries()) {
    exitCode = await run(spec, { index: i + 1, total: specs.length })
    codes.push(exitCode)
    if (exitCode !== 0) break
  }
  const overview = specs.map((spec, i) => `#${spec} ${outcome(codes[i])}`)
  return { exitCode, overview: specs.length > 1 ? overview : [] }
}

/** How the overview names a run's exit code; `undefined` means the run never ran. */
function outcome(exitCode: number | undefined): string {
  if (exitCode === undefined) return 'not started'
  if (exitCode === 0) return 'green'
  if (exitCode === 1) return 'halted'
  return exitCode === 2 ? 'ready-for-human' : 'aborted'
}

/** The specs of a batch with their tickets for the board; a batch of one needs none. */
async function plan({ specs, tracker }: Ready): Promise<Section[]> {
  if (specs.length < 2) return []
  return Promise.all(
    specs.map(async (spec) => ({
      spec,
      // Without the tracker the board shows the spec's tickets only once its run reads them.
      tickets: await tracker.taskGraph(spec).then(
        (tickets) => tickets.map((t) => ({ ...t, state: frontierState(t, tracker.user) })),
        () => [],
      ),
    })),
  )
}

/** Drives one run of the batch with its own log and board; returns its exit code. */
async function run({
  ready,
  spec,
  position,
  io,
  write,
  report,
  shown,
  drive,
}: {
  ready: Ready
  spec: number
  position: Position
  io: ProcessAdapter
  /** Writes to stdout until that fails once. */
  write: (text: string) => void
  /** Gets every event after the display. */
  report: (e: Event) => void
  /** The board of the batch on the screen; without a terminal there is none. */
  shown: BoardOnScreen | undefined
  drive: typeof driveRun
}): Promise<number> {
  let show: (e: Event) => void = () => {}
  /** Leaves the board, so that an error message stays on the normal screen. */
  const close = shown?.close ?? (() => {})
  let receive = (_: NodeJS.Signals) => {}
  try {
    const { directory, config, token } = ready
    const log = openLog({
      directory,
      spec,
      start: systemClock.now(),
      next: (e) => {
        show(e)
        report(e)
      },
    })
    if (shown) {
      // In raw mode Ctrl+C is a byte on stdin; it counts like SIGINT.
      shown.onInterrupt(() => receive('SIGINT'))
      shown.model.next({ logDir: log.path, position })
      show = shown.report
    } else {
      const lines = display({ logDir: log.path, position })
      show = (e) => {
        for (const line of lines(e)) write(`${line}\n`)
      }
    }
    const warn = (text: string) => log.report({ type: 'warning', text, time: systemClock.now() })
    ready.tracker.warnTo(warn)
    const guard = abortGuard({
      clock: systemClock,
      note: warn,
      // Signal during cleanup: out at once; the board cleans up in the 'exit' handler.
      hard: () => {
        ready.release()
        io.exit(130)
      },
    })
    receive = guard.receive
    for (const s of SIGNALS) io.on(s, receive)
    const result = await drive({
      spec,
      choice: ready.choice,
      directory,
      worktree: ready.worktree(spec),
      checks: config.checks,
      setup: config.setup,
      maxAttempts: config.attempts,
      token,
      versions: { groundhog: VERSION, ...ready.versions },
      logDir: log.path,
      tracker: ready.tracker,
      // The same sandbox around sessions and checks; without it no bypass (sandbox.off).
      agent: claudeAgent({ repoUrl: ready.repoUrl, token, sandbox: ready.sandbox }),
      sandbox: ready.sandbox ?? passthrough,
      clock: systemClock,
      report: log.report,
      abort: guard.signal,
    })
    // An abort that came too late for the engine must still keep the next spec from starting.
    const stop = guard.signal.aborted && position.index < position.total
    return exitCodeOf(result) || (stop ? 130 : 0)
  } catch (error) {
    close()
    console.error(`groundhog: run aborted: ${(error as Error).message}`)
    return 1
  } finally {
    for (const s of SIGNALS) io.off(s, receive)
    // Between the runs, Ctrl+C on the board reaches no run.
    shown?.onInterrupt(() => {})
  }
}

/** The exit code of a run that came to an end. */
function exitCodeOf({ halted, tickets }: RunResult): number {
  if (halted === 'aborted') return 130
  if (halted) return 1
  return tickets.some((t) => t.result === 'failed') ? 2 : 0
}
