import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { git, gitNetwork, gitWithHooks } from './git.ts'
import { leavesGrandchild } from './testing/process-group.ts'
import { throwawayRepo } from './testing/throwaway-repo.ts'

// A minute of 200 ms, so that the time limit of 10 minutes passes within a test.
vi.mock('./clock.ts', () => ({ MINUTE: 200 }))

afterEach(() => {
  vi.unstubAllEnvs()
})

/** Puts a `git` into the `PATH` whose first call runs `script`; the later ones reach the real one. */
function firstCallOfGit(script: string) {
  const directory = mkdtempSync(join(tmpdir(), 'git-'))
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(
    join(directory, 'git'),
    `#!/bin/sh\nif mkdir '${directory}/called' 2>/dev/null; then ${script}; fi\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  )
  vi.stubEnv('PATH', `${directory}${delimiter}${process.env.PATH}`)
}

test.each([
  ['git', git],
  ['gitWithHooks', gitWithHooks],
])('a local call of %s that hangs ends at the time limit and fails', (_, run) => {
  firstCallOfGit('exec sleep 60')

  expect(() => run(process.cwd(), 'status')).toThrow(
    /^git .*status ended after 10 minutes \(time limit\)$/,
  )
})

const grandchild = leavesGrandchild()
afterAll(grandchild.kill)

test.each([
  // The child process keeps the output open, so the whole process group has to die.
  { hang: 'hangs', script: 'sleep 60; exit' },
  // A process in a group of its own cannot be hit; its output is given up.
  {
    hang: 'hangs and has left a process behind that keeps the output open',
    script: `${grandchild.command}; sleep 60; exit`,
  },
])('a network call that $hang counts as failed at the time limit and is retried', async (c) => {
  const { clone } = throwawayRepo()
  firstCallOfGit(c.script)
  const pauses: number[] = []

  await gitNetwork(clone, ['fetch', '-q', 'origin'], {
    wait: async (ms) => pauses.push(ms),
  })

  expect(pauses).toHaveLength(1)
})
