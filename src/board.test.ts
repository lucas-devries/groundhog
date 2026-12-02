import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { expect, test, vi } from 'vitest'
import { board, showBoard } from './board.ts'
import { MINUTE, manualClock } from './clock.ts'
import { MASCOT, MASCOT_WIDTH } from './mascot.ts'
import type { Event } from './run-state.ts'
import { frontierState, type Ticket } from './tracker.ts'

/** The time of every screen, unless a test is about the time; `started` is at the same time. */
const NOW = 0

/** The board's screen after a sequence of events, without colours. */
function screen(events: Event[], width = 60, height = 14, now = NOW): string[] {
  const b = board()
  for (const e of events) b.report(e)
  return b.screen(width, height, now)
}

const ticket = (number: number, part: Partial<Ticket> = {}): Ticket => ({
  number,
  open: true,
  labels: ['ready-for-agent'],
  assignees: [],
  blockers: [],
  ...part,
})
const started: Event = {
  type: 'run-started',
  spec: 25,
  choice: { targetBranch: 'main', finish: 'pr' },
  worktree: '/worktrees/spec-25',
  versions: { groundhog: '1.2.3' },
  time: 0,
}
const graph = (...tickets: Ticket[]): Event => ({
  type: 'task-graph',
  tickets: tickets.map((t) => ({ ...t, state: frontierState(t, 'me') })),
  time: 0,
})
const assistant = (ticket: number, text: string, session = 1): Event => ({
  type: 'session-output',
  ticket,
  session,
  line: JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
  time: 0,
})
/** A tool call of a subagent: exactly one transcript line, without an empty line before it. */
const subagentCall = (ticket: number, command: string): Event => ({
  type: 'session-output',
  ticket,
  session: 1,
  line: JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: 'a',
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] },
  }),
  time: 0,
})
const subagentLine = (command: string) => `  ↳ Subagent · ⏺ Bash ${command}`
const rule = '─'.repeat(60)
/** The separator of an attempt at `width` cells, padded to the full width. */
const separator = (text: string, width = 60) => `━━ ${text} `.padEnd(width, '━')
const KEYS = '↑↓ PgUp/PgDn scroll · ^C abort'
/** The footer: `left`, and the keys right-aligned. */
const footer = (left = '', width = 60) => `${left.padEnd(width - KEYS.length)}${KEYS}`
/** A task-graph line without a title: mark and number left, the state right-aligned. */
const row = (left: string, state: string, width = 60) =>
  `  ${left.padEnd(width - 4 - state.length)}${state}`

test('the header names the run, with a progress bar, the done tickets and the elapsed minutes', () => {
  const b = board()
  b.report({
    ...started,
    spec: 57,
    versions: { groundhog: '0.2.0' },
    time: 5 * MINUTE,
  })
  b.report(graph(ticket(58, { open: false }), ticket(59), ticket(60), ticket(61)))
  // 14 minutes and 59 seconds after the start: only whole minutes count.
  expect(b.screen(72, 14, 20 * MINUTE - 1000)[0]).toBe(
    'groundhog 0.2.0  Spec #57 · main → PR      ███░░░░░░░░░  1/4 done · 14m',
  )
})

/** The header of a board after `events`, at the time `now`. */
const header = (events: Event[], now = NOW, width = 72) =>
  screen(events, width, 14, now)[0] as string

test('the elapsed time in the header grows with the time of the screen, until the run is finished', () => {
  const run = [started, graph(ticket(27))]
  expect(header(run, MINUTE - 1)).toMatch(/ · 0m$/)
  expect(header(run, MINUTE)).toMatch(/ · 1m$/)
  expect(header(run, 75 * MINUTE)).toMatch(/ · 75m$/)
  // The board of a finished batch stays on the screen; the run took no longer for that.
  const end: Event = {
    type: 'run-finished',
    finish: { type: 'none' },
    summary: '',
    time: 3 * MINUTE,
  }
  expect(header([...run, end], 75 * MINUTE)).toMatch(/ · 3m$/)
})

test('in a batch at 72 columns the header keeps the place, the bar and the time', () => {
  const b = board({ position: { index: 1, total: 3 } })
  b.report({ ...started, spec: 57, versions: { groundhog: '0.2.0' } })
  b.report(numbered(4, [1]))
  expect(b.screen(72, 14, 14 * MINUTE)[0]).toBe(
    'groundhog 0.2.0  Spec #57 (1/3) · main → PR ███░░░░░░░░░  1/4 done · 14m',
  )
})

test.each([
  { closed: 0, bar: '░░░░░░░░░░░░' },
  { closed: 2, bar: '████████░░░░' },
  { closed: 3, bar: '████████████' },
])('the bar of the header shows $closed of 3 tickets done as $bar', ({ closed, bar }) => {
  expect(header([started, numbered(3, [1, 2, 3].slice(0, closed))])).toContain(
    `${bar}  ${closed}/3 done`,
  )
})

// The left part takes 37 cells ("Spec #25 (1/2)": 43), the bar with the count 27, the count 13.
test.each([
  {
    what: 'the margin on the right goes first',
    width: 65,
    shown: 'groundhog 1.2.3  Spec #25 · main → PR ░░░░░░░░░░░░  0/0 done · 0m',
  },
  {
    what: 'then the bar',
    width: 64,
    shown: `groundhog 1.2.3  Spec #25 · main → PR${' '.repeat(13)}0/0 done · 0m`,
  },
  {
    what: 'then the end of the left part',
    width: 40,
    shown: 'groundhog 1.2.3  Spec #25… 0/0 done · 0m',
  },
  { what: 'then the count itself', width: 12, shown: ' 0/0 done ·…' },
])('in a narrow window $what', ({ width, shown }) => {
  expect(header([started], NOW, width)).toBe(shown)
})

// At 51 cells, 37 are left for the left part: 27 for "groundhog 1.2.3  Spec #5 · ", then four
// characters of 2 cells and the "…". The fifth character does not fit into the cell that is left.
test.each(['漢', '🎉'])('the header is cut to the width in cells: target branch of %s', (c) => {
  const choice = { targetBranch: c.repeat(20), finish: 'pr' } as const
  expect(header([{ ...started, spec: 5, choice }], NOW, 51)).toBe(
    `groundhog 1.2.3  Spec #5 · ${c.repeat(4)}… 0/0 done · 0m`,
  )
})

test('model and effort follow target branch and finish and are truncated with the left part', () => {
  const choice = { targetBranch: 'main', finish: 'pr', model: 'opus', effort: 'high' } as const
  const fixed = { ...started, choice }

  expect(header([fixed], NOW, 80)).toBe(
    'groundhog 1.2.3  Spec #25 · main → PR · opus · high ░░░░░░░░░░░░  0/0 done · 0m',
  )
  expect(header([fixed], NOW, 59)).toBe(
    'groundhog 1.2.3  Spec #25 · main → PR · opus… 0/0 done · 0m',
  )
})

test('only the model is shown when the effort is not fixed', () => {
  const choice = { targetBranch: 'main', finish: 'pr', model: 'claude-opus-5-5' } as const

  expect(header([{ ...started, choice }], NOW, 100)).toContain('main → PR · claude-opus-5-5 ')
})

test('before the first run the header is empty', () => {
  expect(header([])).toBe('')
})

test('the header of a planned run counts its done tickets before the run reads them', () => {
  const planned = numbered(4, [1])
  const tickets = planned.type === 'task-graph' ? planned.tickets : []
  const b = board({ position: { index: 1, total: 2 } }, [
    { spec: 25, tickets },
    { spec: 31, tickets: [] },
  ])
  // The next run is handed over before its first event: the header still shows the run before.
  b.report(started)
  b.next({ position: { index: 2, total: 2 } })
  expect(b.screen(72, 14, NOW)[0]).toContain('Spec #25 (1/2)')
  expect(b.screen(72, 14, NOW)[0]).toContain('███░░░░░░░░░  1/4 done')
})

