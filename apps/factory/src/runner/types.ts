import type {
  CoderOutput,
  PlannerOutput,
  ReloopContext,
  ReviewerKind,
  ReviewerOutput,
  SecurityOutput,
} from '@factory/core';

/** Tokens without cache reads; costUsd as reported by the agent CLI. */
export type AgentUsage = { tokens: number; costUsd: number };

/** log is the full agent transcript/output; the worker stores it as an artifact (decision 10). */
export type AgentResult<T> = ({ ok: true; output: T } | { ok: false; error: string }) & {
  log: string;
  usage?: AgentUsage;
};

export type CoderInput = {
  packageId: string;
  title: string;
  workItems: { title: string; body: string }[];
  /** Diff of the package branch against its target (empty on the first attempt). */
  diff: string;
  /** Context of the newest transition back to IMPLEMENTING, if this is a re-loop. */
  reloop: ReloopContext | null;
  attempt: number;
  /** Execution plan of PLANNING (PRD_FEATURE), null for the other loop types. */
  plan: string | null;
  /** PR_REMEDIATION: the branch is someone's open PR, fix its failing checks. */
  remediation?: boolean;
};

export type PlannerInput = {
  packageId: string;
  title: string;
  workItems: { title: string; body: string }[];
  /** pr_size_guardrails.max_files: a bigger plan should name sub-slices. */
  maxFiles: number;
  /** pr_size_guardrails.max_lines_changed: a plan with more estimated lines should name sub-slices. */
  maxLines: number;
  /** A sub-slice sent back to PLANNING: the part of the PRD it covers. */
  brief?: string | undefined;
};

export type PlannerRunResult = AgentResult<PlannerOutput>;

export type RunOptions = {
  cwd: string;
  signal: AbortSignal;
  timeoutMs: number;
  /** File the agent's events are appended to while it runs, for the live view of the UI. */
  liveLog?: string | undefined;
};

export type RunResult = AgentResult<CoderOutput>;

export type SecurityInput = {
  packageId: string;
  title: string;
  /** Diff of the package branch against its target. */
  diff: string;
  /** Changed dependency manifests and lock files: supply-chain check. */
  dependencyFiles: string[];
  /** Findings this gate sent back in earlier rounds of the package. */
  earlier?: unknown[];
};

export type SecurityRunResult = AgentResult<SecurityOutput>;

export type ReviewerInput = {
  packageId: string;
  title: string;
  diff: string;
  /** Output and exit code of commands_json.a11y_runtime (UX_A11Y only). */
  a11yReport?: string;
  /** Findings the reviewers sent back in earlier rounds of the package. */
  earlier?: unknown[];
};

export type ReviewerRunResult = AgentResult<ReviewerOutput>;

/** Coding agent behind a swappable adapter. It edits files only; the worker commits (decision 6). */
export interface AgentRunner {
  readonly name: string;
  runCoder(input: CoderInput, opts: RunOptions): Promise<RunResult>;
  /** Read-only planner of PLANNING (doc 03 §3): must not change the worktree. */
  runPlanner(input: PlannerInput, opts: RunOptions): Promise<PlannerRunResult>;
  /** Read-only security gate (doc 03 §3): must not change the worktree. */
  runSecurity(input: SecurityInput, opts: RunOptions): Promise<SecurityRunResult>;
  /** Read-only domain reviewer of REVIEWING (doc 03 §3): must not change the worktree. */
  runReviewer(kind: ReviewerKind, input: ReviewerInput, opts: RunOptions): Promise<ReviewerRunResult>;
}
