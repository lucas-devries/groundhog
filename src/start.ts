import { spawnSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { EFFORTS, type Effort, MODELS } from './choice.ts'
import { installedSkills } from './claude.ts'
import { MINUTE } from './clock.ts'
import { type Config, readConfig } from './config.ts'
import { type Choice, FINISH, integrationBranch } from './engine.ts'
import { commonDir, git, gitNetwork } from './git.ts'
import { GitHubTracker } from './github.ts'
import { takeLock } from './lock.ts'
import { runsFolder } from './log.ts'
import { type Sandbox, type SrtSandbox, sandboxMissing, srtSandbox } from './sandbox.ts'
import { frontierState, isReady, type Ticket, unreachable } from './tracker.ts'
import { checkedOutElsewhere, worktreePaths } from './worktree.ts'

/** The answer of `@clack/prompts` to Ctrl+C. */
export type CtrlC = symbol

/** The parts of `@clack/prompts` the menu needs; a symbol as answer means Ctrl+C. */
export interface MenuDialog {
  note(text: string, title: string): void
  warn(text: string): void
  outro(text: string): void
  select(o: {
    message: string
    options: { value: string; label: string; hint?: string }[]
    initialValue: string
  }): Promise<string | CtrlC>
  multiselect(o: {
    message: string
    options: { value: string; label: string; hint?: string }[]
    initialValues: string[]
    required: boolean
  }): Promise<string[] | CtrlC>
  confirm(o: {
    message: string
    initialValue: boolean
    active: string
    inactive: string
  }): Promise<boolean | CtrlC>
  text(o: {
    message: string
    validate: (value: string | undefined) => string | undefined
  }): Promise<string | CtrlC>
}

export interface StartOptions {
  /** A directory in the clone. */
  directory: string
  /** The batch in the order named; empty means the human chooses it in the selection. */
  specs: number[]
  dialog: MenuDialog
  /** stdin is a terminal. */
  isTerminal: boolean
  /** What the sandbox is missing to start; empty means it can start. */
  sandboxMissing?: () => string[]
  /** Builds the `srt` sandbox of the batch. */
  srtSandbox?: typeof srtSandbox
  /** Update question at the beginning of the menu; without it there is no question. */
  update?: {
    /** The newer tag, otherwise `undefined`, also if the comparison fails. */
    newerVersion: () => string | undefined
    /** Installs the tag; throws with a message if that fails. */
    install: (tag: string) => void
  }
}

/** Everything the runs of the batch need after the menu. */
export interface Ready {
  ok: true
  /** Repo root of the clone. */
  directory: string
  config: Config
  /** The path of the worktree the run of a spec works in; the engine creates it. */
  worktree: (spec: number) => string
  /** The batch in the order it runs. */
  specs: number[]
  /** Target branch, finish, model and effort, the same for every run of the batch. */
  choice: Choice
  tracker: GitHubTracker
  /** The `gh` token. */
  token: string
  repoUrl: string
  /** The `srt` sandbox; `undefined` only with `sandbox.off`. */
  sandbox: SrtSandbox | undefined
  versions: Record<string, string>
  /** Releases the lock; call on every end. */
  release: () => void
}

export type Start = Ready | { ok: false; exitCode: number; message: string }

/** How long the trivial command at the start may take in the sandbox. */
const SANDBOX_TIME_LIMIT = 1 * MINUTE

const NOTHING_CHANGED = 'Aborted. Nothing was changed.'
const NO_TERMINAL = 'groundhog needs a spec number or a terminal. See groundhog --help.'
const NO_READY_SPEC = 'No spec is ready: no open issue has sub-issues released for the agent.'

class Abort extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message)
  }
}

/**
 * Start of a batch up to the end of the menu: start checks, lock, selection, menu. Changes
 * neither repo nor tracker; on every abort the lock is free again.
 */
