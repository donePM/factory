import {
  CoderOutputSchema,
  PlannerOutputSchema,
  type ReviewerKind,
  ReviewerOutputSchema,
  SecurityOutputSchema,
} from '@factory/core';
import { z } from 'zod';
import { runGroup } from '../proc.ts';
import { sandboxEnv } from './env.ts';
import { codeArchPrompt, coderPrompt, plannerPrompt, securityPrompt, uxA11yPrompt } from './prompt.ts';
import type {
  AgentRunner,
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

const retryPrompt = (shape: string) =>
  `Your last answer was not the required JSON object. Reply with only ${shape}.`;
const CODER = {
  schema: CoderOutputSchema,
  retry: retryPrompt('{"summary": string, "changed_files": string[], "notes": string}'),
  // The coder edits files; the container is the sandbox (decision 6).
  tools: ['--permission-mode', 'bypassPermissions'],
};
// Read-only: only the file reading tools exist, anything else is denied without a prompt.
const READ_ONLY = [
  '--tools',
  'Read,Grep,Glob',
  '--allowedTools',
  'Read,Grep,Glob',
  '--permission-mode',
  'dontAsk',
];
const PLANNER = {
  schema: PlannerOutputSchema,
  retry: retryPrompt(
    '{"plan_markdown": string, "estimated_files": string[], "ux_relevant": boolean, "split_recommendations": [...]}',
  ),
  tools: READ_ONLY,
};
const SECURITY = {
  schema: SecurityOutputSchema,
  retry: retryPrompt('{"decision": "PASS"|"FAIL", "findings": [...]}'),
  tools: READ_ONLY,
};
const REVIEWER = {
  schema: ReviewerOutputSchema,
  retry: retryPrompt('{"decision": "PASSED"|"CHANGES_REQUESTED", "findings": [...]}'),
  tools: READ_ONLY,
};

const CliResultSchema = z.object({
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  session_id: z.string().optional(),
  structured_output: z.unknown().optional(),
});

export type ParsedCli<T> = { output?: T; sessionId?: string; error?: string };

/** Last JSON object in free text, with or without a ```json fence. */
function jsonFromText(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** Parses `claude -p --output-format json`: structured_output first, the final text as fallback. */
export function parseCliOutput<T>(stdout: string, schema: z.ZodType<T>): ParsedCli<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { error: 'claude did not print JSON' };
  }
  const cli = CliResultSchema.safeParse(raw);
  if (!cli.success) return { error: 'unexpected claude output shape' };
  const { is_error, result, session_id, structured_output } = cli.data;
  const base = session_id ? { sessionId: session_id } : {};
  if (is_error) return { ...base, error: result ?? 'claude reported an error' };
  const parsed = schema.safeParse(structured_output ?? jsonFromText(result ?? ''));
  return parsed.success
    ? { ...base, output: parsed.data }
    : { ...base, error: 'agent output does not match the contract' };
}

/**
 * Runs Claude Code headless in the worktree. The process sees only the env allowlist; it must run as
 * a non-root user, since the CLI refuses to skip permissions as root.
 */
export class ClaudeCodeRunner implements AgentRunner {
  readonly name = 'claude-code';
  readonly #bin: string;
  readonly #model: string | undefined;

  constructor(opts: { bin?: string; model?: string } = {}) {
    this.#bin = opts.bin ?? 'claude';
    this.#model = opts.model;
  }

  runCoder(input: CoderInput, opts: RunOptions): Promise<RunResult> {
    return this.#run(coderPrompt(input), CODER, opts);
  }

  runPlanner(input: PlannerInput, opts: RunOptions): Promise<PlannerRunResult> {
    return this.#run(plannerPrompt(input), PLANNER, opts);
  }

  runSecurity(input: SecurityInput, opts: RunOptions): Promise<SecurityRunResult> {
    return this.#run(securityPrompt(input), SECURITY, opts);
  }

  runReviewer(kind: ReviewerKind, input: ReviewerInput, opts: RunOptions): Promise<ReviewerRunResult> {
    return this.#run(kind === 'UX_A11Y' ? uxA11yPrompt(input) : codeArchPrompt(input), REVIEWER, opts);
  }

  async #run<T>(
    prompt: string,
    kind: { schema: z.ZodType<T>; retry: string; tools: string[] },
    opts: RunOptions,
  ): Promise<{ ok: true; output: T; log: string } | { ok: false; error: string; log: string }> {
    const deadline = Date.now() + opts.timeoutMs;
    const extra = [
      '--json-schema',
      // The CLI validates against draft-07 and rejects the 2020-12 meta-schema.
      JSON.stringify(z.toJSONSchema(kind.schema, { io: 'input', target: 'draft-7' })),
      ...kind.tools,
    ];
    const first = await this.#invoke(['-p', prompt, ...extra], opts, deadline);
    let parsed = parseCliOutput(first.stdout, kind.schema);
    let log = first.log;
    // One retry for an invalid answer, in the same session so the work is not redone.
    if (!parsed.output && parsed.sessionId && !first.failed) {
      const second = await this.#invoke(
        ['-p', kind.retry, '--resume', parsed.sessionId, ...extra],
        opts,
        deadline,
      );
      log += `\n--- retry ---\n${second.log}`;
      parsed = parseCliOutput(second.stdout, kind.schema);
    }
    if (parsed.output !== undefined) return { ok: true, output: parsed.output, log };
    return { ok: false, error: first.failed ?? parsed.error ?? 'no output', log };
  }

  async #invoke(args: string[], opts: RunOptions, deadline: number) {
    const res = await runGroup(
      this.#bin,
      [...args, '--output-format', 'json', ...(this.#model ? ['--model', this.#model] : [])],
      {
        cwd: opts.cwd,
        env: sandboxEnv({ agentAuth: true }),
        timeoutMs: Math.max(1, deadline - Date.now()),
        signal: opts.signal,
      },
    );
    const { stdout } = res;
    const failed = res.cancelled
      ? 'cancelled'
      : res.timedOut
        ? 'timed out'
        : res.exitCode !== 0 && !stdout.startsWith('{')
          ? `claude exited ${res.exitCode}`
          : undefined;
    return { stdout, failed, log: `${stdout}\n${res.stderr}` };
  }
}
