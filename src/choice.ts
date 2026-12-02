/** The effort levels `claude --effort` accepts. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

/** What applies to a run, chosen before it or fixed by the project config, and its branch names. */
export interface Choice {
  targetBranch: string
  finish: 'merge' | 'pr' | 'none'
  /** For every session; without it `claude` picks its own. */
  model?: string
  /** For every session; without it `claude` picks its own. */
  effort?: Effort
}

/** The name of each finish, as menu and display show it. */
export const FINISH: Record<Choice['finish'], string> = {
  merge: 'Merge',
  pr: 'PR',
  none: 'None',
}

/** The integration branch of a spec. */
export function integrationBranch(spec: number): string {
  return `spec/${spec}`
}

/** The branch the work on a ticket happens on. */
export function ticketBranchOf(ticket: number): string {
  return `ticket/${ticket}`
}
