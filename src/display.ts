import { hostname } from 'node:os'
import { extname, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { common, createEmphasize } from 'emphasize'
import type { Hunk } from './agent.ts'
import { FINISH } from './choice.ts'
import { transcriber } from './claude.ts'
import { type Event, fold, newRunState } from './run-state.ts'
import { truncateFromStart } from './summary.ts'

export interface DisplayOptions {
  /** ANSI colours; off without a terminal. */
  color?: boolean
  /** Columns a line is truncated to. */
  width?: number
  /** Folder of the log; the last line names the summary in it. */
  logDir?: string
  /** Where the run stands in its batch; the header shows it in a batch of more than one. */
  position?: Position
}

/** The place of a run in its batch, counted from 1. */
export interface Position {
  index: number
  total: number
}

/** How a header names groundhog: with its version, where the run knows it. */
export function programName({ groundhog }: Record<string, string>): string {
  return groundhog ? `groundhog ${groundhog}` : 'groundhog'
}

/** How a header names a spec; in a batch of more than one with the place of its run. */
export function specPlace(spec: number, position?: Position): string {
  const place = position && position.total > 1 ? ` (${position.index}/${position.total})` : ''
  return `Spec #${spec}${place}`
}

/**
 * Writes to `out`, a terminal, file or pipe, until a write fails: a dropped ssh connection or a
 * closed pipe stops the output and nothing else. Without a listener, the 'error' event of the
 * stream would end the process. `onError` is called on every such event.
 */
export function guardedWriter(
  out: NodeJS.WriteStream,
  onError?: () => void,
): (text: string) => void {
  let failed = false
  out.on('error', () => {
    failed = true
    onError?.()
  })
  return (text) => {
    if (!failed) out.write(text)
  }
}

/**
 * The display of a run: turns every event of the engine into the lines that appear for it.
 * Without a terminal they are written continuously; the board arranges them itself.
 */
export function display(options: DisplayOptions = {}): (e: Event) => string[] {
  const { width = 100 } = options
  const s = style(options.color ?? false)
  /** Truncates to `n` characters; unless `keepSpace`, as one line with single spaces. */
  const short = (t: string, n: number, keepSpace = false) => {
    const plain = stripVTControlCharacters(t)
    const l = keepSpace ? plain : plain.replace(/\s+/g, ' ').trim()
    return l.length > n ? `${l.slice(0, n - 1)}…` : l
  }

  /** The output of a command below its red line, a check's or `setup`'s; `select` says which lines. */
  const outputLines = (output: string, select: (lines: string[]) => string[]) =>
    select(stripVTControlCharacters(output).split(/\r\n|\r|\n/)).map(
      (l) => `  │ ${short(l, width - 4, true)}`,
    )
  /** The output that halted a run, as much of it as a comment would get. */
  const haltOutput = (output: string) =>
    outputLines(output, (all) => truncateFromStart(all.join('\n')).split('\n'))

  const state = newRunState()
  const transcriptItems = transcriber()

  return (e) => {
    fold(state, e)
    switch (e.type) {
      case 'session-output':
        return transcriptItems(e.line).flatMap((t) => {
          // An empty line sets apart each text, tool call of the session and finished subagent.
          if (t.kind === 'text') {
            const text = stripVTControlCharacters(t.text)
              .replace(/\r/g, '')
              .replace(/^\s*\n/, '')
              .trimEnd()
              .replace(/\n(\s*\n)+/g, '\n\n')
            if (!text) return []
            const indented = text.split('\n').map((l, i) => {
              const marker = i === 0 ? '⏺ ' : '  '
              return l && `${marker}${short(l, width - 2, true)}`
            })
            return ['', ...indented]
          }
          if (t.kind === 'tool') {
            const by = t.agent ? `  ↳ ${t.agent} · ` : ''
            const argument = short(t.argument, width - 3 - t.name.length - by.length)
            const call = `${s.dim(by)}${s.cyan('⏺')} ${s.bold(t.name)} ${s.dim(argument)}`
            return t.agent ? [call] : ['', call]
          }
          if (t.kind === 'agent-done') {
            const [mark, verb] = t.error ? [s.red('✘'), 'failed'] : [s.green('✔'), 'done']
            const head = `${t.agent} ${verb}`
            const report = t.report ? ` · ${short(t.report, width - 5 - head.length)}` : ''
            return ['', `${mark} ${s.bold(t.agent)} ${verb}${s.dim(report)}`]
          }
          if (t.kind === 'result') {
            const filled = stripVTControlCharacters(t.text)
              .replace(/\t/g, '  ')
              .split(/[\r\n]+/)
              .filter((l) => l.trim())
            // A result without any line still shows its mark, so that a failed one stays visible.
            const shown = filled.length ? filled.slice(0, RESULT_MAX) : ['']
            const hidden = filled.length - shown.length
            if (hidden > 0) shown.push(leftOut(hidden))
            const color = t.error ? s.red : s.dim
            return shown.map((l, i) => {
              const marker = i === 0 ? '⎿ ' : '  '
              return `  ${color(`${marker}${short(l.trimEnd(), width - 4, true)}`)}`
            })
          }
          return diff(t, width - 2, s).map((l) => `  ${l}`)
        })
      case 'run-started': {
        const { targetBranch, finish, model, effort } = e.choice
        const parts = [
          programName(e.versions),
          specPlace(e.spec, options.position),
          `target branch ${targetBranch}`,
          `finish ${FINISH[finish]}`,
          model && `model ${model}`,
          effort && `effort ${effort}`,
        ]
        return [s.dim(parts.filter(Boolean).join(' · '))]
      }
      case 'ticket-taken':
        return ['', s.bold(`━━ #${e.ticket} taken`)]
      case 'attempt-started':
        return [`  ${s.cyan('▶')} ${e.attempt > 1 ? `Attempt ${e.attempt} of ${e.of}` : 'Running'}`]
      case 'continuation':
        return [`  ${s.cyan('▶')} Continuing the interrupted session`]
      case 'continuation-fell-back':
        return [s.yellow('  ↻ Continuation not possible, the session started fresh')]
      case 'session-finished':
        // The reason of a block is only in the log.
        return (e.blocks ?? []).map((b) =>
          s.yellow(`  ⛔ Block: ${short(`${b.tool} ${b.command}`, width - 11)}`),
        )
      case 'verification':
        // The green ones share one line, once the attempt has finished.
        if (e.ok) return []
        return [`  ${s.red('✘')} ${e.name}`, ...outputLines(e.output ?? '', lastFilled)]
      case 'attempt-finished': {
        const green = e.verifications.filter((v) => v.ok).length
        if (!green) return []
        return [`  ${s.green('✔')} ${green} verification${green === 1 ? '' : 's'} green`]
      }
      case 'pause':
        return [s.yellow(`  ⏸ Usage limit reached, pause until ${timeOfDay(e.reset, e.time)}`)]
      case 'push':
        return [s.dim(`  ↑ ${e.branch} pushed: ${e.commit.slice(0, 7)}`)]
      case 'ticket-done':
        return [
          `${s.green('✔')} ${s.bold(`#${e.ticket} done`)}${e.attempts > 1 ? ` in attempt ${e.attempts}` : ''} · commit ${e.commit.slice(0, 7)}`,
        ]
      case 'ticket-failed':
        return [
          `${s.red('✘')} ${s.bold(`#${e.ticket} failed for good`)} after ${e.attempts} attempts (red: ${e.verification}) → ready-for-human`,
        ]
      case 'warning':
        return [s.yellow(`⚠ ${e.text}`)]
      case 'run-halted':
        if (e.reason === 'error') {
          return [s.red('■ Run halted on an error'), ...haltOutput(e.message)]
        }
        if (e.reason === 'setup') {
          return [
            `  ${s.red('✘')} Setup: ${e.command}`,
            ...haltOutput(e.output),
            s.red('■ Run halted: setup failed, no ticket was taken'),
          ]
        }
        return [
          s.red(
            `■ Run halted at #${e.ticket}: usage limit without reset time, continues only with credit`,
          ),
        ]
      case 'run-finished': {
        const { started, integration, head } = state
        const integrated = [...state.tickets.values()].filter((t) => t.status === 'done').length
        const spec = started?.spec
        const target = started?.choice.targetBranch
        const choice = `Finish ${started ? FINISH[started.choice.finish] : ''}`
        const f = e.finish
        const finish =
          f.type === 'merged'
            ? `${choice}: ${integration} merged into ${target}, merge commit ${f.commit.slice(0, 7)}, spec #${spec} closed`
            : f.type === 'conflict'
              ? `${choice}: conflict with ${target}, ${integration} stays`
              : f.type === 'pr'
                ? `${choice}: ${f.url}`
                : f.type === 'none'
                  ? `${choice}: ${integration} stays`
                  : `${choice} skipped because ${SKIPPED[f.reason]}. ${
                      // After an error: the same command, which may name several specs or none.
                      f.reason === 'error'
                        ? 'Run the same command again.'
                        : `Next run: groundhog ${spec}`
                    }`
        const tickets =
          integrated === 0
            ? 'no tickets integrated'
            : `${integrated} ticket${integrated === 1 ? '' : 's'} integrated, head ${head?.slice(0, 7)}`
        const { logDir } = options
        return [
          '',
          ...e.summary.split('\n'),
          '',
          `Integration branch ${integration}: ${tickets}`,
          f.type === 'conflict' ? s.red(finish) : finish,
          s.dim(`Machine: ${hostname()}${logDir ? ` · Log: ${logDir}` : ''}`),
          ...(logDir ? [`Summary: ${join(logDir, 'summary.md')}`] : []),
        ]
      }
      default:
        return []
    }
  }
}

/** Why the finish was skipped. */
const SKIPPED = {
  'tickets open': 'tickets are open',
  'setup failed': 'setup failed',
  error: 'the run halted on an error',
  aborted: 'the run was aborted',
}

/** HH:MM in local time; if `ms` is on another day than `now`, with the date in front. */
export function timeOfDay(ms: number, now: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === new Date(now).toDateString()) return time
  return `${d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit' })} ${time}`
}

