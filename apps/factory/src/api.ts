/** What the web UI may use: read models plus the human actions the CLI offers. */
export { IllegalTransitionError, RESET_TARGETS, TERMINAL_STATES } from '@factory/core';
export { approvePackage, cancelPackage, resetPackage, retryPackage } from './cli/actions.ts';
export { databaseUrl } from './config.ts';
export {
  findPackage,
  HumanActionError,
  listPackages,
  listTransitions,
  type PackageRow,
  type TransitionRow,
} from './db/packages.ts';
export { createPool } from './db/pool.ts';
export { listProjects, type ProjectRow } from './db/projects.ts';
export { listReviews, type ReviewRow } from './db/reviews.ts';
export { type DiffStat, diffStat } from './git/worktree.ts';
