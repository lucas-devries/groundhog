import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The process group of this process; a Ctrl+C in the terminal hits every process in it. */
export function ownProcessGroup(): string {
  return execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim()
}

/** A folder with a tool `name` that only prints its process group; belongs at the front of `PATH`. */
export function reportsProcessGroup(name: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'pgid-'))
  writeFileSync(join(directory, name), '#!/bin/sh\nps -o pgid= -p $$\n')
  chmodSync(join(directory, name), 0o755)
  return directory
}

export type Grandchild = ReturnType<typeof leavesGrandchild>

/**
 * A shell command that starts a grandchild outside its process group, which keeps stdout and
 * stderr open, and then ends. `pid` is the grandchild's, once it runs; `kill` ends it.
 */
export function leavesGrandchild() {
  const directory = mkdtempSync(join(tmpdir(), 'grandchild-'))
  const pidFile = join(directory, 'pid')
  const script = join(directory, 'leave.cjs')
  writeFileSync(
    script,
    `const { spawn } = require('node:child_process')
const child = spawn('sleep', ['60'], { detached: true, stdio: 'inherit' })
child.unref()
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))
`,
  )
  const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0)
  return {
    command: `'${process.execPath}' '${script}'`,
    pid,
    kill: () => {
      if (pid()) process.kill(pid(), 'SIGKILL')
    },
  }
}