export async function start({
  directory: called,
  specs: named,
  dialog,
  isTerminal,
  sandboxMissing: missing = sandboxMissing,
  srtSandbox: buildSandbox = srtSandbox,
  update,
}: StartOptions): Promise<Start> {
  let release = () => {}
  try {
    const twice = named.find((spec, i) => named.indexOf(spec) !== i)
    if (twice !== undefined) throw new Abort(`Spec #${twice} is named twice.`)
    if (named.length === 0 && !isTerminal) throw new Abort(NO_TERMINAL)
    const versions: Record<string, string> = {}
    tool(called, 'git', ['--version'])
    let directory: string
    try {
      directory = git(called, 'rev-parse', '--show-toplevel')
    } catch {
      throw new Abort('groundhog must run in a Git repo.')
    }
    const ghVersion = tool(directory, 'gh', ['--version'])
    const [major = 0, minor = 0] = (ghVersion.match(/gh version (\d+)\.(\d+)/) ?? [])
      .slice(1)
      .map(Number)
    if (major < 2 || (major === 2 && minor < 94)) {
      throw new Abort(`gh is too old (${ghVersion.split('\n')[0]}); 2.94 or newer is required.`)
    }
    const token = tool(directory, 'gh', ['auth', 'token'], () => {
      throw new Abort('gh is not logged in. Log in with `gh auth login`.')
    })
    versions.claude = tool(directory, 'claude', ['--version'])
    tool(directory, 'claude', ['auth', 'status'], () => {
      throw new Abort('claude is not logged in. Log in with `claude auth login`.')
    })

    const read = readConfig(directory)
    if (!read.ok) throw new Abort(read.errors.join('\n'))
    const config = read.config

    const lock = takeLock(directory, named.length === 1 ? named[0] : undefined, Date.now())
    if (!lock.ok) throw new Abort(lock.message)
    release = lock.release

    // Until a run takes over, a wait for the remote or for GitHub shows in the menu.
    const warn = (text: string) => dialog.warn(text)
    await gitNetwork(directory, ['fetch', '-q', '--prune', 'origin'], { warn })
    // Exactly the names spec and ticket; spec/<n> and ticket/<n> of earlier runs are no obstacle.
    const inTheWay = git(
      directory,
      'for-each-ref',
      '--format=%(refname:short)',
      'refs/heads/',
      'refs/remotes/origin/',
    )
      .split('\n')
      .filter((b) => /^(origin\/)?(spec|ticket)$/.test(b))
    if (inTheWay.length > 0) {
      throw new Abort(
        `There is a branch ${inTheWay.join(', ')}. It gets in the way of spec/* and ticket/*; rename it.`,
      )
    }
    const missingBranches = config.targetBranches.filter(
      (b) => !git(directory, 'for-each-ref', `refs/remotes/origin/${b}`),
    )
    if (missingBranches.length > 0) {
      throw new Abort(`Target branch missing on the remote: ${missingBranches.join(', ')}`)
    }

    const tracker = await GitHubTracker.connect({ directory, warn })
    let sandbox: SrtSandbox | undefined
    if (!config.sandbox.off) {
      const what = missing()
      if (what.length > 0) throw sandboxAbort(what.map((w) => `- ${w}`).join('\n'))
      sandbox = buildSandbox(config.sandbox.hosts, commonDir(directory))
    }

    const missingSkills = skills(directory, versions)
    if (missingSkills.length > 0) {
      const command = INSTALLATION.map((a) => a.join(' ')).join(' && ')
      const install =
        isTerminal &&
        answer(
          await dialog.confirm({
            message: `The skills ${missingSkills.join(', ')} are missing. Install the plugin now?`,
            initialValue: true,
            active: 'Yes',
            inactive: 'No',
          }),
        )
      if (!install) {
        throw new Abort(
          `The skills ${missingSkills.join(', ')} are missing. Install the plugin with:\n${command}`,
        )
      }
      // The human sees the installation's output directly; only the check shows whether it worked.
      for (const [file = '', ...args] of INSTALLATION) {
        spawnSync(file, args, { cwd: directory, stdio: 'inherit' })
      }
      const stillMissing = skills(directory, versions)
      if (stillMissing.length > 0) {
        throw new Abort(
          `The skills ${stillMissing.join(', ')} are still missing after the installation. Install the plugin by hand with:\n${command}`,
        )
      }
    }

    const specs = named.length > 0 ? named : await selection(dialog, tracker)
    const worktreePath = worktreePaths(directory)
    let repoUrl = ''
    for (const spec of specs) {
      repoUrl = await startCheck(tracker, spec)
      const held = await checkedOutElsewhere(directory, spec, worktreePath(spec), tracker)
      if (held) {
        throw new Abort(`${held.branch} is checked out in ${held.path}; switch away first.`)
      }
    }

    if (!isTerminal) throw new Abort('groundhog needs a terminal on stdin for the menu.')

    // Each run opens its log only later; whether it can is a start check, before any question.
    try {
      accessSync(runsFolder(directory), constants.W_OK)
    } catch (error) {
      throw new Abort(`The log folder cannot be created: ${(error as Error).message}`)
    }

    // The last start check: only a command shows whether the sandbox really starts here. It runs
    // in the repo root, as the run's worktree does not exist yet.
    if (sandbox) await trySandbox(sandbox, directory)

    const tag = update?.newerVersion()
    if (tag) {
      const yes = await dialog.confirm({
        message: `groundhog ${tag} is out. Update now?`,
        initialValue: false,
        active: 'Yes',
        inactive: 'No',
      })
      if (typeof yes === 'symbol') throw new Abort(NOTHING_CHANGED, 130)
      if (yes) {
        update?.install(tag)
        throw new Abort(
          `groundhog ${tag} is installed. Start again: groundhog ${specs.join(' ')}`,
          0,
        )
      }
    }

    const choice = await menu(dialog, specs, config, tracker)
    return {
      ok: true,
      directory,
      config,
      worktree: worktreePath,
      specs,
      choice,
      tracker,
      token,
      repoUrl,
      sandbox,
      versions,
      release,
    }
  } catch (error) {
    release()
    const exitCode = error instanceof Abort ? error.exitCode : 1
    return { ok: false, exitCode, message: (error as Error).message }
  }
}

