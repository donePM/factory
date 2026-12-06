import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PlannerOutput, ReviewerKind, ReviewerOutput, SecurityOutput } from '@factory/core';
import type {
  AgentRunner,
  AgentUsage,
  CoderInput,
  PlannerInput,
  PlannerRunResult,
  ReviewerInput,
  ReviewerRunResult,
  RunOptions,
  RunResult,
  SecurityInput,
  SecurityRunResult,
} from './types.ts';

/** What the fake agent does in one run: write (string) or delete (null) files, or fail. */
export type FakeStep = {
  files?: Record<string, string | null>;
  summary?: string;
  fail?: string;
  delayMs?: number;
};
export type FakeScript = (input: CoderInput) => FakeStep | Promise<FakeStep>;
/** What the fake security reviewer answers: a verdict, or a failed run. */
export type FakeSecurityScript = (input: SecurityInput) => SecurityOutput | { fail: string };
/** What a fake domain reviewer answers: a verdict, or a failed run. */
export type FakeReviewerScript = (
  kind: ReviewerKind,
  input: ReviewerInput,
) => ReviewerOutput | { fail: string };

/** What the fake planner answers: a plan, or a failed run. */
export type FakePlannerScript = (input: PlannerInput) => PlannerOutput | { fail: string };

const FILE_BLOCK = /```file:([^\n`]+)\n([\s\S]*?)```/g;

/** Default plan: the work items as the plan, their file blocks as the estimated files, no split. */
export const planFromWorkItems: FakePlannerScript = (input) => ({
  plan_markdown: input.workItems.map((w) => `### ${w.title}\n\n${w.body}`).join('\n\n') || input.title,
  estimated_files: input.workItems.flatMap((w) =>
    [...w.body.matchAll(FILE_BLOCK)].map((m) => (m[1] ?? '').trim()),
  ),
  ux_relevant: false,
  split_recommendations: [],
});

/** Default script: work item bodies carry the change as ```file:<path> blocks (CLI smoke tests without an LLM). */
export const filesFromWorkItems: FakeScript = (input) => {
  const files: Record<string, string> = {};
  for (const w of input.workItems)
    for (const m of w.body.matchAll(FILE_BLOCK)) files[(m[1] ?? '').trim()] = m[2] ?? '';
  return { files };
};

/** Deterministic runner for tests and local runs: no network, no tokens. */
export class FakeRunner implements AgentRunner {
  readonly name = 'fake';
  readonly calls: CoderInput[] = [];
  readonly securityCalls: SecurityInput[] = [];
  readonly reviewerCalls: { kind: ReviewerKind; input: ReviewerInput }[] = [];
  readonly plannerCalls: PlannerInput[] = [];
  /** Returned by every run when set: token budget tests. */
  usage: AgentUsage | undefined;
  readonly #script: FakeScript;
  readonly #security: FakeSecurityScript;
  readonly #reviewer: FakeReviewerScript;
  readonly #planner: FakePlannerScript;

  constructor(
    script: FakeScript = filesFromWorkItems,
    security: FakeSecurityScript = () => ({ decision: 'PASS', findings: [] }),
    reviewer: FakeReviewerScript = () => ({ decision: 'PASSED', findings: [] }),
    planner: FakePlannerScript = planFromWorkItems,
  ) {
    this.#script = script;
    this.#security = security;
    this.#reviewer = reviewer;
    this.#planner = planner;
  }

  #usage(): { usage?: AgentUsage } {
    return this.usage ? { usage: this.usage } : {};
  }

  async runPlanner(input: PlannerInput): Promise<PlannerRunResult> {
    this.plannerCalls.push(input);
    const res = this.#planner(input);
    if ('fail' in res)
      return { ok: false, error: res.fail, log: `fake planner: ${res.fail}`, ...this.#usage() };
    return { ok: true, output: res, log: `fake planner: ${JSON.stringify(res)}`, ...this.#usage() };
  }

  async runReviewer(kind: ReviewerKind, input: ReviewerInput): Promise<ReviewerRunResult> {
    this.reviewerCalls.push({ kind, input });
    const res = this.#reviewer(kind, input);
    if ('fail' in res)
      return { ok: false, error: res.fail, log: `fake ${kind}: ${res.fail}`, ...this.#usage() };
    return { ok: true, output: res, log: `fake ${kind}: ${JSON.stringify(res)}`, ...this.#usage() };
  }

  async runSecurity(input: SecurityInput): Promise<SecurityRunResult> {
    this.securityCalls.push(input);
    const res = this.#security(input);
    if ('fail' in res)
      return { ok: false, error: res.fail, log: `fake security: ${res.fail}`, ...this.#usage() };
    return { ok: true, output: res, log: `fake security: ${JSON.stringify(res)}`, ...this.#usage() };
  }

  async runCoder(input: CoderInput, opts: RunOptions): Promise<RunResult> {
    this.calls.push(input);
    const step = await this.#script(input);
    if (step.delayMs) await sleep(step.delayMs, undefined, { signal: opts.signal });
    if (step.fail) return { ok: false, error: step.fail, log: `fake: ${step.fail}`, ...this.#usage() };
    const changed: string[] = [];
    for (const [path, content] of Object.entries(step.files ?? {})) {
      const abs = resolve(opts.cwd, path);
      if (relative(opts.cwd, abs).startsWith('..'))
        throw new Error(`fake script path escapes worktree: ${path}`);
      if (content === null) await rm(abs, { force: true });
      else {
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content);
      }
      changed.push(path);
    }
    const summary = step.summary ?? `fake attempt ${input.attempt}`;
    return {
      ok: true,
      output: { summary, changed_files: changed, notes: '' },
      log: `fake: ${summary}\n${changed.join('\n')}`,
      ...this.#usage(),
    };
  }
}
