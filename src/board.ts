import { stripVTControlCharacters } from 'node:util'
import stringWidth from 'fast-string-width'
import { wrapAnsi } from 'fast-wrap-ansi'
import { FINISH } from './choice.ts'
import { type Clock, MINUTE, systemClock } from './clock.ts'
import {
  type DisplayOptions,
  display,
  guardedWriter,
  programName,
  specPlace,
  style,
  timeOfDay,
} from './display.ts'
import { MASCOT, MASCOT_WIDTH } from './mascot.ts'
import {
  type Event,
  fold,
  type GraphTicket,
  newRunState,
  type RunState,
  type TicketState,
} from './run-state.ts'

export type BoardOptions = Omit<DisplayOptions, 'width'>

/**
 * A logical line of the transcript; it is wrapped to the width of the window when drawn, and the
 * last row of a separator is padded to that width.
 */
type Line = string | { separator: string }

/** A row of the transcript: of its logical line `line`, the one at `row`, both counted from 0. */
interface Place {
  line: number
  row: number
}

/** A spec of a batch with its tickets as the tracker showed them before its run. */
export interface Section {
  spec: number
  tickets: GraphTicket[]
}

/** How many transcript lines the board keeps at most; the log keeps all of them. */
const TRANSCRIPT_MAX = 10_000

/** Rows one logical line takes at most. */
const ROWS_MAX = 6

/**
 * What a line starts with, and its further rows are indented under: spaces and markers, or the
 * line number of a diff.
 */
const PREFIX = /^ *(?:\d+ (?:[+-] | {2}) *|(?:(?:━━|[⏺⎿│✘✔⚠⛔⏸↑↳■▶]) +)*)/

const CTRL_C = 0x03

/** Cells between the header and task-graph and the mascot on their right. */
const MASCOT_GAP = 2

/** The window the mascot needs: narrower or lower, the board goes without it. */
const MASCOT_MIN = { width: 70, height: 2 * MASCOT.length }

/** Cells of the progress bar in the header. */
const BAR = 12

/** Cells that stay empty right of the header. */
const HEADER_MARGIN = 1

/** Cells left of the mark and right of the state in a task-graph line. */
const GRAPH_MARGIN = 2

/** Cells that stay empty at least between a left and a right part: title and state, footer. */
const GAP = 2

/**
 * What the footer says about the keys during the batch: those that scroll and abort, or, where
 * they do not all fit, the one that aborts.
 */
const KEYS = ['↑↓ PgUp/PgDn scroll · ^C abort', '^C abort']

/** Keys that leave the board once the batch is over: q, Q and a lone Esc; Ctrl+C as well. */
const QUIT = new Set(['q', 'Q', '\x1b'])

/**
 * Alternate scroll mode (1007): the terminal sends the mouse wheel as ↑ ↓. The board reports no
 * mouse buttons, so the mouse selects text as in any other program.
 */
const WHEEL_ON = '\x1b[?1007h'
const WHEEL_OFF = '\x1b[?1007l'

/**
 * ↑ ↓ Home End as `ESC [` or `ESC O` (application cursor keys), PgUp PgDn and the other Home and
 * End as `ESC [ n ~`.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal key sequences
const SCROLL_INPUT = /\x1b(?:[[O]([ABHF])|\[([145678])~)/g

/**
 * The board: a fixed screen of header, task-graph, warnings, the transcripts of the run's
 * sessions and a footer. `report` takes every event of the run in order and returns the lines the
 * continuous output would write for it (for the closing lines). In a batch, `plan` names every
 * spec with its tickets: one board then lasts the whole batch, shows the tickets of every spec
 * under its heading, and `next` hands it the options of each further run.
 */