const sandboxAbort = (why: string) => new Abort(`The sandbox is on but does not start:\n${why}`)

/** Runs one trivial command in the sandbox; if it fails, the start aborts with its output. */
async function trySandbox(sandbox: Sandbox, directory: string): Promise<void> {
  const signal = AbortSignal.timeout(SANDBOX_TIME_LIMIT)
  const { exitCode, output } = await sandbox.execute('true', { directory, signal })
  if (exitCode === 0) return
  const why = signal.aborted
    ? [output.trim(), '`true` did not end within 1 minute']
    : [output.trim() || `\`true\` ended with exit code ${exitCode}`]
  throw sandboxAbort(why.filter(Boolean).join('\n'))
}

/** Runs a tool and returns stdout; if it is missing in the `PATH`, the start aborts. */
function tool(
  directory: string,
  name: string,
  args: string[],
  failed = (stderr: string): never => {
    throw new Abort(`${name} ${args.join(' ')} failed: ${stderr}`)
  },
): string {
  const result = spawnSync(name, args, { cwd: directory, encoding: 'utf8' })
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    throw new Abort(`${name} is missing in the PATH. groundhog needs git, gh and claude.`)
  }
  if (result.status !== 0) failed(result.stderr.trim())
  return result.stdout.trim()
}

/** Ctrl+C in the menu aborts with 130. */
function answer<T>(value: T | CtrlC): T {
  if (typeof value === 'symbol') throw new Abort(NOTHING_CHANGED, 130)
  return value
}

const SKILLS = [
  'mattpocock-skills:implement',
  'mattpocock-skills:tdd',
  'mattpocock-skills:code-review',
]
const INSTALLATION = [
  ['claude', 'plugin', 'marketplace', 'add', 'mattpocock/skills'],
  ['claude', 'plugin', 'install', 'mattpocock-skills@mattpocock'],
]

/**
 * The missing skills, as the Claude adapter reports the installed ones; records the version of the
 * skill plugin in `versions`.
 */
