import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { MINUTE } from './clock.ts'
import { runInProcessGroup } from './process-group.ts'
import { type Retries, retrying } from './retry.ts'

/** Without hooks: see `git`. */
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

/** Every call ends after this at the latest and then counts as failed. */
const TIME_LIMIT = 10 * MINUTE
const timedOut = (args: string[]) =>
  `git ${args.join(' ')} ended after ${TIME_LIMIT / MINUTE} minutes (time limit)`

/**
 * Runs `git` in the directory and returns stdout without trailing whitespace. Throws on exit ≠ 0.
 * Runs in its own process group (without a terminal): the first Ctrl+C aborts nothing, so it must
 * not hit `git` either. Without hooks: the engine runs outside the sandbox, and a hook in the
 * working tree is the agent's to change, so it must never run here.
 */
export function git(directory: string, ...args: string[]): string {
  return gitWithHooks(directory, ...NO_HOOKS, ...args)
}

/** Like `git`, but with the repo's hooks: for a commit the human asked for, like the one of `init`. */
export function gitWithHooks(directory: string, ...args: string[]): string {
  // Node honours `detached` for the sync variant too; only the types don't know it there.
  const options = {
    cwd: directory,
    encoding: 'utf8',
    stdio: 'pipe',
    detached: true,
    timeout: TIME_LIMIT,
    killSignal: 'SIGKILL',
  } as const
  try {
    return execFileSync('git', args, options).trimEnd()
  } catch (error) {
    // Only the message changes: `init` still reads what git wrote.
    if ((error as NodeJS.ErrnoException).code === 'ETIMEDOUT') {
      ;(error as Error).message = timedOut(args)
    }
    throw error
  }
}

/**
 * Like `git`, for a call that talks to the remote: if it fails, again after growing pauses. Not
 * synchronous, so that a pause does not block the board and the signals.
 */
export function gitNetwork(
  directory: string,
  args: ['fetch' | 'push' | 'ls-remote', ...string[]],
  retries: Retries = {},
): Promise<string> {
  return retrying(`git ${args[0]}`, () => gitProcess(directory, args), retries)
}

/** One network call of `git`; returns stdout like `git`, throws on exit ≠ 0 with stderr. */
async function gitProcess(directory: string, args: string[]): Promise<string> {
  let stdout = ''
  let stderr = ''
  const signal = AbortSignal.timeout(TIME_LIMIT)
  const code = await runInProcessGroup(
    ['git', ...NO_HOOKS, ...args],
    { cwd: directory, signal },
    (out, err) => {
      out.setEncoding('utf8').on('data', (d) => {
        stdout += d
      })
      err.setEncoding('utf8').on('data', (d) => {
        stderr += d
      })
      // A process outside the group may keep the output open; the call ends nonetheless.
      signal.addEventListener('abort', () => {
        out.destroy()
        err.destroy()
      })
    },
  )
  if (signal.aborted) throw new Error(timedOut(args))
  // A repeated deletion whose first answer got lost finds nothing left to delete.
  // ponytail: recognised by git's English message; a translated one is retried and then fails.
  const alreadyDeleted = args.includes('--delete') && stderr.includes('remote ref does not exist')
  if (code !== 0 && !alreadyDeleted) {
    throw new Error(`git ${args.join(' ')} failed: ${stderr.trim() || `exit ${code}`}`)
  }
  return stdout.trimEnd()
}

/** Absolute path of the git directory a clone shares with all its worktrees. */
export function commonDir(directory: string): string {
  return resolve(directory, git(directory, 'rev-parse', '--git-common-dir'))
}

export function branchExists(directory: string, branch: string): boolean {
  return git(directory, 'branch', '--list', branch) !== ''
}