export function board(options: BoardOptions = {}, plan: Section[] = []) {
  const s = style(options.color ?? false)
  // Logical lines: they are wrapped or cut only when drawn, to the width the window has then.
  let lines = display({ ...options, width: Number.POSITIVE_INFINITY })
  /** The place of the next run in its batch, and that of the run the header shows. */
  let nextPosition = options.position
  let shownPosition = nextPosition
  /** The state per spec, in the order of the batch; outside a batch only the spec of the run. */
  const runs = new Map(plan.map((p) => [p.spec, newRunState(p.tickets)]))
  const batch = runs.size > 1
  let current = 0
  /** The state of the run of a spec. */
  const runOf = (spec: number): RunState => {
    const run = runs.get(spec) ?? newRunState()
    runs.set(spec, run)
    return run
  }
  const warnings: string[] = []
  const transcript: Line[] = []
  /** Row at the top while scrolled up; `undefined` follows the live end. */
  let anchor: Place | undefined
  /** Logical lines appended since the transcript was scrolled up. */
  let unseen = 0
  /** Height of the transcript and width of the window as `screen` drew them last. */
  let room = 0
  let columns = 80
  /** The ticket the current run took last, which the footer shows. */
  let taken: number | undefined
  /** How the batch ended; set once it is over. */
  let outcome: string | undefined
  /** The lines of a failing `setup` or a halting error; the closing lines repeat them. */
  let haltLines: string[] = []
  const append = (added: Line[]) => {
    transcript.push(...added)
    const dropped = transcript.splice(0, transcript.length - TRANSCRIPT_MAX).length
    if (anchor === undefined) return
    unseen += added.length
    // The anchor moves along with its line; once that is dropped, it stays at the oldest one.
    const line = anchor.line - dropped
    anchor = line < 0 ? { line: 0, row: 0 } : { line, row: anchor.row }
  }

  const report = (e: Event): string[] => {
    const added = lines(e)
    if (e.type === 'run-started') current = e.spec
    // Before the first run there is no spec: a warning of the log then changes no state.
    if (current) fold(runOf(current), e)
    switch (e.type) {
      case 'run-started':
        shownPosition = nextPosition
        taken = undefined
        if (batch) append([s.bold(`━━ Spec #${e.spec}`)])
        break
      case 'ticket-taken':
        taken = e.ticket
        break
      case 'attempt-started':
      case 'continuation': {
        const run = runOf(current)
        const title = run.graph.find((t) => t.number === e.ticket)?.title
        const name = [`#${e.ticket}`, title].filter(Boolean).join(' ')
        // Folded above, so the ticket and its attempt are known.
        const { attempt, of } = run.tickets.get(e.ticket) as TicketState
        const continuation = e.type === 'continuation' ? ' · continuation' : ''
        append(['', { separator: `━━ ${name} · attempt ${attempt}/${of}${continuation} ` }])
        break
      }
      case 'session-output':
      case 'verification':
      case 'attempt-finished':
      case 'pause':
      case 'continuation-fell-back':
      case 'session-finished':
      case 'push':
      case 'ticket-done':
      case 'ticket-failed':
        append(added)
        break
      case 'run-halted':
        if (e.reason !== 'credit') haltLines = added
        append(added)
        break
      case 'run-finished':
        append(added)
        // The closing lines on the normal screen; the cause of a halt must stay readable there.
        return [...haltLines, ...added]
      case 'warning':
        warnings.push(...added)
        break
    }
    return added
  }

  /** The rows of a transcript line as it is drawn in the window; none beyond the last line. */
  const rowsOf = (index: number): string[] => {
    const line = transcript[index]
    if (line === undefined) return []
    if (typeof line === 'string') return wrap(line, columns)
    const rows = wrap(line.separator.trimEnd(), columns)
    const last = rows.pop() as string
    const fill = columns - stringWidth(last) - 1
    // Nothing follows the `…` of a separator that is longer than a line may be.
    const unpadded = fill < 0 || last.endsWith('…')
    return [...rows, unpadded ? last : `${last} ${'━'.repeat(fill)}`].map(s.bold)
  }

  /** Top row of the transcript at the live end. */
  const liveTop = (): Place => {
    let line = transcript.length
    let rows = 0
    while (line > 0 && rows < room) rows += rowsOf(--line).length
    return { line, row: Math.max(0, rows - room) }
  }

  /** A place at the width of the window now, where its line may take fewer rows than before. */
  const atWidth = ({ line, row }: Place): Place => ({
    line,
    row: Math.max(0, Math.min(row, rowsOf(line).length - 1)),
  })

  /** Moves the transcript by `by` rows, negative upwards. */
  const scroll = (by: number) => {
    const live = liveTop()
    let { line, row } = atWidth(anchor ?? live)
    if (by === -Infinity) line = row = 0
    else if (by === Infinity) ({ line, row } = live)
    else {
      row += by
      while (row < 0 && line > 0) row += rowsOf(--line).length
      row = Math.max(0, row)
      while (line < live.line && row >= rowsOf(line).length) row -= rowsOf(line++).length
    }
    const atEnd = line > live.line || (line === live.line && row >= live.row)
    // The end is reached downwards, or in any direction once the whole transcript fits.
    const follow = atEnd && (by > 0 || (live.line === 0 && live.row === 0))
    anchor = follow ? undefined : { line, row }
    if (follow) unseen = 0
  }

  /** Raw bytes as they arrive on stdin; only scrolls, `screen` shows the result. */
  const input = (data: Buffer | string) => {
    const page = Math.max(1, room - 1)
    /** Lines each key of `SCROLL_INPUT` moves by. */
    const moves: Record<string, number> = {
      A: -1, // ↑
      B: 1, // ↓
      5: -page, // PgUp
      6: page, // PgDn
      H: -Infinity, // Home, in three variants
      1: -Infinity,
      7: -Infinity,
      F: Infinity, // End, in three variants
      4: Infinity,
      8: Infinity,
    }
    // ponytail: a sequence split across two chunks is dropped; buffer the tail if that shows.
    for (const [, letter, keyCode] of String(data).matchAll(SCROLL_INPUT)) {
      // Exactly one of the two groups matches, and only keys of `moves`.
      scroll(moves[(letter ?? keyCode) as string] as number)
    }
  }

  /**
   * The lines of the task-graph, in the tracker's order and at most `max`: done tickets are left
   * out first. Running, paused and failed tickets always stay, even beyond `max`, and so does the
   * heading of every spec in a batch.
   */
  const taskGraph = (max: number, width: number) => {
    const [mustStay, open, finished] = [0, 1, 2]
    /** What the runs say about a ticket; the others show the tracker. */
    const touched = new Map([...runs.values()].flatMap((run) => [...run.tickets]))
    /** The lower, the later a ticket is left out. */
    const rank = (t: GraphTicket) => {
      const status = touched.get(t.number)?.status
      if (status === 'done') return finished
      if (status) return mustStay
      return t.state === 'closed' ? finished : open
    }
    const tickets = [...runs.values()].flatMap((run) => run.graph)
    const headings = batch ? runs.size : 0
    const staying = tickets.filter((t) => rank(t) === mustStay).length
    const room = max - headings
    // One line less than `room` for the line that sums up the others.
    const slots = tickets.length > room ? Math.max(staying, room - 1) : room
    const shown = new Set(tickets.toSorted((a, b) => rank(a) - rank(b)).slice(0, slots))
    /** As wide as the longest number of all tickets, so that the titles start in one column. */
    const numberWidth = Math.max(0, ...tickets.map((t) => `#${t.number}`.length))
    /** Mark and number, the title, the state right-aligned; the title gives way to the state. */
    const line = (t: GraphTicket) => {
      const { paint, mark, label } = touchedState(touched.get(t.number), s) ?? before(t, s)
      const left = `${' '.repeat(GRAPH_MARGIN)}${paint(mark)} ${`#${t.number}`.padEnd(numberWidth)}  `
      // Right of the state stays the margin the mark has on the left; a narrow window takes it.
      const free = width - GRAPH_MARGIN - stringWidth(left) - stringWidth(label)
      const title = truncate(t.title ?? '', free - GAP)
      const space = Math.max(title ? GAP : 0, free - stringWidth(title))
      return `${left}${title}${' '.repeat(space)}${paint(label)}`
    }
    const graph = batch
      ? [...runs].flatMap(([spec, run]) => [
          spec === current ? s.bold(`Spec #${spec}`) : `Spec #${spec}`,
          ...run.graph.filter((t) => shown.has(t)).map(line),
        ])
      : tickets.filter((t) => shown.has(t)).map(line)
    const more = tickets.length - shown.size
    if (more > 0) graph.push(`  … ${more} more ticket${more === 1 ? '' : 's'}`)
    return { graph, staying: staying + headings }
  }

  /**
   * The run on the left, its progress and elapsed time on the right; empty before the first run.
   * The time of a finished run stands still. In a narrow window the margin on the right goes first,
   * then the bar, then the end of the left part.
   */
  const header = (width: number, now: number) => {
    const run = runs.get(current)
    if (!run?.started) return ''
    const { spec, choice, versions, time } = run.started
    const target = [
      `${choice.targetBranch} → ${FINISH[choice.finish]}`,
      choice.model,
      choice.effort,
    ]
      .filter(Boolean)
      .join(' · ')
    const left = `${programName(versions)}  ${specPlace(spec, shownPosition)} · ${target}`
    const filled = Math.round((run.progress / 100) * BAR)
    const bar = `${'█'.repeat(filled)}${'░'.repeat(BAR - filled)}`
    const elapsed = minutes(time, run.finished?.time ?? now)
    const count = `${run.closed}/${run.graph.length} done · ${elapsed}`
    const full = `${bar}  ${count}`
    const right = stringWidth(left) + 1 + stringWidth(full) > width ? count : full
    const shown = truncate(left, width - 1 - stringWidth(right))
    const space = width - HEADER_MARGIN - stringWidth(shown) - stringWidth(right)
    return s.bold(`${shown}${' '.repeat(Math.max(1, space))}${right}`)
  }

  /**
   * The ticket, its attempt from the second on, and its minutes; they stop with the end of the
   * ticket or of its run.
   */
  const ticketStatus = (now: number) => {
    const run = runs.get(current)
    const t = run?.tickets.get(taken as number)
    if (!t) return ''
    const attempt = t.attempt > 1 ? ` · attempt ${t.attempt} of ${t.of}` : ''
    return `#${taken}${attempt} · ${minutes(t.start, t.end ?? run?.finished?.time ?? now)}`
  }

  /**
   * The current ticket, after the batch its outcome, and the hint while scrolled up; during the
   * batch the keys right-aligned, as far as they fit beside that.
   */
  const footer = (width: number, now: number) => {
    const hint =
      anchor === undefined ? '' : `↓ ${unseen} new line${unseen === 1 ? '' : 's'} · End to follow`
    const left = [outcome ?? ticketStatus(now), hint].filter(Boolean).join(' · ')
    if (outcome) return left
    const free = width - stringWidth(left)
    const keys = KEYS.find((k) => free - stringWidth(k) >= (left ? GAP : 0))
    return keys ? `${left}${' '.repeat(free - stringWidth(keys))}${keys}` : left
  }

  /** Exactly `height` lines, none wider than `width`, as they stand at the time `now`. */
  const screen = (width: number, height: number, now: number): string[] => {
    const rule = s.dim('─'.repeat(width))
    const half = Math.floor(height / 2)
    // The mascot stands right of the header and the task-graph, in colour and where there is room.
    const mascot = options.color && width >= MASCOT_MIN.width && height >= MASCOT_MIN.height
    const beside = mascot ? width - MASCOT_WIDTH - MASCOT_GAP : width
    const head = [header(beside, now), '']
    const { graph, staying } = taskGraph(half - head.length - warnings.length, beside)
    // Warnings give way to the cap, the oldest first; only tickets that must stay may exceed it.
    const limit = staying ? Math.max(half, head.length + graph.length) : half
    const fit = Math.max(0, limit - head.length - graph.length)
    const newest = warnings.slice(Math.max(0, warnings.length - fit))
    const upper = [...head, ...graph, ...newest].slice(0, limit)
    const withMascot = mascot
      ? Array.from({ length: Math.max(upper.length, MASCOT.length) }, (_, i) => {
          const left = truncate(upper[i] ?? '', beside)
          const figure = MASCOT[i]
          if (!figure) return left
          return `${left}${' '.repeat(beside - stringWidth(left) + MASCOT_GAP)}${figure}`
        })
      : upper
    const top = [...withMascot, rule].slice(0, Math.max(0, height - 2))
    room = Math.max(0, height - 2 - top.length)
    columns = width
    const from = atWidth(anchor ?? liveTop())
    const middle: string[] = []
    for (let line = from.line; line < transcript.length && middle.length < room; line++)
      middle.push(...rowsOf(line).slice(line === from.line ? from.row : 0))
    middle.length = Math.min(middle.length, room)
    while (middle.length < room) middle.push('')
    return [...top, ...middle, rule, footer(width, now)].map((l) => truncate(l, width))
  }

  /**
   * The batch is over: the overview goes below the transcript and the footer names the outcome
   * by the exit code of the batch, until the human leaves the board.
   */
  const end = (overview: string[], exitCode: number) => {
    if (overview.length) append(['', ...overview])
    const ended =
      exitCode === 0
        ? s.green('✔ Finished')
        : exitCode === 2
          ? s.red('✘ Finished · ready-for-human')
          : exitCode === 130
            ? s.yellow('■ Aborted')
            : s.red('✘ Halted')
    outcome = `${ended} · q to quit`
  }

  /** Hands the board the options of the next run of the batch, before its first event. */
  const next = (run: Omit<BoardOptions, 'color'>) => {
    lines = display({ ...options, ...run, width: Number.POSITIVE_INFINITY })
    nextPosition = run.position
  }

  return { report, input, screen, next, end }
}

