import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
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
import { claudeSandboxSettings, type Seatbelt } from './seatbelt.ts';
import type {
  AgentResult,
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
  total_cost_usd: z.number().optional(),
  usage: z
    .object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      cache_creation_input_tokens: z.number(),
    })
    .partial()
    .optional(),
});

export type ParsedCli<T> = { output?: T; sessionId?: string; error?: string; usage?: AgentUsage };

function addUsage(a: AgentUsage | undefined, b: AgentUsage | undefined): AgentUsage | undefined {
  if (!a || !b) return a ?? b;
  return { tokens: a.tokens + b.tokens, costUsd: a.costUsd + b.costUsd };
}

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

/** The result event of `--output-format stream-json` (one event per line), or the single JSON object. */
function cliResult(stdout: string): unknown {
  for (const line of stdout.trim().split('\n').reverse()) {
    try {
      const ev = JSON.parse(line);
      if (ev?.type === 'result') return ev;
    } catch {
      // not an event line
    }
  }
  return JSON.parse(stdout);
}

/** Parses the CLI output: structured_output first, the final text as fallback. */
export function parseCliOutput<T>(stdout: string, schema: z.ZodType<T>): ParsedCli<T> {
  let raw: unknown;
  try {
    raw = cliResult(stdout);
  } catch {
    return { error: 'claude did not print JSON' };
  }
  const cli = CliResultSchema.safeParse(raw);
  if (!cli.success) return { error: 'unexpected claude output shape' };
  const { is_error, result, session_id, structured_output, usage, total_cost_usd } = cli.data;
  // Cache reads are cheap and grow with every turn; the cost still contains them.
  const tokens = usage
    ? (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
    : undefined;
  const base = {
    ...(session_id ? { sessionId: session_id } : {}),
    ...(tokens !== undefined || total_cost_usd !== undefined
      ? { usage: { tokens: tokens ?? 0, costUsd: total_cost_usd ?? 0 } }
      : {}),
  };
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
  readonly #sandbox: Seatbelt | undefined;

  constructor(opts: { bin?: string; model?: string | undefined; sandbox?: Seatbelt | undefined } = {}) {
    this.#bin = opts.bin ?? 'claude';
    this.#model = opts.model;
    // On the Mac host there is no container: Claude Code's own sandbox takes its place (doc 11 §2).
    this.#sandbox = opts.sandbox;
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
  ): Promise<AgentResult<T>> {
    const deadline = Date.now() + opts.timeoutMs;
    if (opts.liveLog) {
      mkdirSync(dirname(opts.liveLog), { recursive: true });
      writeFileSync(opts.liveLog, '');
    }
    const extra = [
      '--json-schema',
      // The CLI validates against draft-07 and rejects the 2020-12 meta-schema.
      JSON.stringify(z.toJSONSchema(kind.schema, { io: 'input', target: 'draft-7' })),
      ...kind.tools,
    ];
    const first = await this.#invoke(['-p', prompt, ...extra], opts, deadline);
    let parsed = parseCliOutput(first.stdout, kind.schema);
    let log = first.log;
    let usage = parsed.usage;
    // One retry for an invalid answer, in the same session so the work is not redone.
    if (!parsed.output && parsed.sessionId && !first.failed) {
      const second = await this.#invoke(
        ['-p', kind.retry, '--resume', parsed.sessionId, ...extra],
        opts,
        deadline,
      );
      log += `\n--- retry ---\n${second.log}`;
      parsed = parseCliOutput(second.stdout, kind.schema);
      usage = addUsage(usage, parsed.usage);
    }
    const extraFields = usage ? { log, usage } : { log };
    if (parsed.output !== undefined) return { ok: true, output: parsed.output, ...extraFields };
    return { ok: false, error: first.failed ?? parsed.error ?? 'no output', ...extraFields };
  }

  async #invoke(args: string[], opts: RunOptions, deadline: number) {
    const settings = this.#sandbox
      ? ['--settings', claudeSandboxSettings(this.#sandbox, await realpath(opts.cwd))]
      : [];
    const res = await runGroup(
      this.#bin,
      [
        ...args,
        ...settings,
        // stream-json needs --verbose with -p; the last line is the result event.
        '--output-format',
        'stream-json',
        '--verbose',
        ...(this.#model ? ['--model', this.#model] : []),
      ],
      {
        cwd: opts.cwd,
        env: sandboxEnv({ agentAuth: true }),
        timeoutMs: Math.max(1, deadline - Date.now()),
        signal: opts.signal,
        onStdout: opts.liveLog ? (chunk) => appendFileSync(opts.liveLog as string, chunk) : undefined,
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
