import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { git } from './git.ts'
import { type Dialog, init } from './init.ts'
import { FIXED_HOSTS } from './sandbox.ts'
import { commitFile, throwawayRepo } from './testing/throwaway-repo.ts'

const CANCEL = Symbol('Ctrl+C')
type Answer = string | string[] | boolean | typeof CANCEL

/** Scripted dialog: answers the questions in order and records what was shown. */
function fakeDialog(answers: Answer[]) {
  const shown: unknown[] = []
  const answer = async (question: unknown) => {
    shown.push(question)
    const a = answers.shift()
    if (a === undefined) throw new Error(`no answer for ${JSON.stringify(question)}`)
    return a
  }
  const dialog = {
    multiline: (o) => answer({ kind: 'multiline', ...o }),
    text: (o) => answer({ kind: 'text', ...o }),
    multiselect: (o) => answer({ kind: 'multiselect', ...o }),
    select: (o) => answer({ kind: 'select', ...o }),
    confirm: (o) => answer({ kind: 'confirm', ...o }),
    info: (text) => shown.push({ kind: 'info', text }),
  } as Dialog
  return { dialog, shown }
}

/** A clone whose origin looks like a GitHub remote, with the remote branches main, develop, old. */
function githubClone(): string {
  const { remote, clone } = throwawayRepo()
  for (const b of ['develop', 'old']) git(clone, 'push', '-q', 'origin', `main:${b}`)
  const url = 'https://github.com/example/project.git'
  git(clone, 'remote', 'set-url', 'origin', url)
  git(clone, 'config', `url.${remote}.insteadOf`, url)
  return clone
}

const start = (directory: string, dialog: Dialog, env = {}) =>
  init({ directory, dialog, isTerminal: true, ghLoggedIn: () => true, ...env })

const file = (directory: string) => readFileSync(join(directory, 'groundhog.json'), 'utf8')

test('on No, init writes groundhog.json with all fields, commits nothing and names the next step', async () => {
  const clone = githubClone()
  const { dialog } = fakeDialog([
    'npm test\n\n  npm run lint  \n',
    'npm ci\n\n  make deps  \n',
    ['main', 'develop'],
    'a.com, b.com',
    '5',
    '45',
    'opus',
    'xhigh',
    false,
  ])

  const result = await start(clone, dialog)

  expect(file(clone)).toBe(
    `{
  "checks": [
    "npm test",
    "npm run lint"
  ],
  "setup": [
    "npm ci",
    "make deps"
  ],
  "attempts": 5,
  "sessionTimeLimit": 45,
  "model": "opus",
  "effort": "xhigh",
  "targetBranches": [
    "main",
    "develop"
  ],
  "sandbox": {
    "hosts": [
      "a.com",
      "b.com"
    ],
    "off": false
  }
}
`,
  )
  expect(git(clone, 'status', '--porcelain')).toBe('?? groundhog.json')
  expect(git(clone, 'log', '--format=%s')).toBe('init')
  expect(result.exitCode).toBe(0)
  expect(result.message.split('\n').at(-1)).toMatch(/groundhog\.json.*commit.*groundhog <spec>/i)
})

test('on Yes, init commits a new groundhog.json on the current branch and says so', async () => {
  const clone = githubClone()
  git(clone, 'switch', '-q', '-c', 'setup')
  const { dialog } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', true])

  const result = await start(clone, dialog)

  expect(git(clone, 'branch', '--show-current')).toBe('setup')
  expect(git(clone, 'log', '--format=%s')).toBe('Configure groundhog\ninit')
  expect(git(clone, 'show', '--name-status', '--format=')).toBe('A\tgroundhog.json')
  expect(git(clone, 'status', '--porcelain')).toBe('')
  expect(result).toEqual({
    exitCode: 0,
    message: 'groundhog.json committed. Start groundhog <spec>.',
  })
})

test('on Yes, a changed groundhog.json is committed alone; other changes stay and nothing is pushed', async () => {
  const clone = githubClone()
  commitFile(clone, 'groundhog.json', 'broken', 'old config')
  commitFile(clone, 'unstaged.txt', 'old', 'unstaged')
  writeFileSync(join(clone, 'unstaged.txt'), 'new')
  writeFileSync(join(clone, 'staged.txt'), 'new')
  git(clone, 'add', 'staged.txt')
  const heads = git(clone, 'ls-remote', '--heads', 'origin')
  const { dialog } = fakeDialog([true, 'true', '', ['main'], '', '3', '60', 'ask', 'ask', true])

  const result = await start(clone, dialog)

  expect(result).toMatchObject({ exitCode: 0, message: expect.stringContaining('committed') })
  expect(git(clone, 'log', '--format=%s', '-2')).toBe('Configure groundhog\nunstaged')
  expect(git(clone, 'show', '--name-status', '--format=')).toBe('M\tgroundhog.json')
  expect(git(clone, 'status', '--porcelain')).toBe('A  staged.txt\n M unstaged.txt')
  expect(git(clone, 'ls-remote', '--heads', 'origin')).toBe(heads)
})