/** The whole minutes between two times, as the board shows them. */
function minutes(from: number, to: number): string {
  return `${Math.floor((to - from) / MINUTE)}m`
}

/** How a task-graph line shows a state: mark on the left, label on the right, both in its colour. */
interface StateView {
  paint: (text: string) => string
  mark: string
  label: string
}

/** State of a ticket its run is working or has worked on. */
function touchedState(
  t: TicketState | undefined,
  s: ReturnType<typeof style>,
): StateView | undefined {
  switch (t?.status) {
    case undefined:
      return undefined
    case 'running': {
      const label = t.attempt > 1 ? `attempt ${t.attempt}/${t.of}` : 'running'
      return { paint: s.cyan, mark: '▶', label }
    }
    case 'attempt-failed':
      return { paint: s.yellow, mark: '↻', label: `attempt ${t.attempt}/${t.of} failed` }
    case 'paused': {
      const { reset, time } = t.pause as NonNullable<TicketState['pause']>
      const label = `paused at usage limit until ${timeOfDay(reset, time)}`
      return { paint: s.yellow, mark: '⏸', label }
    }
    case 'done': {
      const label = t.attempt > 1 ? `done in attempt ${t.attempt}` : 'done'
      return { paint: s.green, mark: '✔', label }
    }
    case 'failed':
      return { paint: s.red, mark: '✘', label: `ready-for-human · ${t.verification}` }
  }
}

