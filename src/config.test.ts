import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { readConfig } from './config.ts'

function withFile(content: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'groundhog-'))
  writeFileSync(join(directory, 'groundhog.json'), content)
  return directory
}

const errorsOf = (content: unknown) => {
  const read = readConfig(withFile(JSON.stringify(content)))
  return read.ok ? [] : read.errors
}

test('a missing file points to groundhog init', () => {
  const read = readConfig(mkdtempSync(join(tmpdir(), 'groundhog-')))

  expect(read).toMatchObject({ ok: false, missing: true })
  expect(read.ok || read.errors.join()).toContain('groundhog init')
})

test('only the required fields give the defaults of the rest', () => {
  expect(readConfig(withFile('{"checks":["npm test"],"targetBranches":["main"]}'))).toEqual({
    ok: true,
    config: {
      checks: ['npm test'],
      setup: [],
      attempts: 3,
      sessionTimeLimit: 60,
      targetBranches: ['main'],
      sandbox: { hosts: [], off: false },
    },
  })
})

test('all fields set are taken over', () => {
  const file = {
    checks: ['npm ci', 'npm test'],
    setup: ['npm ci'],
    attempts: 10,
    sessionTimeLimit: 240,
    model: 'opus',
    effort: 'xhigh',
    targetBranches: ['develop', 'main'],
    sandbox: { hosts: ['*.example.com'], off: true },
  }

  expect(readConfig(withFile(JSON.stringify(file)))).toEqual({
    ok: true,
    config: file,
  })
})

test('no JSON', () => {
  const read = readConfig(withFile('{ checks: '))

  expect(read).toMatchObject({ ok: false, missing: false })
  expect(read.ok || read.errors).toEqual([
    expect.stringContaining('groundhog.json is not valid JSON'),
  ])
})

test('no object', () => {
  expect(errorsOf(['npm test'])).toEqual(['groundhog.json must be a JSON object'])
})

test('missing required fields', () => {
  expect(errorsOf({})).toEqual(['checks is missing', 'targetBranches is missing'])
})

test('empty lists', () => {
  expect(errorsOf({ checks: [], targetBranches: [] })).toEqual([
    'checks: at least one entry required',
    'targetBranches: at least one entry required',
  ])
})

test('wrong types', () => {
  expect(
    errorsOf({
      checks: 'npm test',
      attempts: '3',
      targetBranches: ['main', 1],
      sandbox: { hosts: 'a.com', off: 'no' },
    }),
  ).toEqual([
    'checks: list of strings expected',
    'attempts: whole number from 1 to 10 expected',
    'targetBranches: list of strings expected',
    'sandbox.hosts: list of strings expected',
    'sandbox.off: true or false expected',
  ])
  expect(errorsOf({ checks: ['x'], targetBranches: ['main'], sandbox: [] })).toEqual([
    'sandbox: object expected',
  ])
})

test('attempts outside 1 to 10 or not a whole number', () => {
  for (const attempts of [0, 11, 2.5]) {
    expect(errorsOf({ checks: ['x'], targetBranches: ['main'], attempts })).toEqual([
      'attempts: whole number from 1 to 10 expected',
    ])
  }
})

test('sessionTimeLimit outside 1 to 240 or not a whole number, reported with the other errors', () => {
  expect(errorsOf({ checks: ['x'], targetBranches: ['main'], sessionTimeLimit: 1 })).toEqual([])
  for (const sessionTimeLimit of [0, 241, 2.5, '60']) {
    expect(
      errorsOf({ checks: [], targetBranches: ['main'], attempts: 0, sessionTimeLimit }),
    ).toEqual([
      'checks: at least one entry required',
      'attempts: whole number from 1 to 10 expected',
      'sessionTimeLimit: whole number of minutes from 1 to 240 expected',
    ])
  }
})

test('model is a non-empty string, passed through; anything else is reported with the other errors', () => {
  for (const model of ['opus', 'claude-opus-5-5']) {
    expect(
      readConfig(withFile(JSON.stringify({ checks: ['x'], targetBranches: ['main'], model }))),
    ).toMatchObject({ ok: true, config: { model } })
  }
  for (const model of ['', ' ', 5, null]) {
    expect(errorsOf({ checks: [], targetBranches: ['main'], model })).toEqual([
      'checks: at least one entry required',
      'model: non-empty string expected',
    ])
  }
})

test('effort is one of the five levels; anything else is reported with the other errors', () => {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
    expect(errorsOf({ checks: ['x'], targetBranches: ['main'], effort })).toEqual([])
  }
  for (const effort of ['', 'High', 'ultra', 3]) {
    expect(errorsOf({ checks: [], targetBranches: ['main'], effort })).toEqual([
      'checks: at least one entry required',
      'effort: one of low, medium, high, xhigh, max expected',
    ])
  }
})

test('unknown keys, also in sandbox', () => {
  expect(
    errorsOf({ checks: ['x'], targetBranches: ['main'], attempt: 3, sandbox: { host: [] } }),
  ).toEqual(['unknown key: attempt', 'unknown key: sandbox.host'])
})

test('all errors at once', () => {
  expect(errorsOf({ checks: [], attempts: 0, sandbox: { off: 1 }, target: 'main' })).toEqual([
    'checks: at least one entry required',
    'attempts: whole number from 1 to 10 expected',
    'targetBranches is missing',
    'sandbox.off: true or false expected',
    'unknown key: target',
  ])
})

test('setup may be empty; anything but a list of strings is reported with the other errors', () => {
  const required = { checks: ['x'], targetBranches: ['main'] }
  expect(errorsOf({ ...required, setup: [] })).toEqual([])
  for (const setup of ['npm ci', ['npm ci', 1], null]) {
    expect(errorsOf({ ...required, setup, attempts: 0 })).toEqual([
      'setup: list of strings expected',
      'attempts: whole number from 1 to 10 expected',
    ])
  }
})

test('hosts the sandbox runtime would refuse are reported with the other errors, each one', () => {
  const hosts = ['npm.example.com', '*.internal.example', 'registry.example.com:443']
  const refused = ['https://example.com', '*', '*.com', 'example.com/path', '']

  expect(
    errorsOf({
      checks: [],
      targetBranches: ['main'],
      sandbox: { hosts: [...hosts, ...refused], off: 1 },
      extra: 1,
    }),
  ).toEqual([
    'checks: at least one entry required',
    ...refused.map((host) => expect.stringContaining(`sandbox.hosts: "${host}" is refused`)),
    'sandbox.off: true or false expected',
    'unknown key: extra',
  ])
})