test('a second init that keeps every value of a committed config asks no commit question', async () => {
  const clone = githubClone()
  await start(clone, fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', true]).dialog)
  // Hides untracked and ignored files from a plain `git status`; init must not rely on that.
  git(clone, 'config', 'status.showUntrackedFiles', 'no')
  const head = git(clone, 'rev-parse', 'HEAD')
  const { dialog, shown } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask'])

  const result = await start(clone, dialog)

  expect(shown).not.toContainEqual(expect.objectContaining({ kind: 'confirm' }))
  expect(git(clone, 'rev-parse', 'HEAD')).toBe(head)
  expect(result.exitCode).toBe(0)
  expect(result.message).toMatch(/^[^\n]*project config.*unchanged.*groundhog <spec>[^\n]*$/)
})

test('confirming a prefilled fixed model and effort, a full name included, leaves the file unchanged', async () => {
  const clone = githubClone()
  await start(
    clone,
    fakeDialog(['true', '', ['main'], '', '3', '60', 'other', 'claude-x-1', 'max', true]).dialog,
  )
  const before = file(clone)
  const { dialog, shown } = fakeDialog([
    'true',
    '',
    ['main'],
    '',
    '3',
    '60',
    'other',
    'claude-x-1',
    'max',
  ])

  const result = await start(clone, dialog)

  expect(file(clone)).toBe(before)
  expect(shown).not.toContainEqual(expect.objectContaining({ kind: 'confirm' }))
  expect(result.message).toMatch(/unchanged/)
})

test('a second init with a changed value asks the commit question again', async () => {
  const clone = githubClone()
  await start(clone, fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', true]).dialog)
  const { dialog, shown } = fakeDialog(['true', '', ['main'], '', '4', '60', 'ask', 'ask', true])

  const result = await start(clone, dialog)

  expect(shown.at(-1)).toMatchObject({ kind: 'confirm', message: 'Commit groundhog.json now?' })
  expect(git(clone, 'log', '--format=%s')).toBe('Configure groundhog\nConfigure groundhog\ninit')
  expect(git(clone, 'status', '--porcelain')).toBe('')
  expect(result.exitCode).toBe(0)
})

test('an untracked config is offered for commit even if git status hides untracked files', async () => {
  const clone = githubClone()
  git(clone, 'config', 'status.showUntrackedFiles', 'no')
  const { dialog } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', true])

  await start(clone, dialog)

  expect(git(clone, 'show', '--name-status', '--format=')).toBe('A\tgroundhog.json')
})

test('init asks nine questions: checks, setup, target branches with the default branch first, hosts below the fixed list, attempts, session time limit, model, effort, commit', async () => {
  const clone = githubClone()
  const { dialog, shown } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', false])

  await start(clone, dialog)

  expect(shown).toEqual([
    expect.objectContaining({ kind: 'multiline', initialValue: '' }),
    expect.objectContaining({ kind: 'multiline', initialValue: '' }),
    expect.objectContaining({
      kind: 'multiselect',
      options: [
        { value: 'main', label: 'main' },
        { value: 'develop', label: 'develop' },
        { value: 'old', label: 'old' },
      ],
      initialValues: ['main'],
    }),
    { kind: 'info', text: expect.stringContaining(FIXED_HOSTS.join(', ')) },
    expect.objectContaining({ kind: 'text', initialValue: '' }),
    expect.objectContaining({ kind: 'text', initialValue: '3' }),
    expect.objectContaining({
      kind: 'text',
      message: 'Session time limit in minutes (1 to 240)',
      initialValue: '60',
    }),
    {
      kind: 'select',
      message: 'Model: which model runs every session?',
      options: [
        { value: 'fable', label: 'fable' },
        { value: 'opus', label: 'opus' },
        { value: 'sonnet', label: 'sonnet' },
        { value: 'haiku', label: 'haiku' },
        { value: 'other', label: 'other…' },
        { value: 'ask', label: 'ask at every start' },
      ],
      initialValue: 'ask',
    },
    {
      kind: 'select',
      message: 'Effort: how hard does every session think?',
      options: [
        { value: 'low', label: 'low' },
        { value: 'medium', label: 'medium' },
        { value: 'high', label: 'high' },
        { value: 'xhigh', label: 'xhigh' },
        { value: 'max', label: 'max' },
        { value: 'ask', label: 'ask at every start' },
      ],
      initialValue: 'ask',
    },
    {
      kind: 'confirm',
      message: 'Commit groundhog.json now?',
      initialValue: true,
      active: 'Yes',
      inactive: 'No',
    },
  ])
  expect(JSON.parse(file(clone))).toMatchObject({
    attempts: 3,
    sessionTimeLimit: 60,
    sandbox: { hosts: [] },
  })
})

test('checks need at least one command, attempts a whole number from 1 to 10, the session time limit one from 1 to 240', async () => {
  const { dialog, shown } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', false])
  await start(githubClone(), dialog)
  type Validates = { validate: (value: string) => string | undefined }
  const checks = shown[0] as Validates
  const attempts = shown[5] as Validates

  expect(checks.validate(' \n ')).toBeDefined()
  expect(checks.validate('npm test')).toBeUndefined()
  for (const wrong of ['', '0', '11', '2.5', 'three'])
    expect(attempts.validate(wrong)).toBeDefined()
  for (const good of ['1', '10', ' 4 ']) expect(attempts.validate(good)).toBeUndefined()
  const sessionTimeLimit = shown[6] as Validates
  for (const wrong of ['', '0', '241', '2.5', '1e2', 'sixty'])
    expect(sessionTimeLimit.validate(wrong)).toBe('A whole number of minutes from 1 to 240.')
  for (const good of ['1', '240', ' 90 ']) {
    expect(sessionTimeLimit.validate(good)).toBeUndefined()
  }
})

test('the order of the target branches follows the list, not the selection', async () => {
  const clone = githubClone()
  const { dialog } = fakeDialog([
    'true',
    '',
    ['develop', 'main'],
    '',
    '3',
    '60',
    'ask',
    'ask',
    false,
  ])

  await start(clone, dialog)

  expect(JSON.parse(file(clone)).targetBranches).toEqual(['main', 'develop'])
})

test.each([
  ['package-lock.json', 'npm ci', 'npm run'],
  ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile', 'pnpm run'],
  ['yarn.lock', 'yarn install --frozen-lockfile', 'yarn run'],
  ['bun.lock', 'bun install --frozen-lockfile', 'bun run'],
  [undefined, 'npm install', 'npm run'],
])(
  'Node project with %s: suggestion from the lockfile and the scripts typecheck, lint, test',
  async (lockfile, install, run) => {
    const clone = githubClone()
    const scripts = { build: 'tsc', test: 'vitest', typecheck: 'tsc --noEmit', lint: 'biome check' }
    writeFileSync(join(clone, 'package.json'), JSON.stringify({ scripts }))
    if (lockfile) writeFileSync(join(clone, lockfile), '')
    const { dialog, shown } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', false])

    await start(clone, dialog)

    expect(shown[0]).toMatchObject({
      initialValue: `${install}\n${run} typecheck\n${run} lint\n${run} test`,
    })
  },
)

test.each<[string, string | undefined, string]>([
  ['no config and a package-lock.json', undefined, 'npm ci'],
  ['a config without setup and a package-lock.json', '', 'npm ci'],
  ['an existing empty setup and a package-lock.json', '"setup": [],', ''],
])('setup suggestion with %s', async (_, setup, suggestion) => {
  const clone = githubClone()
  writeFileSync(join(clone, 'package-lock.json'), '')
  if (setup !== undefined) {
    writeFileSync(
      join(clone, 'groundhog.json'),
      `{ ${setup} "checks": ["true"], "targetBranches": ["main"] }`,
    )
  }
  const { dialog, shown } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', false])

  await start(clone, dialog)

  expect(shown[1]).toMatchObject({ kind: 'multiline', initialValue: suggestion })
  // The empty answer is accepted, whatever was suggested.
  const { validate } = shown[1] as { validate?: (v: string) => string | undefined }
  expect(validate?.('')).toBeUndefined()
  expect(JSON.parse(file(clone)).setup).toEqual([])
})

test('Ctrl+C at any of the earlier questions, the model name included, writes nothing', async () => {
  for (let question = 0; question < 9; question++) {
    const clone = githubClone()
    const answers: Answer[] = ['true', '', ['main'], '', '3', '60', 'other', 'x', 'high']
    answers[question] = CANCEL
    const { dialog } = fakeDialog(answers)

    const result = await start(clone, dialog)

    expect(existsSync(join(clone, 'groundhog.json'))).toBe(false)
    expect(result.exitCode).toBe(130)
  }
})

test('a chosen alias and level are written to groundhog.json', async () => {
  const clone = githubClone()
  const { dialog } = fakeDialog(['true', '', ['main'], '', '3', '60', 'sonnet', 'max', false])

  await start(clone, dialog)

  expect(JSON.parse(file(clone))).toMatchObject({ model: 'sonnet', effort: 'max' })
})

test('"other…" asks for the model name and writes it trimmed', async () => {
  const clone = githubClone()
  const answers = ['true', '', ['main'], '', '3', '60', 'other', ' claude-x-1 ', 'low', false]
  const { dialog, shown } = fakeDialog(answers)

  await start(clone, dialog)

  expect(shown[7]).toMatchObject({
    kind: 'select',
    options: expect.arrayContaining([{ value: 'other', label: 'other…' }]),
  })
  const name = shown[8] as { kind: string; initialValue: string; validate: (v: string) => unknown }
  expect(name).toMatchObject({ kind: 'text', initialValue: '' })
  expect(name.validate(' ')).toBe('A model name is needed.')
  expect(name.validate('x')).toBeUndefined()
  expect(JSON.parse(file(clone))).toMatchObject({ model: 'claude-x-1', effort: 'low' })
})

test('a model typed in as "ask" is written, not taken for "ask at every start"', async () => {
  const clone = githubClone()
  const answers = ['true', '', ['main'], '', '3', '60', 'other', 'ask', 'high', false]

  await start(clone, fakeDialog(answers).dialog)

  expect(JSON.parse(file(clone))).toMatchObject({ model: 'ask' })
})

test('"ask at every start" writes no model or effort key', async () => {
  const clone = githubClone()
  const { dialog, shown } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', false])

  await start(clone, dialog)

  for (const question of shown.slice(7, 9)) {
    expect(question).toMatchObject({
      kind: 'select',
      options: expect.arrayContaining([{ value: 'ask', label: 'ask at every start' }]),
    })
  }
  const written = JSON.parse(file(clone))
  expect(written).not.toHaveProperty('model')
  expect(written).not.toHaveProperty('effort')
})

test.each<[string, object, (string | undefined)[], string | undefined]>([
  ['no file', {}, ['ask', 'ask'], undefined],
  ['an alias and a level', { model: 'haiku', effort: 'low' }, ['haiku', 'low'], undefined],
  ['an alias, then "other…"', { model: 'haiku' }, ['haiku', 'ask'], ''],
  ['a full model name', { model: 'claude-x-1' }, ['other', 'ask'], 'claude-x-1'],
])('model and effort preselect the file with %s', async (_, keys, preselected, prefilled) => {
  const clone = githubClone()
  if (Object.keys(keys).length > 0) {
    writeFileSync(
      join(clone, 'groundhog.json'),
      JSON.stringify({ checks: ['true'], targetBranches: ['main'], ...keys }),
    )
  }
  const model = prefilled === undefined ? [preselected[0] as string] : ['other', 'x']
  const { dialog, shown } = fakeDialog([
    'true',
    '',
    ['main'],
    '',
    '3',
    '60',
    ...model,
    'high',
    false,
  ])

  await start(clone, dialog)

  const selects = shown.filter((q) => (q as { kind: string }).kind === 'select')
  expect(selects.map((q) => (q as { initialValue: string }).initialValue)).toEqual(preselected)
  if (prefilled !== undefined) {
    expect(shown[8]).toMatchObject({ kind: 'text', initialValue: prefilled })
  }
})

test('Ctrl+C at the commit question leaves the file written and uncommitted', async () => {
  const clone = githubClone()
  const { dialog } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', CANCEL])

  const result = await start(clone, dialog)

  expect(JSON.parse(file(clone))).toMatchObject({ checks: ['true'] })
  expect(git(clone, 'status', '--porcelain')).toBe('?? groundhog.json')
  expect(git(clone, 'log', '--format=%s')).toBe('init')
  expect(result).toEqual({
    exitCode: 130,
    message: 'Aborted. groundhog.json was written but not committed.',
  })
})

test('on Yes with a failing pre-commit hook, init shows the error of git and keeps the file', async () => {
  const clone = githubClone()
  const hook = join(clone, '.git', 'hooks', 'pre-commit')
  writeFileSync(hook, '#!/bin/sh\necho "hook says no"\nexit 1\n', { mode: 0o755 })
  const { dialog } = fakeDialog(['true', '', ['main'], '', '3', '60', 'ask', 'ask', true])

  const result = await start(clone, dialog)

  expect(JSON.parse(file(clone))).toMatchObject({ checks: ['true'] })
  expect(git(clone, 'status', '--porcelain', '--', 'groundhog.json')).toMatch(/groundhog\.json/)
  expect(git(clone, 'log', '--format=%s')).toBe('init')
  expect(result.exitCode).toBe(1)
  expect(result.message).toContain('hook says no')
  expect(result.message).toMatch(/commit groundhog\.json yourself/i)
})

test('second call: existing values as defaults, sandbox.off is kept', async () => {
  const clone = githubClone()
  writeFileSync(
    join(clone, 'groundhog.json'),
    JSON.stringify({
      checks: ['make test', 'make lint'],
      setup: ['make deps', 'make tools'],
      attempts: 7,
      sessionTimeLimit: 120,
      targetBranches: ['develop', 'main'],
      sandbox: { hosts: ['x.com', 'y.com'], off: true },
    }),
  )
  // A package-lock.json does not replace the existing setup.
  writeFileSync(join(clone, 'package-lock.json'), '')
  const { dialog, shown } = fakeDialog([
    'make test',
    'make deps',
    ['main', 'develop'],
    'x.com',
    '7',
    '120',
    'ask',
    'ask',
    false,
  ])

  await start(clone, dialog)

  expect(shown).toEqual([
    expect.objectContaining({ initialValue: 'make test\nmake lint' }),
    expect.objectContaining({ initialValue: 'make deps\nmake tools' }),
    expect.objectContaining({
      options: [
        { value: 'develop', label: 'develop' },
        { value: 'main', label: 'main' },
        { value: 'old', label: 'old' },
      ],
      initialValues: ['develop', 'main'],
    }),
    expect.objectContaining({ kind: 'info' }),
    expect.objectContaining({ initialValue: 'x.com, y.com' }),
    expect.objectContaining({ initialValue: '7' }),
    expect.objectContaining({ initialValue: '120' }),
    expect.objectContaining({ kind: 'select', initialValue: 'ask' }),
    expect.objectContaining({ kind: 'select', initialValue: 'ask' }),
    expect.objectContaining({ kind: 'confirm' }),
  ])
  expect(JSON.parse(file(clone))).toEqual({
    checks: ['make test'],
    setup: ['make deps'],
    attempts: 7,
    sessionTimeLimit: 120,
    targetBranches: ['develop', 'main'],
    sandbox: { hosts: ['x.com'], off: true },
  })
})

test('second call with an invalid file: show errors; on No the file stays unchanged', async () => {
  const clone = githubClone()
  writeFileSync(join(clone, 'groundhog.json'), '{"checks": [], "target": 1}')
  const { dialog, shown } = fakeDialog([false])

  const result = await start(clone, dialog)

  expect(shown).toEqual([
    { kind: 'info', text: expect.stringContaining('checks: at least one entry required') },
    expect.objectContaining({ kind: 'confirm', active: 'Yes', inactive: 'No' }),
  ])
  expect((shown[0] as { text: string }).text).toContain('unknown key: target')
  expect(file(clone)).toBe('{"checks": [], "target": 1}')
  expect(result.exitCode).toBe(1)
})

test('second call with an invalid file: on Yes create anew with fresh defaults', async () => {
  const clone = githubClone()
  writeFileSync(join(clone, 'groundhog.json'), 'broken')
  const { dialog, shown } = fakeDialog([
    true,
    'true',
    '',
    ['main'],
    '',
    '3',
    '60',
    'ask',
    'ask',
    false,
  ])

  const result = await start(clone, dialog)

  expect(shown[2]).toMatchObject({ kind: 'multiline', initialValue: '' })
  expect(JSON.parse(file(clone))).toMatchObject({ checks: ['true'] })
  expect(result.exitCode).toBe(0)
})

test.each([
  ['outside a Git repo', () => mkdtempSync(join(tmpdir(), 'groundhog-')), {}, /root of a Git repo/],
  [
    'in a subfolder',
    () => {
      const clone = githubClone()
      mkdirSync(join(clone, 'sub'))
      return join(clone, 'sub')
    },
    {},
    /root of a Git repo/,
  ],
  ['without a GitHub remote', () => throwawayRepo().clone, {}, /GitHub remote/],
  ['without gh login', githubClone, { ghLoggedIn: () => false }, /gh auth login/],
  ['without a terminal on stdin', githubClone, { isTerminal: false }, /terminal/],
])('init aborts %s with a reason and writes nothing', async (_, directory, env, reason) => {
  const d = directory()
  const { dialog, shown } = fakeDialog([])

  const result = await start(d, dialog, env)

  expect(result).toEqual({ exitCode: 1, message: expect.stringMatching(reason) })
  expect(shown).toEqual([])
  expect(existsSync(join(d, 'groundhog.json'))).toBe(false)
})