type Style = ReturnType<typeof style>
const syntaxColors = createEmphasize(common)

export function style(color: boolean) {
  const ansi = (code: number) => (t: string) => (color ? `\x1b[${code}m${t}\x1b[0m` : t)
  return {
    bold: ansi(1),
    dim: ansi(2),
    red: ansi(31),
    green: ansi(32),
    yellow: ansi(33),
    cyan: ansi(36),
    /** Syntax colours by the file's extension. */
    code: (file: string, t: string) => {
      const language = extname(file).slice(1)
      return color && language && syntaxColors.registered(language)
        ? syntaxColors.highlight(language, t).value
        : t
    },
  }
}

/** Lines of a tool result the transcript shows. */
const RESULT_MAX = 3

/** Lines of a red check's output the transcript shows. */
const CHECK_MAX = 8

const leftOut = (n: number) => `… +${n} line${n === 1 ? '' : 's'}`

/** The last lines that are not empty, below the count of those before them. */
function lastFilled(lines: string[]): string[] {
  const filled = lines.filter((l) => l.trim())
  const hidden = filled.length - CHECK_MAX
  return hidden > 0 ? [leftOut(hidden), ...filled.slice(hidden)] : filled
}

const DIFF_MAX = 12

/** A diff as in the Claude Code window: summary, line numbers, `+`/`-`. */
// ponytail: each line is coloured on its own, so multi-line strings and comments come out wrong;
// for exact colours, colour the whole file.
function diff(d: { file: string; hunks: Hunk[] }, width: number, s: Style): string[] {
  const all = d.hunks.flatMap((h) => h.lines)
  const count = (c: string) => all.filter((l) => l[0] === c).length
  const plus = count('+')
  const lines: string[] = []
  for (const h of d.hunks) {
    let oldNr = h.oldStart
    let newNr = h.newStart
    for (const l of h.lines) {
      const code = stripVTControlCharacters(l.slice(1))
        .replace(/\r/g, '')
        .slice(0, width - 9)
      const nr = (n: number) => String(n).padStart(4)
      if (l[0] === '+') lines.push(`${s.green(`${nr(newNr++)} +`)} ${s.code(d.file, code)}`)
      else if (l[0] === '-') lines.push(`${s.red(`${nr(oldNr++)} -`)} ${s.dim(code)}`)
      else {
        lines.push(`${s.dim(`${nr(newNr++)}  `)} ${s.code(d.file, code)}`)
        oldNr++
      }
    }
  }
  return [
    s.dim(`⎿ ${plus} line${plus === 1 ? '' : 's'} added, ${count('-')} removed`),
    ...lines.slice(0, DIFF_MAX).map((l) => `  ${l}`),
    ...(lines.length > DIFF_MAX ? [s.dim(`       … ${lines.length - DIFF_MAX} more lines`)] : []),
  ]
}