function skills(directory: string, versions: Record<string, string>): string[] {
  const installed = installedSkills((args) => tool(directory, 'claude', args))
  const version = installed.plugins.find((p) => p.name === 'mattpocock-skills')?.version
  if (version) versions['mattpocock-skills'] = version
  return SKILLS.filter((s) => !installed.skills.includes(s))
}

/** The human chooses the batch from the ready specs, which run oldest first. */
async function selection(dialog: MenuDialog, tracker: GitHubTracker): Promise<number[]> {
  const issues = (await tracker.openIssues())
    .filter((i) => i.subIssues > 0)
    .sort((a, b) => a.number - b.number)
  const options: { value: string; label: string; hint: string }[] = []
  for (const { number, title } of issues) {
    const tickets = await tracker.taskGraph(number)
    if (!isReady(tickets, tracker.user)) continue
    const hint = describeTickets(tickets, tracker.user)
    options.push({ value: String(number), label: `#${number} ${title}`, hint })
  }
  if (options.length === 0) throw new Abort(NO_READY_SPEC, 0)
  const chosen = answer(
    await dialog.multiselect({
      message: 'Which specs should run?',
      options,
      initialValues: options.map((o) => o.value),
      required: true,
    }),
  )
  // The answer has the order of the ticks; the batch runs in the order of the list.
  return chosen.map(Number).sort((a, b) => a - b)
}

/** Checks the labels and the sub-issues of a spec; returns the repo URL. */
async function startCheck(tracker: GitHubTracker, spec: number): Promise<string> {
  const check = await tracker.startCheck(spec)
  if (check.missingLabels.length > 0) {
    throw new Abort(
      `The repo is missing the label ${check.missingLabels.join(' and ')}. Create it on GitHub.`,
    )
  }
  if (check.subIssues === 0) {
    throw new Abort(
      `Spec #${spec} has no sub-issues. groundhog only takes native sub-issues as tickets; ` +
        '"Part of #n" in the text does not count. Link the tickets in the spec on GitHub under ' +
        '"Sub-issues" (Add existing issue).',
    )
  }
  return check.url
}

/** The size of a run, as the selection and the "This run" note show it. */
function describeTickets(tickets: Ticket[], user: string): string {
  // Released, even if still blocked or taken.
  const released = tickets.filter((t) =>
    ['workable', 'blocked', 'taken'].includes(frontierState(t, user)),
  )
  return `${tickets.length} tickets, ${released.length} of them released for the agent`
}

/**
 * What the "This run" note says about the tickets the run cannot reach: one line per root cause
 * with the tickets behind it, and that the finish will not run. Empty if every ticket can be
 * reached.
 */
function unreachableLines(tickets: Ticket[], user: string): string[] {
  // Lowest number first, for the order of the lines.
  const stuck = unreachable(tickets, user).sort((a, b) => a.number - b.number)
  if (stuck.length === 0) return []
  const inSpec = new Set(tickets.map((t) => t.number))
  const roots = stuck.flatMap((t) => {
    const causes = rootCauses(t, inSpec, user)
    return causes.length > 0 ? [{ number: t.number, causes }] : []
  })
  const lines = roots.map(({ number, causes }) => {
    const behind = new Set([number])
    // A set grows while it is walked, so this follows any number of steps.
    for (const blocker of behind) {
      for (const t of stuck) {
        if (t.blockers.some((b) => b.number === blocker)) behind.add(t.number)
      }
    }
    behind.delete(number)
    const root = `#${number} ${causes.join(', ')}`
    return behind.size > 0 ? `${root} → ${issueList([...behind])} unreachable` : root
  })
  return [
    ...lines,
    `The finish will not run in this run: it needs every ticket closed, and ${issueList(stuck.map((t) => t.number))} cannot be reached.`,
  ]
}

/** `#1, #2`, lowest number first. */
const issueList = (numbers: number[]) =>
  numbers
    .toSorted((a, b) => a - b)
    .map((n) => `#${n}`)
    .join(', ')

