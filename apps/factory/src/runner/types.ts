import type { CoderOutput, ReloopContext } from '@factory/core';

export type CoderInput = {
  packageId: string;
  title: string;
  workItems: { title: string; body: string }[];
  /** Diff of the package branch against its target (empty on the first attempt). */
  diff: string;
  /** Context of the newest transition back to IMPLEMENTING, if this is a re-loop. */
  reloop: ReloopContext | null;
  attempt: number;
};

export type RunOptions = { cwd: string; signal: AbortSignal; timeoutMs: number };

/** log is the full agent transcript/output; the worker stores it as an artifact (decision 10). */
export type RunResult =
  | { ok: true; output: CoderOutput; log: string }
  | { ok: false; error: string; log: string };

/** Coding agent behind a swappable adapter. It edits files only; the worker commits (decision 6). */
export interface AgentRunner {
  readonly name: string;
  runCoder(input: CoderInput, opts: RunOptions): Promise<RunResult>;
}
