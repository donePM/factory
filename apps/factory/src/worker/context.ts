import type pg from 'pg';
import type { Logger } from 'pino';
import type { WorkerConfig } from '../config.ts';
import type { PackageRow } from '../db/packages.ts';
import type { Project } from '../db/projects.ts';
import type { GithubDeps } from '../egress/github.ts';
import type { JiraDeps } from '../ingest/jira.ts';
import type { AgentRunner } from '../runner/types.ts';

export type WorkerDeps = {
  pool: pg.Pool;
  cfg: WorkerConfig;
  runner: AgentRunner;
  log: Logger;
  /** Set when the GitHub App or GITHUB_TOKEN is: PRs are opened and merged events sent; else the local flow stays. */
  github?: GithubDeps;
  /** Set when JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN are: jira sources are polled. */
  jira?: JiraDeps;
};

export type StepContext = WorkerDeps & {
  project: Project;
  /** Aborts on lease loss or worker shutdown. */
  signal: AbortSignal;
};

/**
 * One step per worker state. Returns the package after its transition while we still hold it,
 * or null when it left our hands (deferred, human state, terminal).
 */
export type Step = (ctx: StepContext, pkg: PackageRow) => Promise<PackageRow | null>;

/** The step stopped because the lease was lost or the worker shuts down; nothing is recorded. */
export class StepAborted extends Error {
  constructor() {
    super('step aborted');
    this.name = 'StepAborted';
  }
}

export function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new StepAborted();
}