test('before the first ticket: header and the task-graph with the state from the tracker', () => {
  expect(
    screen([
      started,
      graph(
        ticket(26, { open: false }),
        ticket(27),
        ticket(28, {
          blockers: [
            { number: 27, open: true },
            { number: 9, open: false },
          ],
        }),
        ticket(29, { labels: ['ready-for-human'] }),
        ticket(30, { labels: [] }),
      ),
    ]),
  ).toEqual([
    'groundhog 1.2.3  Spec #25 · main → PR         1/5 done · 0m',
    '',
    row('✔ #26', 'done'),
    row('· #27', 'waiting'),
    row('○ #28', 'blocked by #27'),
    row('– #29', 'ready-for-human, not touched'),
    row('– #30', 'not released'),
    rule,
    '',
    '',
    '',
    '',
    rule,
    footer(),
  ])
})

test('a ticket goes through its states; the transcripts of every session stay in order', () => {
  const run: Event[] = [started, graph(ticket(27), ticket(28))]
  const state = (...more: Event[]) => {
    run.push(...more)
    // Tall enough for every transcript line of this test.
    return screen(run, 60, 16)
  }
  const attempt = (n: number): Event => ({
    type: 'attempt-started',
    ticket: 27,
    attempt: n,
    of: 3,
    time: 0,
  })
  const verification = (name: string, ok: boolean): Event => ({
    type: 'verification',
    ticket: 27,
    name,
    ok,
    time: 0,
  })

  let s = state({ type: 'ticket-taken', ticket: 27, time: 0 }, attempt(1), assistant(27, 'one'))
  expect(s[2]).toBe(row('▶ #27', 'running'))
  expect(s[3]).toBe(row('· #28', 'waiting'))
  expect(s.slice(5, 9)).toEqual(['', separator('#27 · attempt 1/3'), '', '⏺ one'])
  expect(s.at(-1)).toBe(footer('#27 · 0m'))

  s = state(
    verification('Session successful', true),
    verification('new commit since fork point', false),
    {
      type: 'attempt-finished',
      ticket: 27,
      attempt: 1,
      verifications: [
        { name: 'Session successful', ok: true },
        { name: 'new commit since fork point', ok: false },
      ],
      time: 0,
    },
  )
  expect(s[2]).toBe(row('↻ #27', 'attempt 1/3 failed'))
  expect(s.slice(8, 12)).toEqual([
    '⏺ one',
    '  ✘ new commit since fork point',
    '  ✔ 1 verification green',
    '',
  ])

  // The next attempt follows below the previous one.
  s = state(attempt(2), assistant(27, 'two', 2))
  expect(s[2]).toBe(row('▶ #27', 'attempt 2/3'))
  expect(s.slice(10, 14)).toEqual(['', separator('#27 · attempt 2/3'), '', '⏺ two'])
  expect(s.at(-1)).toBe(footer('#27 · attempt 2 of 3 · 0m'))

  // Pause at the usage limit; the restart of the same attempt is a new session.
  state({
    type: 'session-finished',
    ticket: 27,
    session: 2,
    attempt: 2,
    success: false,
    blocks: [{ tool: 'Bash', command: 'curl example.com', reason: 'refused' }],
    time: 0,
  })
  const reset = new Date(2026, 10, 25, 3, 10).getTime()
  s = state({ type: 'pause', ticket: 27, reset, time: reset - 60_000 })
  expect(s[2]).toBe(row('⏸ #27', 'paused at usage limit until 03:10'))
  s = state({ type: 'continuation', ticket: 27, session: 3, time: 0 }, assistant(27, 'three', 3), {
    type: 'continuation-fell-back',
    ticket: 27,
    session: 3,
    time: 0,
  })
  expect(s[2]).toBe(row('▶ #27', 'attempt 2/3'))
  expect(s.slice(5, 14)).toEqual([
    '',
    '⏺ two',
    '  ⛔ Block: Bash curl example.com',
    '  ⏸ Usage limit reached, pause until 03:10',
    '',
    separator('#27 · attempt 2/3 · continuation'),
    '',
    '⏺ three',
    '  ↻ Continuation not possible, the session started fresh',
  ])

  s = state(
    { type: 'ticket-done', ticket: 27, commit: 'abc1234def', attempts: 2, time: 0 },
    graph(ticket(27, { open: false }), ticket(28)),
  )
  expect(s[2]).toBe(row('✔ #27', 'done in attempt 2'))
})

test('a ticket that failed for good shows its reason and blocks its dependents', () => {
  const s = screen([
    started,
    graph(ticket(27), ticket(28, { blockers: [{ number: 27, open: true }] })),
    { type: 'ticket-taken', ticket: 27, time: 0 },
    { type: 'ticket-failed', ticket: 27, attempts: 3, verification: 'Check: npm test', time: 0 },
    graph(
      ticket(27, { labels: ['ready-for-human'] }),
      ticket(28, { blockers: [{ number: 27, open: true }] }),
    ),
  ])
  expect(s.slice(2, 4)).toEqual([
    row('✘ #27', 'ready-for-human · Check: npm test'),
    row('○ #28', 'blocked by #27'),
  ])
})

test('each attempt starts below an empty line with a separator that names ticket, title and attempt', () => {
  const s = screen(
    [
      started,
      graph(ticket(59, { title: 'Old title' })),
      graph(ticket(59, { title: 'Persist theme in local storage' })),
      { type: 'attempt-started', ticket: 59, attempt: 2, of: 3, time: 0 },
    ],
    72,
  )
  expect(s.slice(4, 6)).toEqual([
    '',
    '━━ #59 Persist theme in local storage · attempt 2/3 ━━━━━━━━━━━━━━━━━━━━',
  ])
})

test.each(['漢', '🎉'])('the separator wraps and is padded in terminal cells: title of %s', (c) => {
  const run: Event[] = [
    started,
    graph(ticket(27, { title: c.repeat(5) })),
    { type: 'attempt-started', ticket: 27, attempt: 1, of: 3, time: 0 },
  ]
  // 7 cells before the title, 10 for the title, 15 behind it.
  expect(screen(run, 40)[5]).toBe(`━━ #27 ${c.repeat(5)} · attempt 1/3 ${'━'.repeat(8)}`)
  expect(screen(run, 16).slice(5, 8)).toEqual(['━━ #27', `   ${c.repeat(5)} ·`, '   attempt 1/3 ━'])
})

test('a separator follows the width of the window, and has no gap for a missing title', () => {
  const b = board()
  b.report(started)
  b.report({ type: 'attempt-started', ticket: 27, attempt: 1, of: 3, time: 0 })
  for (const width of [40, 30])
    expect(b.screen(width, 14, NOW)).toContain(separator('#27 · attempt 1/3', width))
})

test('a separator longer than 6 rows ends in …, with nothing padded behind it', () => {
  const s = screen(
    [
      started,
      graph(ticket(27, { title: 'word '.repeat(30) })),
      { type: 'attempt-started', ticket: 27, attempt: 1, of: 3, time: 0 },
    ],
    14,
    20,
  )
  expect(s.filter((l) => l.endsWith('…') && l.startsWith('   word'))).toEqual(['   word word…'])
})

test('empty lines set apart the transcript, also right below the separator of an attempt', () => {
  const s = screen(
    [
      started,
      graph(ticket(27)),
      { type: 'attempt-started', ticket: 27, attempt: 1, of: 3, time: 0 },
      assistant(27, 'Tests are green.\n  npm test'),
      subagentCall(27, 'git diff'),
    ],
    60,
    14,
  )
  expect(s.slice(4, 10)).toEqual([
    '',
    separator('#27 · attempt 1/3'),
    '',
    '⏺ Tests are green.',
    '    npm test',
    subagentLine('git diff'),
  ])
})

