import { setTimeout } from 'node:timers/promises'
import { MINUTE } from './clock.ts'

/** The pause before a retry doubles from the first to the longest one. */
const FIRST_PAUSE = 5_000
const LONGEST_PAUSE = 5 * MINUTE
/** All pauses of one call together; once they are used up, the call fails. */
const TOTAL_PAUSE = 30 * MINUTE

export interface Retries {
  /** Waits between retries. */
  wait?: (ms: number) => Promise<unknown>
  /** Gets a line for every retry of a call after its first one. */
  warn?: (text: string) => void
}

/**
 * Runs `call`; as long as it throws a `retryable` error, again after growing pauses, at last with
 * the last error. `name` names the call in the warnings.
 */
export async function retrying<T>(
  name: string,
  call: () => Promise<T>,
  {
    wait = setTimeout,
    warn,
    retryable = () => true,
  }: Retries & { retryable?: (error: unknown) => boolean },
): Promise<T> {
  let waited = 0
  let pause = FIRST_PAUSE
  for (let retry = 1; ; retry++, pause = Math.min(2 * pause, LONGEST_PAUSE)) {
    try {
      return await call()
    } catch (error) {
      const next = Math.min(pause, TOTAL_PAUSE - waited)
      if (next === 0 || !retryable(error)) throw error
      if (retry > 1) warn?.(`${name} failed again, retrying in ${next / 1000} s`)
      await wait(next)
      waited += next
    }
  }
}
