/** What the web UI may use: read models plus the human actions the CLI offers. */
export { IllegalTransitionError, RESET_TARGETS, TERMINAL_STATES } from '@factory/core';
export {
  authorizeUrl,
  isAllowed,
  loadUiAuth,
  loginFromCode,
  newOAuthState,
  readSession,
  SESSION_COOKIE,
  SESSION_SECONDS,
  STATE_COOKIE,
  sameSecret,
  signSession,
  type UiAuth,
} from './auth/ui-session.ts';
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