/** Why a ticket cannot be reached by its own fault; empty if only its blockers in the spec hold it. */
function rootCauses(t: Ticket, inSpec: Set<number>, user: string): string[] {
  const causes: string[] = []
  // The frontier rule without the blockers: what holds the ticket even once they are closed.
  const state = frontierState({ ...t, blockers: [] }, user)
  if (state === 'ready-for-human' || state === 'not released') causes.push(state)
  if (state === 'taken') {
    causes.push(`claimed by ${t.assignees.filter((a) => a !== user).join(', ')}`)
  }
  const outside = t.blockers.filter((b) => b.open && !inSpec.has(b.number)).map((b) => b.number)
  if (outside.length > 0) causes.push(`blocked by open ${issueList(outside)} outside the spec`)
  return causes
}

async function menu(
  dialog: MenuDialog,
  specs: number[],
  config: Config,
  tracker: GitHubTracker,
): Promise<Choice> {
  const integration = specs.map(integrationBranch).join(', ')
  const { sandbox } = config
  for (const spec of specs) {
    const tickets = await tracker.taskGraph(spec)
    dialog.note(
      [
        `Spec #${spec}`,
        describeTickets(tickets, tracker.user),
        ...unreachableLines(tickets, tracker.user),
        `Checks: ${config.checks.join(' · ')}`,
        `Sandbox: ${sandbox.off ? 'off' : 'on (srt)'}`,
        `Attempts per ticket: ${config.attempts}`,
        `Session time limit: ${config.sessionTimeLimit} minutes`,
        ...(config.model ? [`Model: ${config.model}`] : []),
        ...(config.effort ? [`Effort: ${config.effort}`] : []),
      ].join('\n'),
      'This run',
    )
  }
  if (sandbox.off) {
    dialog.warn(
      'The sandbox is off: sessions run in auto mode without boundaries on this machine, with your gh token.',
    )
  }
  const targetBranch = answer(
    await dialog.select({
      message: 'Target branch: where does the work flow in the end?',
      options: config.targetBranches.map((b) => ({ value: b, label: b })),
      initialValue: config.targetBranches[0] ?? '',
    }),
  )
  const finish = answer(
    await dialog.select({
      message: `Finish: what happens to ${integration} once all tickets are closed?`,
      options: [
        {
          value: 'merge',
          label: FINISH.merge,
          hint: `groundhog merges into ${targetBranch} and pushes`,
        },
        { value: 'pr', label: FINISH.pr, hint: `groundhog opens a PR into ${targetBranch}` },
        {
          value: 'none',
          label: FINISH.none,
          hint: `${integration} ${specs.length > 1 ? 'stay' : 'stays'}`,
        },
      ],
      initialValue: targetBranch === 'main' ? 'pr' : 'merge',
    }),
  ) as Choice['finish']
  if (targetBranch === 'main' && finish === 'merge') {
    dialog.warn(
      `If all tickets are closed at the end, groundhog merges ${integration} into main and pushes, without asking.`,
    )
    const yes = answer(
      await dialog.confirm({
        message: 'Merge into main without asking again?',
        initialValue: false,
        active: 'Yes',
        inactive: 'No',
      }),
    )
    if (!yes) throw new Abort(NOTHING_CHANGED)
  }
  const model = config.model ?? (await askModel(dialog))
  const effort =
    config.effort ??
    (answer(
      await dialog.select({
        message: 'Effort: how hard does every session think?',
        options: EFFORTS.map((e) => ({ value: e, label: e })),
        initialValue: 'high',
      }),
    ) as Effort)
  dialog.outro('No more input needed from here on.')
  return { targetBranch, finish, model, effort }
}

/** The model of the batch: an alias, or "other…" and any name typed in. */
async function askModel(dialog: MenuDialog): Promise<string> {
  const model = answer(
    await dialog.select({
      message: 'Model: which model runs every session?',
      options: [
        ...MODELS.map((m) => ({ value: m, label: m })),
        { value: 'other', label: 'other…' },
      ],
      initialValue: 'opus',
    }),
  )
  if (model !== 'other') return model
  const name = answer(
    await dialog.text({
      message: 'Model name: an alias or a full name',
      validate: (v) => (v?.trim() ? undefined : 'A model name is needed.'),
    }),
  )
  return name.trim()
}
