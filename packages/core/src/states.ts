export const PACKAGE_STATES = [
  'READY',
  'PLANNING',
  'IMPLEMENTING',
  'VERIFYING_LOCAL',
  'SECURITY_REVIEW',
  'REVIEWING',
  'AWAITING_INTEGRATION',
  'INTEGRATING',
  'AWAITING_HUMAN_APPROVAL',
  'ESCALATED',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type PackageState = (typeof PACKAGE_STATES)[number];

export const LOOP_TYPES = ['SMALL_TASK', 'PRD_FEATURE', 'DEPENDABOT_BATCH', 'PR_REMEDIATION'] as const;
export type LoopType = (typeof LOOP_TYPES)[number];

/** Terminal states: no worker ever picks these up again. */
export const TERMINAL_STATES: readonly PackageState[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

/** States waiting for a human: no worker picks these up, a CLI/UI action moves them on. */
export const HUMAN_STATES: readonly PackageState[] = ['AWAITING_HUMAN_APPROVAL', 'ESCALATED'];

/** States a worker claims and runs one step for. */
export const WORKER_STATES = [
  'READY',
  'PLANNING',
  'IMPLEMENTING',
  'VERIFYING_LOCAL',
  'SECURITY_REVIEW',
  'REVIEWING',
  'AWAITING_INTEGRATION',
  'INTEGRATING',
] as const satisfies readonly PackageState[];
export type WorkerState = (typeof WORKER_STATES)[number];

/**
 * Every allowed edge of the execution state machine (doc 03 §1).
 * ESCALATED, FAILED and CANCELLED are reachable from every non-terminal state and are added below.
 */
const EDGES: Record<PackageState, readonly PackageState[]> = {
  READY: ['PLANNING', 'IMPLEMENTING'],
  PLANNING: ['IMPLEMENTING', 'READY'],
  IMPLEMENTING: ['VERIFYING_LOCAL'],
  VERIFYING_LOCAL: ['IMPLEMENTING', 'SECURITY_REVIEW'],
  SECURITY_REVIEW: ['IMPLEMENTING', 'REVIEWING'],
  REVIEWING: ['IMPLEMENTING', 'AWAITING_INTEGRATION'],
  AWAITING_INTEGRATION: ['INTEGRATING'],
  INTEGRATING: ['IMPLEMENTING', 'INTEGRATING', 'COMPLETED', 'AWAITING_HUMAN_APPROVAL'],
  AWAITING_HUMAN_APPROVAL: ['AWAITING_INTEGRATION'],
  // VERIFYING_LOCAL: a human pushed a fix to the branch (doc 09 §2). AWAITING_INTEGRATION: "just merge".
  ESCALATED: ['READY', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'AWAITING_INTEGRATION'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
};

const ALWAYS_REACHABLE: readonly PackageState[] = ['ESCALATED', 'FAILED', 'CANCELLED'];

export function canTransition(from: PackageState, to: PackageState): boolean {
  if (TERMINAL_STATES.includes(from)) return false;
  if (ALWAYS_REACHABLE.includes(to)) return from !== to;
  return EDGES[from].includes(to);
}

export class IllegalTransitionError extends Error {
  readonly from: PackageState;
  readonly to: PackageState;

  constructor(from: PackageState, to: PackageState) {
    super(`illegal transition ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function assertTransition(from: PackageState, to: PackageState): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}

export function isWorkerState(state: PackageState): state is WorkerState {
  return (WORKER_STATES as readonly PackageState[]).includes(state);
}

/** Targets of the human "reset to state" action (decision Slice 2): restart fresh or continue the branch. */
export const RESET_TARGETS = ['READY', 'IMPLEMENTING'] as const satisfies readonly PackageState[];
export type ResetTarget = (typeof RESET_TARGETS)[number];

/** A human merged the work outside the factory: an escalated or cancelled package counts as done. */
export const canMarkMerged = (from: PackageState, to: PackageState): boolean =>
  to === 'COMPLETED' && (from === 'ESCALATED' || from === 'CANCELLED');

/** A reset bypasses the normal edges on purpose: any non-terminal state may go back to a reset target. */
export function canReset(from: PackageState, to: PackageState): boolean {
  return !TERMINAL_STATES.includes(from) && (RESET_TARGETS as readonly PackageState[]).includes(to);
}
