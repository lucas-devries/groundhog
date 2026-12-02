import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EFFORTS, type Effort, MODELS } from './choice.ts'
import {
  type Config,
  DEFAULT_ATTEMPTS,
  DEFAULT_SESSION_TIME_LIMIT,
  FILE,
  readConfig,
} from './config.ts'
import { git, gitNetwork, gitWithHooks } from './git.ts'
import { FIXED_HOSTS } from './sandbox.ts'
import type { CtrlC } from './start.ts'

type Validate = (value: string | undefined) => string | undefined

/** The questions of `init`. Fits `@clack/prompts`; a symbol as answer means Ctrl+C. */
export interface Dialog {
  multiline(o: {
    message: string
    initialValue: string
    validate?: Validate
  }): Promise<string | CtrlC>
  text(o: { message: string; initialValue: string; validate?: Validate }): Promise<string | CtrlC>
  multiselect(o: {
    message: string
    options: { value: string; label: string }[]
    initialValues: string[]
    required: true
  }): Promise<string[] | CtrlC>
  select(o: {
    message: string
    options: { value: string; label: string }[]
    initialValue: string
  }): Promise<string | CtrlC>
  confirm(o: {
    message: string
    initialValue: boolean
    active: string
    inactive: string
  }): Promise<boolean | CtrlC>
  info(text: string): void
}

export interface InitOptions {
  directory: string
  dialog: Dialog
  isTerminal: boolean
  ghLoggedIn?: () => boolean
}

const abort = (message: string) => ({ exitCode: 1, message })
const CTRL_C = { exitCode: 130, message: `Aborted. ${FILE} was not written.` }
/** The answer that leaves model or effort open, so the menu asks for it at every start. */
const ASK = { value: 'ask', label: 'ask at every start' }

/**
 * `groundhog init`: asks for the project config, writes only `groundhog.json` and, if it differs
 * from the committed one, commits it on request. Never pushes.
 */
