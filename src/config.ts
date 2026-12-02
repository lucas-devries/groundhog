import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EFFORTS, type Effort } from './choice.ts'
import { hostRefusal } from './sandbox.ts'

/** Attempts per ticket, unless the project config says otherwise. */
export const DEFAULT_ATTEMPTS = 3
/** Minutes a session may take, unless the project config says otherwise. */
export const DEFAULT_SESSION_TIME_LIMIT = 60

/** The project config, `groundhog.json` in the repo root. */
export interface Config {
  checks: string[]
  /** Commands that run once in a newly created worktree. */
  setup: string[]
  attempts: number
  /** Minutes after which a session is ended. */
  sessionTimeLimit: number
  /** Passed through to `claude --model` unchanged: an alias or a full model name. */
  model?: string
  /** Passed through to `claude --effort`. */
  effort?: Effort
  targetBranches: string[]
  sandbox: { hosts: string[]; off: boolean }
}

export type ReadConfig =
  | { ok: true; config: Config }
  | { ok: false; missing: boolean; errors: string[] }

export const FILE = 'groundhog.json'

/** Reads and validates the project config; for an invalid file, all errors at once. */
export function readConfig(directory: string): ReadConfig {
  const path = join(directory, FILE)
  if (!existsSync(path)) {
    return {
      ok: false,
      missing: true,
      errors: [`${FILE} is missing. Create it with \`groundhog init\`.`],
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    return {
      ok: false,
      missing: false,
      errors: [`${FILE} is not valid JSON: ${(e as Error).message}`],
    }
  }
  if (!isObject(raw)) {
    return { ok: false, missing: false, errors: [`${FILE} must be a JSON object`] }
  }

  const errors: string[] = []
  const list = (name: string, value: unknown, required: boolean): string[] => {
    if (value === undefined) {
      if (required) errors.push(`${name} is missing`)
      return []
    }
    if (!Array.isArray(value) || !value.every((s) => typeof s === 'string')) {
      errors.push(`${name}: list of strings expected`)
      return []
    }
    if (required && value.length === 0) errors.push(`${name}: at least one entry required`)
    return value
  }

  const checks = list('checks', raw.checks, true)
  const setup = list('setup', raw.setup, false)
  const attempts = raw.attempts ?? DEFAULT_ATTEMPTS
  if (!wholeNumberUpTo(attempts, 10)) {
    errors.push('attempts: whole number from 1 to 10 expected')
  }
  const sessionTimeLimit = raw.sessionTimeLimit ?? DEFAULT_SESSION_TIME_LIMIT
  if (!wholeNumberUpTo(sessionTimeLimit, 240)) {
    errors.push('sessionTimeLimit: whole number of minutes from 1 to 240 expected')
  }
  const { model, effort } = raw
  if (model !== undefined && (typeof model !== 'string' || model.trim() === '')) {
    errors.push('model: non-empty string expected')
  }
  if (effort !== undefined && !EFFORTS.includes(effort as Effort)) {
    errors.push(`effort: one of ${EFFORTS.join(', ')} expected`)
  }
  const targetBranches = list('targetBranches', raw.targetBranches, true)
  let sandbox: Record<string, unknown> = {}
  if (raw.sandbox !== undefined) {
    if (isObject(raw.sandbox)) sandbox = raw.sandbox
    else errors.push('sandbox: object expected')
  }
  const hosts = list('sandbox.hosts', sandbox.hosts, false)
  for (const host of hosts) {
    const refusal = hostRefusal(host)
    if (refusal) errors.push(`sandbox.hosts: "${host}" is refused. ${refusal}`)
  }
  const off = sandbox.off ?? false
  if (typeof off !== 'boolean') errors.push('sandbox.off: true or false expected')

  for (const k of unknownKeys(raw, [
    'checks',
    'setup',
    'attempts',
    'sessionTimeLimit',
    'model',
    'effort',
    'targetBranches',
    'sandbox',
  ])) {
    errors.push(`unknown key: ${k}`)
  }
  for (const k of unknownKeys(sandbox, ['hosts', 'off'])) {
    errors.push(`unknown key: sandbox.${k}`)
  }

  if (errors.length > 0) return { ok: false, missing: false, errors }
  return {
    ok: true,
    config: {
      checks,
      setup,
      attempts: attempts as number,
      sessionTimeLimit: sessionTimeLimit as number,
      ...(model !== undefined && { model: model as string }),
      ...(effort !== undefined && { effort: effort as Effort }),
      targetBranches,
      sandbox: { hosts, off: off as boolean },
    },
  }
}

function wholeNumberUpTo(value: unknown, max: number): boolean {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unknownKeys(object: Record<string, unknown>, known: string[]): string[] {
  return Object.keys(object).filter((k) => !known.includes(k))
}