test('a line wider than the window wraps, its further rows indented under its beginning', () => {
  const s = screen(
    [
      started,
      assistant(27, 'Tests are green. I will commit and then start the code review.'),
      subagentCall(27, 'npm test -- --reporter verbose theme'),
    ],
    30,
  )
  expect(s.slice(3, 9)).toEqual([
    '',
    '⏺ Tests are green. I will',
    '  commit and then start the',
    '  code review.',
    '  ↳ Subagent · ⏺ Bash npm test',
    '    -- --reporter verbose',
  ])
})

test('the transcript shows the push and how each ticket ended', () => {
  const run: Event[] = [started, graph(ticket(27), ticket(28))]
  /** Reports one more event and reads the last transcript line from the screen. */
  const lastLineAfter = (e: Event, width = 60) => {
    run.push(e)
    // Between the rule below the task-graph and the one above the footer.
    return screen(run, width).slice(5, -2).findLast(Boolean)
  }

  expect(lastLineAfter({ type: 'push', branch: 'spec/25', commit: 'abc1234def', time: 0 })).toBe(
    '  ↑ spec/25 pushed: abc1234',
  )
  expect(
    lastLineAfter({ type: 'ticket-done', ticket: 27, commit: 'abc1234def', attempts: 2, time: 0 }),
  ).toBe('✔ #27 done in attempt 2 · commit abc1234')
  const failed: Event = {
    type: 'ticket-failed',
    ticket: 28,
    attempts: 3,
    verification: 'Check: npm test',
    time: 0,
  }
  // Wide enough that the line is not truncated.
  expect(lastLineAfter(failed, 100)).toBe(
    '✘ #28 failed for good after 3 attempts (red: Check: npm test) → ready-for-human',
  )
})

test('the output of a red check stands under its red line', () => {
  const s = screen([
    started,
    graph(ticket(27)),
    {
      type: 'verification',
      ticket: 27,
      name: 'Check: npm test',
      ok: false,
      command: 'npm test',
      output: 'FAIL src/theme.test.ts\n\n  expected 1\n',
      time: 0,
    },
  ])

  expect(s.slice(4, 8)).toEqual([
    '  ✘ Check: npm test',
    '  │ FAIL src/theme.test.ts',
    '  │   expected 1',
    '',
  ])
})

test('the lines of a tool result stand below each other under their call', () => {
  const recording = readFileSync(
    new URL('./testing/recordings/claude-session-edit.jsonl', import.meta.url),
    'utf8',
  )
  const output = recording
    .split('\n')
    .map((line): Event => ({ type: 'session-output', ticket: 27, session: 1, line, time: 0 }))
  // Wide enough that the call stays one row.
  const s = screen([started, ...output], 200, 200)

  const call = s.findIndex((l) => l.startsWith('⏺ Bash node --test'))
  expect(s.slice(call + 1, call + 6)).toEqual([
    '  ⎿ ✔ fizzbuzz (0.280584ms)',
    '    ℹ tests 1',
    '    ℹ suites 0',
    '    … +7 lines',
    '',
  ])
})

/** The task-graph lines of the top, between the header and the rule. */
const graphLines = (s: string[]) => s.slice(2, s.indexOf(rule))
/** Tickets 1 to `count`, the ones in `closed` already done. */
const numbered = (count: number, closed: number[] = []) =>
  graph(
    ...Array.from({ length: count }, (_, i) => ticket(i + 1, { open: !closed.includes(i + 1) })),
  )

test('more tickets than half the window: done tickets are left out first, in tracker order', () => {
  // Half of 14 lines: header, blank and five lines of task-graph.
  const s = screen([started, numbered(7, [1, 3, 4])])
  expect(s.slice(0, 8)).toEqual([
    'groundhog 1.2.3  Spec #25 · main → PR         3/7 done · 0m',
    '',
    row('· #2', 'waiting'),
    row('· #5', 'waiting'),
    row('· #6', 'waiting'),
    row('· #7', 'waiting'),
    '  … 3 more tickets',
    rule,
  ])
  expect(s).toHaveLength(14)
})

test('only as many done tickets are left out as needed; tickets that just fit all stay', () => {
  // Half of 15 lines is seven: header, blank and five lines of task-graph.
  expect(graphLines(screen([started, numbered(5, [1, 2])], 60, 15))).toEqual([
    row('✔ #1', 'done'),
    row('✔ #2', 'done'),
    row('· #3', 'waiting'),
    row('· #4', 'waiting'),
    row('· #5', 'waiting'),
  ])
  expect(graphLines(screen([started, numbered(6, [1, 2, 3])], 60, 15))).toEqual([
    row('✔ #1', 'done'),
    row('· #4', 'waiting'),
    row('· #5', 'waiting'),
    row('· #6', 'waiting'),
    '  … 2 more tickets',
  ])
})

test('running, paused and failed tickets are never left out', () => {
  const attempt = (ticket: number): Event => ({
    type: 'attempt-started',
    ticket,
    attempt: 1,
    of: 3,
    time: 0,
  })
  const reset = new Date(2026, 10, 25, 3, 10).getTime()
  const run: Event[] = [
    started,
    numbered(9),
    attempt(2),
    { type: 'ticket-done', ticket: 2, commit: 'abc1234def', attempts: 1, time: 0 },
    attempt(6),
    { type: 'ticket-failed', ticket: 6, attempts: 3, verification: 'Check: npm test', time: 0 },
    attempt(7),
    { type: 'pause', ticket: 7, reset, time: reset - 60_000 },
    attempt(8),
    { type: 'verification', ticket: 8, name: 'Check: npm test', ok: false, time: 0 },
    attempt(9),
  ]
  const kept = [
    row('✘ #6', 'ready-for-human · Check: npm test'),
    row('⏸ #7', 'paused at usage limit until 03:10'),
    row('↻ #8', 'attempt 1/3 failed'),
    row('▶ #9', 'running'),
  ]
  // The ticket done in this run goes before the waiting ones.
  expect(graphLines(screen(run, 60, 16))).toEqual([
    row('· #1', 'waiting'),
    ...kept,
    '  … 4 more tickets',
  ])
  // Even where half the window is not enough for them.
  const s = screen(run, 60, 10)
  expect(graphLines(s)).toEqual([...kept, '  … 5 more tickets'])
  expect(s).toHaveLength(10)
})

test('warnings and the summary line count towards half the window', () => {
  const warning = (n: number): Event => ({ type: 'warning', text: `warning ${n}`, time: 0 })
  const s = screen([started, numbered(8), warning(1)], 60, 12)
  expect(s.slice(2, 7)).toEqual([
    row('· #1', 'waiting'),
    row('· #2', 'waiting'),
    '  … 6 more tickets',
    '⚠ warning 1',
    rule,
  ])
  const crowded = screen([started, numbered(8), ...[1, 2, 3, 4, 5].map(warning)], 60, 12)
  // The oldest give way, so that a wait for GitHub stays visible.
  expect(crowded.slice(2, 7)).toEqual([
    '  … 8 more tickets',
    '⚠ warning 3',
    '⚠ warning 4',
    '⚠ warning 5',
    rule,
  ])
  expect(crowded).toHaveLength(12)
})

test('where the tickets that must stay fill the cap, no warning is shown', () => {
  const s = screen(
    [
      started,
      numbered(3),
      ...[1, 2, 3].map(
        (n): Event => ({ type: 'attempt-started', ticket: n, attempt: 1, of: 3, time: 0 }),
      ),
      { type: 'warning', text: 'warning', time: 0 },
    ],
    60,
    8,
  )
  expect(s.filter((line) => line.startsWith('⚠'))).toEqual([])
})

test('warnings of the engine stand above the transcript', () => {
  const s = screen([
    started,
    graph(ticket(27)),
    { type: 'warning', text: 'Comment on #27 failed: offline', time: 0 },
  ])
  expect(s.slice(3, 5)).toEqual(['⚠ Comment on #27 failed: offline', rule])
})

