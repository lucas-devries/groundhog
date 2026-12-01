import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { git, gitNetwork } from './git.ts'
import { ownProcessGroup, reportsProcessGroup } from './testing/process-group.ts'
import { commitFile, throwawayRepo } from './testing/throwaway-repo.ts'

/**
 * A clone whose remote is unreachable until the `failures`-th pause; with the pauses and warnings
 * of the calls.
 */
function unreachableRemote(failures = Number.POSITIVE_INFINITY) {
  const { remote, clone } = throwawayRepo()
  renameSync(remote, `${remote}.away`)
  const pauses: number[] = []
  const warnings: string[] = []
  const retries = {
    wait: async (ms: number) => {
      if (pauses.push(ms) === failures) renameSync(`${remote}.away`, remote)
    },
    warn: (text: string) => warnings.push(text),
  }
  return { clone, retries, pauses, warnings }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

test('git runs in its own process group, so the first Ctrl+C does not end it', () => {
  vi.stubEnv('PATH', `${reportsProcessGroup('git')}${delimiter}${process.env.PATH}`)

  expect(git(process.cwd()).trim()).not.toBe(ownProcessGroup())
})

test('git runs no hooks, not even those the repo points core.hooksPath at', () => {
  const { clone } = throwawayRepo()
  mkdirSync(join(clone, 'hooks'))
  writeFileSync(join(clone, 'hooks/pre-commit'), '#!/bin/sh\ntouch hook-ran\nexit 1\n', {
    mode: 0o755,
  })
  git(clone, 'config', 'core.hooksPath', 'hooks')

  commitFile(clone, 'a.txt', 'a', 'Add a')

  expect(git(clone, 'log', '-1', '--format=%s')).toBe('Add a')
  expect(existsSync(join(clone, 'hook-ran'))).toBe(false)
})

test.each([
  ['fetch', ['fetch', '-q', 'origin']],
  ['push', ['push', '-q', 'origin', 'main:spec/1']],
  ['ls-remote', ['ls-remote', '--heads', 'origin']],
] as const)(
  '%s is retried until the remote is reachable, with a warning from the second retry on',
  async (name, args) => {
    const { clone, retries, pauses, warnings } = unreachableRemote(3)

    await gitNetwork(clone, [...args], retries)

    expect(pauses).toEqual([5_000, 10_000, 20_000])
    expect(warnings).toEqual([
      `git ${name} failed again, retrying in 10 s`,
      `git ${name} failed again, retrying in 20 s`,
    ])
  },
)

test('a network call returns what git printed', async () => {
  const { clone } = throwawayRepo()

  const heads = await gitNetwork(clone, ['ls-remote', '--heads', 'origin'])

  expect(heads).toBe(`${git(clone, 'rev-parse', 'main')}\trefs/heads/main`)
})

test('once the 30 minutes of pauses are used up, the call fails with the last error', async () => {
  const { clone, retries, pauses } = unreachableRemote()
  const wait = async (ms: number) => {
    await retries.wait(ms)
    // After the last pause, git fails for another reason.
    if (pauses.length === 11) git(clone, 'remote', 'set-url', 'origin', '/last')
  }

  await expect(gitNetwork(clone, ['fetch', 'origin'], { wait })).rejects.toThrow(
    /^git fetch origin failed: fatal: '\/last'/,
  )
  expect(pauses.map((ms) => ms / 1000)).toEqual([5, 10, 20, 40, 80, 160, 300, 300, 300, 300, 285])
})

test('a local call fails at once', () => {
  const { clone } = throwawayRepo()

  expect(() => git(clone, 'checkout', '-q', 'nowhere')).toThrow(/nowhere/)
})

test('a deletion that already arrived at the remote counts as done when it is repeated', async () => {
  const { clone } = throwawayRepo()

  await expect(
    gitNetwork(clone, ['push', '-q', 'origin', '--delete', 'ticket/2'], {
      wait: async () => {
        throw new Error('retried')
      },
    }),
  ).resolves.toBe('')
})

test('a network call runs in its own process group too', async () => {
  vi.stubEnv('PATH', `${reportsProcessGroup('git')}${delimiter}${process.env.PATH}`)

  expect((await gitNetwork(process.cwd(), ['fetch'])).trim()).not.toBe(ownProcessGroup())
})

test('a network call runs no hooks either', async () => {
  const { clone } = throwawayRepo()
  writeFileSync(join(clone, '.git/hooks/pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })

  await gitNetwork(clone, ['push', '-q', 'origin', 'main:spec/1'])

  expect(git(clone, 'ls-remote', '--heads', 'origin', 'spec/1')).not.toBe('')
})
