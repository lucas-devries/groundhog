/** The effort levels `claude --effort` accepts. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

/** The model aliases offered for choice; any other name is typed in. */
export const MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const

/** What applies to a run, chosen before it or fixed by the project config, and its branch names. */
export interface Choice {
  targetBranch: string
  finish: 'merge' | 'pr' | 'none'
  /** For every session. */
  model: string
  /** For every session. */
  effort: Effort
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