/** State of a ticket this run has not touched (yet), as the engine reports it. */
function before(t: GraphTicket, s: ReturnType<typeof style>): StateView {
  switch (t.state) {
    case 'closed':
      return { paint: s.green, mark: '✔', label: 'done' }
    case 'ready-for-human':
      return { paint: s.dim, mark: '–', label: 'ready-for-human, not touched' }
    case 'not released':
      return { paint: s.dim, mark: '–', label: 'not released' }
    case 'blocked': {
      const blockers = t.blockers.filter((b) => b.open).map((b) => `#${b.number}`)
      return { paint: s.dim, mark: '○', label: `blocked by ${blockers.join(', ')}` }
    }
    case 'taken':
    case 'workable':
      return { paint: s.dim, mark: '·', label: 'waiting' }
  }
}

/** An ANSI colour sequence, captured, so that `split` keeps it. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI colour sequences
const COLOR = /(\x1b\[[\d;]*m)/

const graphemeSegmenter = new Intl.Segmenter()

/** Cuts a line to `width` terminal cells without cutting a character or a colour sequence. */
function truncate(line: string, width: number): string {
  const l = line.replace(/[\r\n]+/g, ' ').replace(/\t/g, '  ')
  if (stringWidth(l) <= width) return l
  let rest = width - 1
  let out = ''
  for (const { text, color } of pieces(l)) {
    if (color) out += text
    else if (rest >= 0) {
      const cells = stringWidth(text)
      if (cells <= rest) {
        out += text
        rest -= cells
      } else {
        out += '…'
        rest = -1
      }
    }
  }
  return out
}