test('the transcript shows its end, the screen always fits the window exactly', () => {
  const long = 'x'.repeat(100)
  const lines = Array.from({ length: 20 }, (_, i) => subagentCall(27, `line ${i + 1}`))
  const run: Event[] = [
    started,
    graph(ticket(27)),
    { type: 'ticket-taken', ticket: 27, time: 0 },
    { type: 'attempt-started', ticket: 27, attempt: 1, of: 3, time: 0 },
    ...lines,
    subagentCall(27, long),
  ]
  const b = board()
  for (const e of run) b.report(e)

  const s = b.screen(40, 10, NOW)
  expect(s).toHaveLength(10)
  expect(s.every((l) => l.length <= 40)).toBe(true)
  expect(s.slice(4, 9)).toEqual([
    '  ↳ Subagent · ⏺ Bash',
    `    ${'x'.repeat(36)}`,
    `    ${'x'.repeat(36)}`,
    `    ${'x'.repeat(28)}`,
    '─'.repeat(40),
  ])

  // A smaller window: nothing overflows, not even the task-graph.
  expect(b.screen(18, 3, NOW)).toEqual(['gro… 0/1 done · 0m', '─'.repeat(18), '#27 · 0m  ^C abort'])
})

// 33 cells are left behind the hanging indent: 16 characters of 2 cells, and one cell stays empty.
test.each([
  { what: 'double-width characters', c: '漢' },
  { what: 'emoji', c: '🎉' },
  { what: 'emoji of several code points', c: '👨‍👩‍👧' },
  { what: 'flags', c: '🇩🇪' },
  { what: 'emoji with a variation selector', c: '❤️' },
])('a long word wraps in terminal cells without cutting a character: $what', ({ c }) => {
  const s = screen([started, subagentCall(27, c.repeat(20))], 37)
  expect(s.slice(3, 7)).toEqual([
    '  ↳ Subagent · ⏺ Bash',
    `    ${c.repeat(16)}`,
    `    ${c.repeat(4)}`,
    '',
  ])
})

test.each(['漢', '🎉'])('words of %s wrap between them, measured in cells', (c) => {
  // 18 cells behind the marker: two words of 8 cells and the space between them take 17.
  const word = c.repeat(4)
  const s = screen([started, assistant(27, `${word} ${word} ${word}`)], 20)
  expect(s.slice(3, 7)).toEqual(['', `⏺ ${word} ${word}`, `  ${word}`, ''])
})

test.each([
  {
    what: 'an indented line of text',
    text: 'Run:\n  npm test -- theme',
    rows: ['    npm test --', '    theme'],
  },
  { what: 'a list item', text: 'Open:\n- the board test', rows: ['  - the board', '  test'] },
])('further rows start under the beginning of $what', ({ text, rows }) => {
  expect(screen([started, assistant(27, text)], 16).slice(5, 7)).toEqual(rows)
})

test.each([
  {
    what: 'a block',
    event: {
      type: 'session-finished',
      ticket: 27,
      session: 1,
      attempt: 1,
      success: false,
      blocks: [{ tool: 'Bash', command: 'curl example.com', reason: 'refused' }],
      time: 0,
    },
    rows: ['  ⛔ Block: Bash curl', '     example.com'],
  },
  {
    what: 'the line number of a diff',
    event: {
      type: 'session-output',
      ticket: 27,
      session: 1,
      line: JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', content: '' }] },
        tool_use_result: {
          filePath: 'a.txt',
          structuredPatch: [{ oldStart: 1, newStart: 1, lines: ['+return the saved theme'] }],
        },
      }),
      time: 0,
    },
    rows: ['       1 + return the', '           saved theme'],
  },
] as { what: string; event: Event; rows: string[] }[])(
  'further rows start behind the mark of $what',
  ({ event, rows }) => {
    const s = screen([started, event], 22)
    const first = s.indexOf(rows[0] as string)
    expect(s.slice(first, first + 2)).toEqual(rows)
  },
)

test('one line takes at most 6 rows, the last of them ending in …', () => {
  const transcript = (text: string) => screen([started, assistant(27, text)], 12, 16).slice(3, 11)
  // 10 cells behind the marker: 60 characters just fit.
  const row = `  ${'x'.repeat(10)}`
  const full = ['', `⏺ ${'x'.repeat(10)}`, row, row, row, row]
  expect(transcript('x'.repeat(60))).toEqual([...full, row, ''])
  for (const length of [61, 100_000])
    expect(transcript('x'.repeat(length))).toEqual([...full, `  ${'x'.repeat(9)}…`, ''])
  // Also where the sixth row would not be full.
  expect(transcript('words '.repeat(20))).toEqual([
    '',
    '⏺ words',
    ...Array<string>(4).fill('  words'),
    '  words…',
    '',
  ])
})

test('resizing the window reflows the transcript', () => {
  const b = board()
  b.report(started)
  b.report(assistant(27, 'Tests are green. I will commit.'))
  const rows = (width: number) => b.screen(width, 14, NOW).slice(3, 7)
  expect(rows(19)).toEqual(['', '⏺ Tests are green.', '  I will commit.', ''])
  expect(rows(40)).toEqual(['', '⏺ Tests are green. I will commit.', '', ''])
  expect(rows(14)).toEqual(['', '⏺ Tests are', '  green. I', '  will commit.'])
})

test('with colours, every row of a wrapped line carries its colour', () => {
  const b = board({ color: true })
  b.report(started)
  b.report({ type: 'push', branch: 'spec/25-theme', commit: 'abc1234def', time: 0 })
  expect(b.screen(24, 14, NOW).slice(3, 5)).toEqual([
    '\x1b[2m  ↑ spec/25-theme\x1b[0m',
    '\x1b[2m    pushed: abc1234\x1b[0m',
  ])
})