export async function init({
  directory,
  dialog,
  isTerminal,
  ghLoggedIn = () => spawnSync('gh', ['auth', 'status'], { stdio: 'ignore' }).status === 0,
}: InitOptions): Promise<{ exitCode: number; message: string }> {
  let root: string | undefined
  try {
    root = git(directory, 'rev-parse', '--show-toplevel')
  } catch {}
  if (root === undefined || realpathSync(root) !== realpathSync(directory)) {
    return abort('groundhog init must run in the root of a Git repo.')
  }
  let url = ''
  try {
    url = git(directory, 'config', '--get', 'remote.origin.url')
  } catch {}
  if (!/github\.com[:/]/.test(url)) {
    return abort('groundhog init needs a GitHub remote as origin.')
  }
  if (!ghLoggedIn()) return abort('gh is not logged in. Log in with `gh auth login`.')
  if (!isTerminal) return abort('groundhog init needs a terminal on stdin.')

  const suggestedSetup = existsSync(join(directory, 'package-lock.json')) ? ['npm ci'] : []
  let defaults: Config = {
    checks: nodeChecks(directory),
    setup: suggestedSetup,
    attempts: DEFAULT_ATTEMPTS,
    sessionTimeLimit: DEFAULT_SESSION_TIME_LIMIT,
    targetBranches: [],
    sandbox: { hosts: [], off: false },
  }
  const read = readConfig(directory)
  if (read.ok) {
    // An empty `setup` in the file is the human's answer; only a missing one gets the suggestion.
    const inFile = 'setup' in JSON.parse(readFileSync(join(directory, FILE), 'utf8'))
    defaults = { ...read.config, setup: inFile ? read.config.setup : suggestedSetup }
  } else if (!read.missing) {
    dialog.info(`${FILE} is invalid:\n${read.errors.map((e) => `- ${e}`).join('\n')}`)
    const recreate = await dialog.confirm({
      message: `Create ${FILE} anew?`,
      initialValue: false,
      active: 'Yes',
      inactive: 'No',
    })
    if (typeof recreate === 'symbol') return CTRL_C
    if (!recreate) return abort(`${FILE} stays unchanged.`)
  }

  const checks = await dialog.multiline({
    message: 'Checks: one command per line, run in this order in the repo root',
    initialValue: defaults.checks.join('\n'),
    validate: (v) => (lines(v).length > 0 ? undefined : 'At least one check is required.'),
  })
  if (typeof checks === 'symbol') return CTRL_C

  const setup = await dialog.multiline({
    message: 'Setup: one command per line, run once in a new worktree (empty: none)',
    initialValue: defaults.setup.join('\n'),
  })
  if (typeof setup === 'symbol') return CTRL_C

  const retries = { warn: (text: string) => dialog.info(text) }
  const head = await gitNetwork(directory, ['ls-remote', '--symref', 'origin', 'HEAD'], retries)
  const defaultBranch = head.match(/^ref: refs\/heads\/(\S+)\tHEAD/m)?.[1]
  const remote = (await gitNetwork(directory, ['ls-remote', '--heads', 'origin'], retries))
    .split('\n')
    .map((l) => l.split('\trefs/heads/')[1])
    .filter((b): b is string => b !== undefined)
    .sort()
  const front = defaults.targetBranches.filter((b) => remote.includes(b))
  if (front.length === 0 && defaultBranch !== undefined) front.push(defaultBranch)
  const order = [...new Set([...front, ...remote])]
  const targetBranches = await dialog.multiselect({
    message: 'Target branches: where may a run merge? The first one is preselected.',
    options: order.map((b) => ({ value: b, label: b })),
    initialValues: front,
    required: true,
  })
  if (typeof targetBranches === 'symbol') return CTRL_C

  dialog.info(`The sandbox always reaches: ${FIXED_HOSTS.join(', ')}`)
  const hosts = await dialog.text({
    message: 'Additional hosts, comma-separated (empty: none)',
    initialValue: defaults.sandbox.hosts.join(', '),
  })
  if (typeof hosts === 'symbol') return CTRL_C

  const attempts = await dialog.text({
    message: 'Attempts per ticket (1 to 10)',
    initialValue: String(defaults.attempts),
    validate: (v) => (wholeNumberUpTo(v, 10) ? undefined : 'A whole number from 1 to 10.'),
  })
  if (typeof attempts === 'symbol') return CTRL_C

  const sessionTimeLimit = await dialog.text({
    message: 'Session time limit in minutes (1 to 240)',
    initialValue: String(defaults.sessionTimeLimit),
    validate: (v) =>
      wholeNumberUpTo(v, 240) ? undefined : 'A whole number of minutes from 1 to 240.',
  })
  if (typeof sessionTimeLimit === 'symbol') return CTRL_C

  // A name that is not an alias comes back under "other…".
  const typedIn = MODELS.some((m) => m === defaults.model) ? undefined : defaults.model
  const modelAnswer = await dialog.select({
    message: 'Model: which model runs every session?',
    options: [
      ...MODELS.map((m) => ({ value: m, label: m })),
      { value: 'other', label: 'other…' },
      ASK,
    ],
    initialValue: typedIn === undefined ? (defaults.model ?? ASK.value) : 'other',
  })
  if (typeof modelAnswer === 'symbol') return CTRL_C
  // Decided on the answer, not the name: a model typed in as "ask" is still a model.
  let model = modelAnswer === ASK.value ? undefined : modelAnswer
  if (modelAnswer === 'other') {
    const name = await dialog.text({
      message: 'Model name: an alias or a full name',
      initialValue: typedIn ?? '',
      validate: (v) => (v?.trim() ? undefined : 'A model name is needed.'),
    })
    if (typeof name === 'symbol') return CTRL_C
    model = name.trim()
  }

  const effort = await dialog.select({
    message: 'Effort: how hard does every session think?',
    options: [...EFFORTS.map((e) => ({ value: e, label: e })), ASK],
    initialValue: defaults.effort ?? ASK.value,
  })
  if (typeof effort === 'symbol') return CTRL_C

  const config: Config = {
    checks: lines(checks),
    setup: lines(setup),
    attempts: Number(attempts),
    sessionTimeLimit: Number(sessionTimeLimit),
    ...(model !== undefined && { model }),
    ...(effort !== ASK.value && { effort: effort as Effort }),
    targetBranches: order.filter((b) => targetBranches.includes(b)),
    sandbox: {
      hosts: hosts
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean),
      off: defaults.sandbox.off,
    },
  }
  writeFileSync(join(directory, FILE), `${JSON.stringify(config, null, 2)}\n`)

  // The flags also report an untracked or ignored file, whatever the git config hides.
  if (!git(directory, 'status', '--porcelain', '--untracked-files=all', '--ignored', '--', FILE)) {
    return {
      exitCode: 0,
      message: `The project config ${FILE} is unchanged. Start groundhog <spec>.`,
    }
  }
  const commit = await dialog.confirm({
    message: `Commit ${FILE} now?`,
    initialValue: true,
    active: 'Yes',
    inactive: 'No',
  })
  if (typeof commit === 'symbol') {
    return { exitCode: 130, message: `Aborted. ${FILE} was written but not committed.` }
  }
  if (!commit) {
    return {
      exitCode: 0,
      message: `${FILE} written. Commit the file, then start groundhog <spec>.`,
    }
  }
  try {
    git(directory, 'add', '--', FILE)
    // With a path, `commit` takes only this file and leaves everything else staged.
    // The human's own commit, so their hooks run, as they would on the command line.
    gitWithHooks(directory, 'commit', '-m', 'Configure groundhog', '--', FILE)
  } catch (error) {
    // Git reports some refusals on stdout, not on stderr. `join` drops a missing stream.
    const { stdout, stderr } = error as { stdout?: string; stderr?: string }
    const output = [stdout, stderr].join('').trim()
    return abort(`${output}\n${FILE} written, but the commit failed. Commit ${FILE} yourself.`)
  }
  return { exitCode: 0, message: `${FILE} committed. Start groundhog <spec>.` }
}

const lines = (text = '') =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

const wholeNumberUpTo = (v = '', max: number) =>
  /^\s*\d+\s*$/.test(v) && Number(v) >= 1 && Number(v) <= max

/** Suggestion for a Node project: install matching the lockfile, then typecheck, lint, test. */
function nodeChecks(directory: string): string[] {
  const pkg = join(directory, 'package.json')
  if (!existsSync(pkg)) return []
  const lockfiles: [string, string, string][] = [
    ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile', 'pnpm'],
    ['yarn.lock', 'yarn install --frozen-lockfile', 'yarn'],
    ['bun.lock', 'bun install --frozen-lockfile', 'bun'],
    ['bun.lockb', 'bun install --frozen-lockfile', 'bun'],
    ['package-lock.json', 'npm ci', 'npm'],
  ]
  const [, install, pm] = lockfiles.find(([file]) => existsSync(join(directory, file))) ?? [
    '',
    'npm install',
    'npm',
  ]
  let scripts: Record<string, unknown> = {}
  try {
    scripts = JSON.parse(readFileSync(pkg, 'utf8')).scripts ?? {}
  } catch {}
  return [
    install,
    ...['typecheck', 'lint', 'test'].filter((s) => s in scripts).map((s) => `${pm} run ${s}`),
  ]
}