/**
 * A line as the colour sequences and characters it may be cut between. By grapheme: a cut by code
 * point would take a flag or a joined emoji apart.
 */
function* pieces(line: string): Generator<{ text: string; color: boolean }> {
  for (const [i, part] of line.split(COLOR).entries()) {
    // `split` puts the captured colour sequences at the odd places.
    if (i % 2) yield { text: part, color: true }
    else
      for (const { segment } of graphemeSegmenter.segment(part))
        yield { text: segment, color: false }
  }
}

/**
 * Breaks a line into rows of at most `width` terminal cells, between words where possible. Further
 * rows are indented under the beginning of the line, by half the width at most. A line of more
 * than `ROWS_MAX` rows ends in `…`. Every row carries its own colours.
 */
function wrap(line: string, width: number): string[] {
  // More than this can never be seen; a minified line of any length would slow down every draw.
  const l = truncate(line, width * (ROWS_MAX + 1))
  if (stringWidth(l) <= width) return [l]
  let prefix = PREFIX.exec(stripVTControlCharacters(l))?.[0] ?? ''
  while (stringWidth(prefix) > width / 2) prefix = prefix.slice(0, -1)
  /** The prefix as it stands in `l`, with the colour sequences between its characters. */
  const head = new RegExp(`^(?:(?:${COLOR.source})*[^\\x1b]){${prefix.length}}`).exec(l)?.[0] ?? ''
  const indent = stringWidth(prefix)
  // `wrapAnsi` breaks between words only: its own break inside a word takes emoji apart.
  const body = wrapAnsi(l.slice(head.length), width - indent, { hard: false })
    .split('\n')
    .flatMap((row) => breakWord(row, width - indent))
  const rows = body.map((row, i) => `${i === 0 ? head : ' '.repeat(indent)}${row}`)
  if (rows.length > ROWS_MAX) {
    rows.length = ROWS_MAX
    rows.push(truncate(`${rows.pop()}…`, width))
  }
  /** The colour sequences in effect at the start of a row. */
  let colors = ''
  return rows.map((row) => {
    const start = colors
    for (const [i, code] of row.split(COLOR).entries())
      if (i % 2) colors = code === '\x1b[0m' ? '' : colors + code
    return `${start}${row}${colors ? '\x1b[0m' : ''}`
  })
}