test('with colours and room, the mascot stands right of the header and the task-graph', () => {
  const plain = (l: string) => stripVTControlCharacters(l)
  const withMascot = (color: boolean, width: number, height: number) => {
    const b = board({ color })
    b.report(started)
    b.report(graph(ticket(27, { title: 'Theme' })))
    return b.screen(width, height, NOW)
  }
  const s = withMascot(true, 80, 20)
  // Header, empty line and one ticket are fewer lines than the mascot: the rule comes after it.
  MASCOT.forEach((line, i) => {
    expect(s[i]?.endsWith(line)).toBe(true)
  })
  expect(plain(s[MASCOT.length] as string)).toBe('─'.repeat(80))
  const beside = 80 - MASCOT_WIDTH - 2
  expect(plain(s[0] as string).slice(0, beside)).toMatch(
    /^groundhog 1\.2\.3 {2}Spec #25.* 0\/1 done · \d+m$/,
  )
  expect(plain(s[2] as string).slice(0, beside)).toMatch(/^ {2}· #27 {2}Theme +waiting {2}$/)
  // No line is wider than the window.
  expect(Math.max(...s.map((l) => plain(l).length))).toBe(80)
  // Without colours, in a narrow or in a low window the board goes without it.
  for (const [color, width, height] of [
    [false, 80, 20],
    [true, 69, 20],
    [true, 80, 9],
  ] as const)
    expect(withMascot(color, width, height).join('')).not.toContain('▀')
})

test('the board holds the last 10,000 transcript lines and drops older ones', () => {
  const b = board()
  b.report(started)
  for (let i = 1; i <= 10_001; i++) b.report(subagentCall(27, `line ${i}`))
  b.report({ type: 'verification', ticket: 27, name: 'Check: npm test', ok: false, time: 0 })

  // A window taller than the limit shows everything the board holds.
  const s = b.screen(60, 10_010, NOW)
  expect(s).toContain(subagentLine('line 3'))
  expect(s).not.toContain(subagentLine('line 2'))
  expect(s.filter((l) => l.startsWith('  ↳') || l.startsWith('  ✘')).length).toBe(10_000)
})

/** Bytes as terminals send them. */
const KEY = {
  up: '\x1b[A',
  down: '\x1b[B',
  pageUp: '\x1b[5~',
  pageDown: '\x1b[6~',
  home: '\x1b[H',
  end: '\x1b[F',
}

/**
 * A board with the transcript lines 1 to `count`, in a window of 60 × 10: four lines of top,
 * four of transcript, rule and footer.
 */
function scrollable(count = 20) {
  const b = board()
  b.report(started)
  b.report(graph(ticket(27)))
  let n = 0
  const say = (more: number) => {
    for (let i = 0; i < more; i++) b.report(subagentCall(27, `line ${++n}`))
  }
  say(count)
  const view = (height = 10) => b.screen(60, height, NOW)
  /** Numbers of the transcript lines on the screen. */
  const shown = (height = 10) =>
    view(height)
      .flatMap((l) => l.match(/⏺ Bash line (\d+)$/)?.[1] ?? [])
      .map(Number)
  view()
  return { b, say, view, shown }
}

test('↑ and ↓ scroll the transcript by one line; the top of the board stays', () => {
  const { b, view, shown } = scrollable()
  const top = view().slice(0, 4)
  b.input(KEY.up)
  b.input(Buffer.from(KEY.up))
  expect(shown()).toEqual([15, 16, 17, 18])
  expect(view().slice(0, 4)).toEqual(top)
  b.input(KEY.down)
  expect(shown()).toEqual([16, 17, 18, 19])
})

/**
 * A board with a short line, one that takes four rows and another short one, in a window of 12 × 8
 * with room for three rows of the transcript.
 */
function wrapped() {
  const b = board()
  b.report(started)
  for (const text of ['one', 'aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd', 'two'])
    b.report(assistant(27, text))
  const shown = (width = 12) => b.screen(width, 8, NOW).slice(3, 6)
  shown()
  return { b, shown }
}

test('scrolling moves by rows, also through a wrapped line', () => {
  const { b, shown } = wrapped()
  expect(shown()).toEqual(['  dddddddddd', '', '⏺ two'])
  b.input(KEY.up)
  expect(shown()).toEqual(['  cccccccccc', '  dddddddddd', ''])
  b.input(KEY.up + KEY.up)
  expect(shown()).toEqual(['⏺ aaaaaaaaaa', '  bbbbbbbbbb', '  cccccccccc'])
  b.input(KEY.up)
  expect(shown()).toEqual(['', '⏺ aaaaaaaaaa', '  bbbbbbbbbb'])
  b.input(KEY.down + KEY.down)
  expect(shown()).toEqual(['  bbbbbbbbbb', '  cccccccccc', '  dddddddddd'])
  // A page is the height of the transcript minus one row.
  b.input(KEY.pageUp)
  expect(shown()).toEqual(['', '⏺ aaaaaaaaaa', '  bbbbbbbbbb'])
  b.input(KEY.pageDown)
  expect(shown()).toEqual(['  bbbbbbbbbb', '  cccccccccc', '  dddddddddd'])
  b.input(KEY.home)
  expect(shown()).toEqual(['', '⏺ one', ''])
  b.input(KEY.end)
  expect(shown()).toEqual(['  dddddddddd', '', '⏺ two'])
})

test('a place inside a wrapped line survives new lines and a resize; the count is one of lines', () => {
  const { b, shown } = wrapped()
  b.input(KEY.up + KEY.up + KEY.up)
  const kept = ['⏺ aaaaaaaaaa', '  bbbbbbbbbb', '  cccccccccc']
  b.input(KEY.down)
  expect(shown()).toEqual(['  bbbbbbbbbb', '  cccccccccc', '  dddddddddd'])
  // An empty line and a text of two rows: two new lines.
  b.report(assistant(27, 'eeeeeeeeee ffffffffff'))
  expect(shown()).toEqual(['  bbbbbbbbbb', '  cccccccccc', '  dddddddddd'])
  expect(b.screen(60, 8, NOW).at(-1)).toContain('↓ 2 new lines')
  // Wide enough for two words per row: the second row of the same line is on top.
  expect(shown(23)).toEqual(['  cccccccccc dddddddddd', '', '⏺ two'])
  // So wide that the line takes one row: it is on top.
  expect(shown(60)).toEqual(['⏺ aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd', '', '⏺ two'])
  expect(shown()).toEqual(['  bbbbbbbbbb', '  cccccccccc', '  dddddddddd'])
  b.input(KEY.up)
  expect(shown()).toEqual(kept)
})

test('after a resize that took rows away, one key still moves by one row', () => {
  const { b, shown } = wrapped()
  b.input(KEY.up + KEY.up)
  expect(shown()).toEqual(['  bbbbbbbbbb', '  cccccccccc', '  dddddddddd'])
  shown(60)
  b.input(KEY.up)
  expect(shown(60)[1]).toBe('⏺ aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd')
})

test('PgUp and PgDn page by the transcript height minus one, Home and End jump to the ends', () => {
  const { b, shown } = scrollable()
  b.input(KEY.pageUp)
  expect(shown()).toEqual([14, 15, 16, 17])
  b.input(KEY.pageUp)
  expect(shown()).toEqual([11, 12, 13, 14])
  b.input(KEY.pageDown)
  expect(shown()).toEqual([14, 15, 16, 17])
  b.input(KEY.home)
  expect(shown()).toEqual([1, 2, 3, 4])
  b.input(KEY.up)
  b.input(KEY.pageUp)
  expect(shown()).toEqual([1, 2, 3, 4])
  b.input(KEY.end)
  expect(shown()).toEqual([17, 18, 19, 20])
})

test('keys in the variants of other terminals, also several in one chunk', () => {
  const { b, shown } = scrollable()
  b.input('\x1bOA\x1bOA')
  expect(shown()).toEqual([15, 16, 17, 18])
  b.input('\x1bOB')
  expect(shown()).toEqual([16, 17, 18, 19])
  for (const [home, end] of [
    ['\x1bOH', '\x1bOF'],
    ['\x1b[1~', '\x1b[4~'],
    ['\x1b[7~', '\x1b[8~'],
  ] as const) {
    b.input(home)
    expect(shown()).toEqual([1, 2, 3, 4])
    b.input(end)
    expect(shown()).toEqual([17, 18, 19, 20])
  }
})

test('unknown bytes are ignored', () => {
  const { b, view } = scrollable()
  b.input(KEY.up)
  const before = view()
  // Letters, Ctrl+C, a bare Escape, ← →, Delete, Shift+↑ and F5.
  for (const bytes of ['jkq G', '\x03', '\x1b', '\x1b[D\x1b[C', '\x1b[3~', '\x1b[1;2A', '\x1b[15~'])
    b.input(bytes)
  b.input(Buffer.from([0xff, 0x00]))
  expect(view()).toEqual(before)
})

test('while scrolled up the view stays put and the footer counts the new lines', () => {
  const { b, say, view, shown } = scrollable()
  b.report({ type: 'ticket-taken', ticket: 27, time: 0 })
  say(1)
  view()
  expect(view().at(-1)).toBe(footer('#27 · 0m'))
  b.input(KEY.pageUp)
  const kept = shown()
  // No room for all keys beside the hint: only the abort key stays.
  const hint = (count: string) => `#27 · 0m · ↓ ${count} · End to follow`
  expect(view().at(-1)).toBe(`${hint('0 new lines').padEnd(52)}^C abort`)
  say(1)
  expect(view().at(-1)).toContain(hint('1 new line'))
  say(6)
  expect(shown()).toEqual(kept)
  expect(view().at(-1)).toContain(hint('7 new lines'))
  expect(b.screen(80, 10, NOW).at(-1)).toBe(footer(hint('7 new lines'), 80))
})

test('reaching the end by scrolling or End follows the live end again', () => {
  const { b, say, view, shown } = scrollable()
  for (const back of [KEY.end, KEY.down + KEY.down, KEY.pageDown]) {
    b.input(KEY.up + KEY.up)
    say(0)
    b.input(back)
    expect(view().at(-1)).toBe(footer())
  }
  // Counting starts again with the next scroll.
  b.input(KEY.up)
  say(2)
  b.input(KEY.end)
  say(1)
  expect(shown()).toEqual([20, 21, 22, 23])
  b.input(KEY.up)
  expect(view().at(-1)).toBe(`${'↓ 0 new lines · End to follow'.padEnd(52)}^C abort`)
})

test('a transcript that fits the window has nothing to scroll', () => {
  const { b, say, view, shown } = scrollable(3)
  b.input(KEY.up + KEY.pageUp + KEY.home)
  expect(view().at(-1)).toBe(footer())
  say(2)
  expect(shown()).toEqual([2, 3, 4, 5])
})

test('scrolling up in a window grown to fit the whole transcript follows the live end', () => {
  for (const key of [KEY.up, KEY.pageUp, KEY.home]) {
    const { b, view } = scrollable()
    b.input(KEY.up)
    view(30)
    b.input(key)
    expect(view(30).at(-1)).toBe(footer())
  }
})

test('resizing while scrolled up keeps the topmost transcript line', () => {
  const { b, view, shown } = scrollable()
  b.input(KEY.pageUp)
  expect(shown(8)).toEqual([14, 15])
  expect(shown(13)).toEqual([14, 15, 16, 17, 18, 19, 20])
  expect(shown(18)).toEqual([14, 15, 16, 17, 18, 19, 20])
  expect(view(18).at(-1)).toContain('End to follow')
  expect(shown()).toEqual([14, 15, 16, 17])
  // Pages follow the height of the window as it is now.
  view(12)
  b.input(KEY.pageUp)
  expect(shown(12)).toEqual([9, 10, 11, 12, 13, 14])
})

test('dropping old lines at the limit while scrolled up keeps the visible text where possible', () => {
  const { b, say, shown } = scrollable(10_000)
  b.input(KEY.home)
  b.input(KEY.pageDown + KEY.pageDown)
  expect(shown()).toEqual([7, 8, 9, 10])
  say(4)
  expect(shown()).toEqual([7, 8, 9, 10])
  // The visible lines themselves are dropped: the oldest ones left take their place.
  say(5)
  expect(shown()).toEqual([10, 11, 12, 13])
})

test('dropping old lines at the limit keeps a place inside a wrapped line', () => {
  const b = board()
  b.report(started)
  b.report(subagentCall(27, 'first'))
  b.report(subagentCall(27, 'x'.repeat(100)))
  for (let i = 1; i <= 9_998; i++) b.report(subagentCall(27, `line ${i}`))
  const shown = () => b.screen(40, 8, NOW).slice(3, 6)
  shown()
  b.input(KEY.home + KEY.down + KEY.down + KEY.down)
  const kept = [`    ${'x'.repeat(36)}`, `    ${'x'.repeat(28)}`, '  ↳ Subagent · ⏺ Bash line 1']
  expect(shown()).toEqual(kept)
  b.report(subagentCall(27, 'one more'))
  expect(shown()).toEqual(kept)
  // The wrapped line is dropped: the oldest one left takes its place, from its first row.
  b.report(subagentCall(27, 'and another'))
  expect(shown()[0]).toBe('  ↳ Subagent · ⏺ Bash line 1')
})

test('with colours, truncation is ANSI-safe', () => {
  const b = board({ color: true })
  b.report(started)
  const [header] = b.screen(12, 3, NOW)
  expect(header).toBe('\x1b[1m 0/0 done ·…\x1b[0m')
})

test('with colours, a cut between double-width characters keeps every colour sequence', () => {
  const b = board({ color: true })
  b.report(started)
  b.report(graph(ticket(27, { title: '漢字漢字' })))
  // Five cells are left for the title: two characters and the "…".
  expect(b.screen(25, 14, NOW)[2]).toBe('  \x1b[2m·\x1b[0m #27  漢字…  \x1b[2mwaiting\x1b[0m')
})

test.each([
  { total: 3, spec: 'Spec #25 (2/3) ·' },
  { total: 1, spec: 'Spec #25 ·' },
])('in a batch of $total the board header shows "$spec"', ({ total, spec }) => {
  const b = board({ position: { index: Math.min(2, total), total } })
  b.report(started)
  expect(b.screen(80, 14, NOW)[0]).toContain(spec)
})

test('in a batch one board shows every spec with its tickets and keeps them from run to run', () => {
  const planned = (graphEvent: Event) =>
    graphEvent.type === 'task-graph' ? graphEvent.tickets : []
  const b = board({ position: { index: 1, total: 2 } }, [
    { spec: 25, tickets: planned(graph(ticket(27), ticket(28))) },
    {
      spec: 31,
      tickets: planned(graph(ticket(32), ticket(33, { blockers: [{ number: 32, open: true }] }))),
    },
  ])
  const second: Event = { ...started, spec: 31 }
  for (const e of [
    started,
    graph(ticket(27), ticket(28)),
    { type: 'ticket-taken', ticket: 27, time: 0 },
    { type: 'attempt-started', ticket: 27, attempt: 1, of: 3, time: 0 },
  ] as Event[])
    b.report(e)
  expect(b.screen(80, 20, NOW).slice(0, 12)).toEqual([
    'groundhog 1.2.3  Spec #25 (1/2) · main → PR         ░░░░░░░░░░░░  0/2 done · 0m',
    '',
    'Spec #25',
    row('▶ #27', 'running', 80),
    row('· #28', 'waiting', 80),
    'Spec #31',
    row('· #32', 'waiting', 80),
    row('○ #33', 'blocked by #32', 80),
    '─'.repeat(80),
    '━━ Spec #25',
    '',
    separator('#27 · attempt 1/3', 80),
  ])

  b.next({ position: { index: 2, total: 2 } })
  for (const e of [
    { type: 'ticket-done', ticket: 27, commit: 'abc', attempts: 1, time: 0 },
    second,
    graph(ticket(32), ticket(33, { blockers: [{ number: 32, open: true }] })),
    { type: 'ticket-taken', ticket: 32, time: 0 },
    { type: 'attempt-started', ticket: 32, attempt: 1, of: 3, time: 0 },
  ] as Event[])
    b.report(e)
  expect(b.screen(80, 22, NOW).slice(0, 16)).toEqual([
    'groundhog 1.2.3  Spec #31 (2/2) · main → PR         ░░░░░░░░░░░░  0/2 done · 0m',
    '',
    'Spec #25',
    row('✔ #27', 'done', 80),
    row('· #28', 'waiting', 80),
    'Spec #31',
    row('▶ #32', 'running', 80),
    row('○ #33', 'blocked by #32', 80),
    '─'.repeat(80),
    '━━ Spec #25',
    '',
    separator('#27 · attempt 1/3', 80),
    '✔ #27 done · commit abc',
    '━━ Spec #31',
    '',
    separator('#32 · attempt 1/3', 80),
  ])
})

test('in a batch, the heading of every spec stays when done tickets are left out', () => {
  const done = (n: number) => ticket(n, { open: false })
  const b = board({}, [
    { spec: 25, tickets: [] },
    { spec: 31, tickets: [] },
  ])
  b.report(started)
  b.report(graph(done(26), done(27), done(28), ticket(29)))
  // Half of 14 is 7: header and blank line, two headings, three tickets with the summing line.
  expect(b.screen(60, 14, NOW).slice(0, 8)).toEqual([
    'groundhog 1.2.3  Spec #25 · main → PR         3/4 done · 0m',
    '',
    'Spec #25',
    row('✔ #26', 'done'),
    row('· #29', 'waiting'),
    'Spec #31',
    '  … 2 more tickets',
    rule,
  ])
})

test('the task-graph stands in columns, the state right-aligned to the window width', () => {
  const run: Event[] = [
    started,
    graph(
      ticket(58, { open: false, title: 'Add theme type' }),
      ticket(59, { title: 'Persist theme in local storage' }),
      ticket(60, { title: 'Toggle in settings page', blockers: [{ number: 59, open: true }] }),
    ),
    { type: 'attempt-started', ticket: 59, attempt: 2, of: 3, time: 0 },
  ]
  expect(screen(run, 72).slice(2, 5)).toEqual([
    '  ✔ #58  Add theme type                                           done',
    '  ▶ #59  Persist theme in local storage                    attempt 2/3',
    '  ○ #60  Toggle in settings page                        blocked by #59',
  ])
})

// 40 cells: 9 for mark and number, 7 for the state, 2 before and 2 after it leave 20 for the title.
test.each([
  { what: 'a title that just fits', title: 'x'.repeat(20), shown: `${'x'.repeat(20)}  ` },
  { what: 'a long title', title: 'x'.repeat(21), shown: `${'x'.repeat(19)}…  ` },
  {
    what: 'double-width characters that fit',
    title: '漢'.repeat(10),
    shown: `${'漢'.repeat(10)}  `,
  },
  { what: 'double-width characters', title: '漢'.repeat(11), shown: `${'漢'.repeat(9)}…   ` },
  { what: 'emoji', title: '🎉'.repeat(11), shown: `${'🎉'.repeat(9)}…   ` },
])('in the task-graph the title gives way to the state: $what', ({ title, shown }) => {
  const s = screen([started, graph(ticket(27, { title }))], 40)
  expect(s[2]).toBe(`  · #27  ${shown}waiting`)
})

test('a window too narrow for any title still shows the state, then cuts it', () => {
  const run = [started, graph(ticket(27, { title: 'Board' }))]
  // The margin right of the state goes first.
  expect(screen(run, 16)[2]).toBe('  · #27  waiting')
  expect(screen(run, 14)[2]).toBe('  · #27  wait…')
})

test('numbers of different length leave the titles in one column', () => {
  const run = [
    started,
    graph(ticket(9, { title: 'GitHub adapter' }), ticket(10, { title: 'Board' })),
  ]
  expect(screen(run, 40).slice(2, 4)).toEqual([
    '  · #9   GitHub adapter        waiting',
    '  · #10  Board                 waiting',
  ])
})

test('the footer shows the ticket, the attempt from the second on, its whole minutes and the keys', () => {
  const b = board()
  b.report({ ...started, spec: 57 })
  /** The footer at 72 columns, `minutes` after the start of the run. */
  const at = (minutes: number) => b.screen(72, 14, minutes * MINUTE).at(-1)
  expect(at(0)).toBe(footer('', 72))
  b.report({ type: 'ticket-taken', ticket: 59, time: 2 * MINUTE })
  expect(at(3 - 1 / 60)).toBe(footer('#59 · 0m', 72))
  const attempt = (n: number, time: number): Event => ({
    type: 'attempt-started',
    ticket: 59,
    attempt: n,
    of: 3,
    time,
  })
  b.report(attempt(1, 3 * MINUTE))
  expect(at(3)).toBe(footer('#59 · 1m', 72))
  b.report(attempt(2, 5 * MINUTE))
  // The minutes count from when the ticket was taken, not from the start of the attempt.
  expect(at(8)).toBe('#59 · attempt 2 of 3 · 6m                 ↑↓ PgUp/PgDn scroll · ^C abort')
  // The time of a finished ticket stands still; the next ticket starts from zero.
  b.report({ type: 'ticket-done', ticket: 59, commit: 'abc', attempts: 2, time: 9 * MINUTE })
  expect(at(30)).toBe(footer('#59 · attempt 2 of 3 · 7m', 72))
  b.report({ type: 'ticket-taken', ticket: 60, time: 30 * MINUTE })
  expect(at(30)).toBe(footer('#60 · 0m', 72))
})

test('the minutes of an unfinished ticket stop with its run; the next run starts without it', () => {
  const b = board()
  b.report(started)
  b.report({ type: 'ticket-taken', ticket: 27, time: 0 })
  b.report({
    type: 'run-finished',
    finish: { type: 'skipped', reason: 'aborted' },
    summary: '',
    time: 3 * MINUTE,
  })
  expect(b.screen(60, 14, 9 * MINUTE).at(-1)).toBe(footer('#27 · 3m'))
  b.report({ ...started, spec: 31 })
  expect(b.screen(60, 14, 9 * MINUTE).at(-1)).toBe(footer())
})

// "#27 · 0m" takes 8 cells, all keys 30, the abort key 8; two cells stay between left and right.
test.each([
  { width: 40, shown: `#27 · 0m${' '.repeat(2)}${KEYS}` },
  { width: 39, shown: `#27 · 0m${' '.repeat(23)}^C abort` },
  { width: 18, shown: '#27 · 0m  ^C abort' },
  { width: 17, shown: '#27 · 0m' },
])('at $width columns the footer names the keys that fit', ({ width, shown }) => {
  const s = screen([started, { type: 'ticket-taken', ticket: 27, time: 0 }], width)
  expect(s.at(-1)).toBe(shown)
})

/** A fake terminal for `showBoard`: what it wrote, and what it did with stdin. */
function terminal(isTTY = true) {
  const written: string[] = []
  const stdin: string[] = []
  const out = Object.assign(new EventEmitter(), {
    columns: 30,
    rows: 6,
    write: (t: string) => written.push(t),
  })
  const input = Object.assign(new EventEmitter(), {
    isTTY,
    setRawMode: (on: boolean) => stdin.push(`raw ${on}`),
    resume: () => stdin.push('resume'),
    pause: () => stdin.push('pause'),
  })
  let interrupts = 0
  const clock = manualClock(NOW)
  const show = (logDir?: string) =>
    showBoard(
      out as unknown as NodeJS.WriteStream,
      input as unknown as NodeJS.ReadStream,
      () => interrupts++,
      board({ color: true, logDir }),
      clock,
    )
  return { out, input, written, stdin, clock, show, interrupts: () => interrupts }
}

test('in the terminal: alternate screen, redrawn on event and resize, closing lines on the normal screen', () => {
  const { out, written, show } = terminal()
  const { report, close } = show('/repo/.git/groundhog/runs/x')
  expect(written.splice(0, 2)).toEqual(['\x1b[?1049h\x1b[?25l\x1b[?7l', '\x1b[?1007h'])

  report(started)
  report(graph(ticket(27)))
  expect(written).toHaveLength(2)
  out.rows = 4
  out.emit('resize')
  expect(written.pop()?.split('\n')).toHaveLength(4)

  written.length = 0
  report({ type: 'run-finished', finish: { type: 'none' }, summary: '# Summary', time: 0 })
  // The board stays and draws once more; the closing lines go into its transcript.
  expect(written).toHaveLength(1)
  expect(written[0]).not.toContain('\x1b[?1049l')

  written.length = 0
  close()
  expect(written.slice(0, 2)).toEqual(['\x1b[?1007l', '\x1b[?7h\x1b[?25h\x1b[?1049l'])
  expect(written).toContain('# Summary\n')
  expect(written.at(-1)).toBe('Summary: /repo/.git/groundhog/runs/x/summary.md\n')

  // Afterwards nothing draws over the closing lines any more.
  out.emit('resize')
  expect(written.at(-1)).toBe('Summary: /repo/.git/groundhog/runs/x/summary.md\n')
})

test('in the terminal: no timer, the elapsed time changes only when the board draws again', () => {
  const { out, written, clock, show } = terminal()
  out.columns = 72
  show().report(started)
  expect(written.at(-1)).toContain(' · 0m')
  const drawn = written.length

  vi.useFakeTimers()
  clock.advance(5 * MINUTE)
  vi.advanceTimersByTime(5 * MINUTE)
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  expect(written).toHaveLength(drawn)

  out.emit('resize')
  expect(written.at(-1)).toContain(' · 5m')
})

test('in the terminal: each line is cleared before it is written, so the last column stays', () => {
  const { out, written, show } = terminal()
  out.rows = 3
  show().report(started)
  // Nothing is erased behind the last character of a full line, nor behind the last line.
  const head = '\x1b[1mgroundhog 1.2.3… 0/0 done · 0m\x1b[0m'
  const line = `\x1b[2m${'─'.repeat(30)}\x1b[0m`
  expect(written.at(-1)).toBe(`\x1b[H\x1b[K${head}\n\x1b[K${line}\n\x1b[K${KEYS}`)
})

test.each([
  ['q', 'q'],
  ['Esc', '\x1b'],
  ['Ctrl+C', '\x03'],
])(
  'in the terminal: after the batch the board stays until %s, then the overview follows the closing lines',
  async (_, key) => {
    const { out, input, written, show, interrupts } = terminal()
    out.rows = 12
    out.columns = 60
    const { report, finish } = show()
    report(started)
    report({ type: 'run-finished', finish: { type: 'none' }, summary: '# Summary', time: 0 })
    let left = false
    const leaving = finish(['#25 ready-for-human'], 2).then(() => {
      left = true
    })
    await Promise.resolve()
    expect(left).toBe(false)
    expect(written.at(-1)).toContain('✘ Finished · ready-for-human\x1b[0m · q to quit')
    expect(written.at(-1)).toContain('Integration branch')
    expect(written.at(-1)).toContain('#25 ready-for-human')

    // Scrolling and other keys keep the board.
    for (const other of [KEY.up, 'x', '\x1b[A\x1b']) input.emit('data', Buffer.from(other))
    await Promise.resolve()
    expect(left).toBe(false)

    input.emit('data', Buffer.from(key))
    await leaving
    // Ctrl+C leaves the board; no run is there any more to abort.
    expect(interrupts()).toBe(0)
    const normal = written.join('').split('\x1b[?1049l').at(-1)
    expect(normal).toContain('# Summary\n')
    expect(normal?.endsWith('#25 ready-for-human\n')).toBe(true)
    expect(input.listenerCount('data')).toBe(0)
  },
)

test('in the terminal: without a terminal on stdin, or after an error closed it, the board does not wait', async () => {
  for (const early of [false, true]) {
    const { written, show } = terminal(early)
    const { report, close, finish } = show()
    report(started)
    if (early) close()
    await finish(['#25 aborted'], 1)
    expect(written.at(-1)).toBe('#25 aborted\n')
  }
})

test('in the terminal: a write error stops the drawing and nothing else', () => {
  const { out, input, written, stdin, show, interrupts } = terminal()
  const { report, close } = show()
  report(started)
  // Without a listener the 'error' event of a dropped connection would end the process.
  out.emit('error', new Error('write EIO'))
  written.length = 0

  report(graph(ticket(27)))
  out.emit('resize')
  input.emit('data', Buffer.from('\x03'))
  expect(interrupts()).toBe(1)
  // Node reports every further write that fails; none of them may end the process either.
  out.emit('error', new Error('write EIO'))
  stdin.length = 0
  close()
  expect(stdin).toEqual(['raw false', 'pause'])
  expect(written).toEqual([])
})

test.each(['before', 'during'])(
  'in the terminal: a write error %s waiting after the batch ends the wait',
  async (when) => {
    const { out, show } = terminal()
    const { report, finish } = show()
    report(started)
    const gone = () => out.emit('error', new Error('write EIO'))
    if (when === 'before') gone()
    const leaving = finish([], 0)
    if (when === 'during') gone()
    // Nobody sees the board any more, so nobody is going to quit it.
    await leaving
  },
)

test('the footer names the outcome of the batch by its exit code', () => {
  for (const [code, outcome] of [
    [0, '✔ Finished'],
    [2, '✘ Finished · ready-for-human'],
    [130, '■ Aborted'],
    [1, '✘ Halted'],
  ] as const) {
    const b = board()
    b.report(started)
    b.report({ type: 'ticket-taken', ticket: 27, time: 0 })
    b.end([], code)
    expect(b.screen(60, 14, NOW).at(-1)).toBe(`${outcome} · q to quit`)
  }
})

test('in the terminal: reads keys in raw mode, redraws on each, hands Ctrl+C on, until it closes', () => {
  const { input, written, stdin, show, interrupts } = terminal()
  const { report, close } = show()
  expect(stdin).toEqual(['raw true', 'resume'])
  // Alternate scroll mode: the wheel arrives as ↑ ↓. No mouse reporting, the mouse selects text.
  expect(written.at(-1)).toBe('\x1b[?1007h')
  report(started)
  for (let i = 1; i <= 5; i++) report(assistant(27, `line ${i}`))

  written.length = 0
  input.emit('data', Buffer.from(KEY.up))
  expect(written).toHaveLength(1)
  expect(written[0]).toContain('End to follow')
  expect(interrupts()).toBe(0)
  input.emit('data', Buffer.from('\x03'))
  expect(written).toHaveLength(2)
  expect(interrupts()).toBe(1)
  input.emit('data', Buffer.from('\x03\x03'))
  expect(interrupts()).toBe(3)
  expect(written.join('')).not.toMatch(/\?100[0236]/)

  stdin.length = 0
  written.length = 0
  close()
  close()
  expect(stdin).toEqual(['raw false', 'pause'])
  expect(written).toEqual(['\x1b[?1007l', '\x1b[?7h\x1b[?25h\x1b[?1049l'])
  input.emit('data', Buffer.from('\x03'))
  expect(written).toHaveLength(2)
  expect(interrupts()).toBe(3)
  expect(input.listenerCount('data')).toBe(0)
})

test('in the terminal: quitting after the batch and the exit of the process leave raw mode and alternate scroll mode', () => {
  for (const end of ['run', 'exit']) {
    const { input, written, stdin, show } = terminal()
    const before = process.listeners('exit')
    const { report, finish } = show()
    if (end === 'run') {
      report({ type: 'run-finished', finish: { type: 'none' }, summary: '', time: 0 })
      void finish([], 0)
      input.emit('data', Buffer.from('q'))
    } else for (const l of process.listeners('exit')) if (!before.includes(l)) (l as () => void)()
    expect(stdin.slice(-2)).toEqual(['raw false', 'pause'])
    expect(written.join('')).toContain('\x1b[?1007l')
  }
})

test('in the terminal: without a terminal on stdin, stdin is not touched', () => {
  const { input, written, stdin, show } = terminal(false)
  show().close()
  expect(stdin).toEqual([])
  // The arrow keys of the wheel would arrive on a stdin nobody reads.
  expect(written.join('')).not.toContain('?100')
  expect(input.listenerCount('data')).toBe(0)
})

test('in the terminal: a failing setup stays readable on the normal screen after the board closes', () => {
  const { written, show } = terminal()
  const board = show()

  board.report({ type: 'run-halted', reason: 'setup', command: 'npm ci', output: 'E404', time: 0 })
  board.report({
    type: 'run-finished',
    finish: { type: 'skipped', reason: 'setup failed' },
    summary: '# Summary',
    time: 0,
  })
  board.close()

  const normal = written.join('').split('\x1b[?1049l').at(-1)
  expect(normal).toContain('Setup: npm ci')
  expect(normal).toContain('│ E404')
  expect(normal).toContain('# Summary')
})

test('in the terminal: a halt on an error stays readable on the normal screen after the board closes', () => {
  const { written, show } = terminal()
  const board = show()

  board.report({ type: 'run-halted', reason: 'error', message: 'push failed', time: 0 })
  board.report({
    type: 'run-finished',
    finish: { type: 'skipped', reason: 'error' },
    summary: '# Summary',
    time: 0,
  })
  board.close()

  const normal = written.join('').split('\x1b[?1049l').at(-1)
  expect(normal).toContain('■ Run halted on an error')
  expect(normal).toContain('│ push failed')
})

test('a warning before the first run belongs to no spec of the batch', () => {
  const b = board({}, [
    { spec: 25, tickets: [] },
    { spec: 31, tickets: [] },
  ])
  // The log warns before it passes on the event it could not write.
  b.report({ type: 'warning', text: 'Log incomplete', time: 0 })
  b.report(started)
  expect(b.screen(60, 14, NOW).slice(2, 6)).toEqual([
    'Spec #25',
    'Spec #31',
    '⚠ Log incomplete',
    rule,
  ])
})
