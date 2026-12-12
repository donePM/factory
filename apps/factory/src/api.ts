/** What the web UI may use: read models plus the human actions the CLI offers. */
export {
  type AgentStep,
  agentTranscript,
  causeLine,
  FLOW,
  IllegalTransitionError,
  isFailure,
  packageScope,
  parseCommands,
  parsePolicy,
  RESET_TARGETS,
  type RoundGroup,
  roundGroups,
  type Stage,
  scopesOverlap,
  stageOf,
  TERMINAL_STATES,
  type TranscriptEntry,
} from '@factory/core';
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
export {
  approvePackage,
  cancelPackage,
  markMerged,
  mergePackage,
  parseSlices,
  rescopePackage,
  resetPackage,
  resumeAfterFix,
  retryPackage,
  splitPackage,
} from './cli/actions.ts';
export { databaseUrl } from './config.ts';
export { type Pause, pauseOf, setPause } from './db/control.ts';
export {
  findPackage,
  HumanActionError,
  listPackages,
  listTransitions,
  type PackageRow,
  type TransitionRow,
} from './db/packages.ts';
export { createPool } from './db/pool.ts';
export {
  deleteProject,
  findProject,
  listProjects,
  type ProjectRow,
  type ProjectStatus,
  projectStatus,
  setProjectActive,
  updateProject,
} from './db/projects.ts';
export { listReviews, type ReviewRow } from './db/reviews.ts';
export { addSource, listSources, SOURCE_TYPES, type SourceRow, updateSource } from './db/sources.ts';
export {
  acceptSuggestion,
  dismissSuggestion,
  listSuggestions,
  type SuggestionRow,
} from './db/suggestions.ts';
export { type IncomingItem, listIncoming } from './db/work-items.ts';
export { type DiffStat, diffPatch, diffStat } from './git/worktree.ts';
export { promptCatalog } from './runner/prompt.ts';
export { liveActivity } from './worker/artifacts.ts';