/** Breaks a word that is wider than `width` into rows, without cutting a character in half. */
function breakWord(word: string, width: number): string[] {
  const rows: string[] = []
  let row = ''
  let used = 0
  for (const { text, color } of pieces(word)) {
    const cells = color ? 0 : stringWidth(text)
    if (used > 0 && used + cells > width) {
      rows.push(row)
      row = ''
      used = 0
    }
    row += text
    used += cells
  }
  return [...rows, row]
}

/**
 * Shows the board in the terminal `out` (alternate screen) and redraws it on every event, every
 * input and every resize. Keys, and with them the mouse wheel, are read from `input` in raw mode,
 * where Ctrl+C sends no SIGINT: it goes to `interrupt` instead. One board lasts the whole batch.
 * `finish` keeps it on the screen until the human quits with q, Esc or Ctrl+C. Leaving it returns
 * to the normal screen and writes the closing lines of every run there: summary, integration
 * branch, finish, and the overview of the batch. Once a write to `out` fails, nothing is written
 * any more, and `finish` does not wait: nobody sees the board.
 */
export function showBoard(
  out: NodeJS.WriteStream,
  input: NodeJS.ReadStream,
  interrupt: () => void,
  b: ReturnType<typeof board>,
  clock: Pick<Clock, 'now'> = systemClock,
) {
  let active = true
  /** The closing lines of every run so far, for the normal screen. */
  const closing: string[] = []
  /** Ends the wait of `finish`; set while the board waits for the human. */
  let waiting: (() => void) | undefined
  /** A write to the terminal failed. */
  let gone = false
  const write = guardedWriter(out, () => {
    gone = true
    if (waiting) close()
  })
  const draw = () => {
    const lines = b.screen(out.columns || 100, out.rows || 30, clock.now())
    // Each line is cleared before it is written: a clear behind a full line would erase its last
    // column. The screen fills the window, so nothing stays below it.
    if (active) write(`\x1b[H\x1b[K${lines.join('\n\x1b[K')}`)
  }
  const read = (data: Buffer) => {
    b.input(data)
    draw()
    if (waiting && (QUIT.has(String(data)) || data.includes(CTRL_C))) return close()
    for (const byte of data) if (byte === CTRL_C) interrupt()
  }
  /** Back to the normal screen; also before an error message, so it stays visible. */
  const close = () => {
    if (!active) return
    active = false
    // A batch puts the same board on the screen again for each run.
    process.off('exit', close)
    out.off('resize', draw)
    if (input.isTTY) {
      input.off('data', read)
      // Before raw mode ends, so that no turn of the wheel gets echoed.
      write(WHEEL_OFF)
      input.setRawMode(false)
      // Otherwise reading stdin keeps the process alive.
      input.pause()
    }
    write('\x1b[?7h\x1b[?25h\x1b[?1049l')
    for (const l of closing) write(`${l}\n`)
    waiting?.()
  }
  // Alternate screen, cursor off, no line wrap: should the terminal draw a character wider than
  // measured, it cuts the line off instead of shifting the board.
  write('\x1b[?1049h\x1b[?25l\x1b[?7l')
  out.on('resize', draw)
  process.once('exit', close)
  if (input.isTTY) {
    input.setRawMode(true)
    input.on('data', read)
    input.resume()
    write(WHEEL_ON)
  }
  const report = (e: Event) => {
    const lines = b.report(e)
    if (e.type === 'run-finished') closing.push(...lines)
    draw()
  }
  /** Ends the batch on the board and resolves once it is closed: by q, Esc, Ctrl+C or `close`. */
  const finish = (overview: string[], exitCode: number) =>
    new Promise<void>((resolve) => {
      // A board closed early (an error) has written its closing lines already.
      if (!active) {
        for (const l of overview) write(`${l}\n`)
        return resolve()
      }
      closing.push(...overview)
      // Without keys on stdin or without a terminal to see it, nobody could leave the board.
      if (!input.isTTY || gone) {
        close()
        return resolve()
      }
      b.end(overview, exitCode)
      waiting = resolve
      draw()
    })
  return { report, close, finish }
}
