import { type CoderOutput, CoderOutputSchema } from '@factory/core';
import { z } from 'zod';
import { runGroup } from '../proc.ts';
import { sandboxEnv } from './env.ts';
import { coderPrompt } from './prompt.ts';
import type { AgentRunner, CoderInput, RunOptions, RunResult } from './types.ts';

const OUTPUT_SCHEMA = JSON.stringify(z.toJSONSchema(CoderOutputSchema, { io: 'input' }));
const RETRY_PROMPT =
  'Your last answer was not the required JSON object. Reply with only {"summary": string, "changed_files": string[], "notes": string}.';

const CliResultSchema = z.object({
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  session_id: z.string().optional(),
  structured_output: z.unknown().optional(),
});

export type ParsedCli = { output?: CoderOutput; sessionId?: string; error?: string };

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
export function parseCliOutput(stdout: string): ParsedCli {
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
  const parsed = CoderOutputSchema.safeParse(structured_output ?? jsonFromText(result ?? ''));
  return parsed.success
    ? { ...base, output: parsed.data }
    : { ...base, error: 'coder output does not match the contract' };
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

  async runCoder(input: CoderInput, opts: RunOptions): Promise<RunResult> {
    const deadline = Date.now() + opts.timeoutMs;
    const first = await this.#invoke(['-p', coderPrompt(input)], opts, deadline);
    let parsed = parseCliOutput(first.stdout);
    let log = first.log;
    // One retry for an invalid answer, in the same session so the work is not redone.
    if (!parsed.output && parsed.sessionId && !first.failed) {
      const second = await this.#invoke(['-p', RETRY_PROMPT, '--resume', parsed.sessionId], opts, deadline);
      log += `\n--- retry ---\n${second.log}`;
      parsed = parseCliOutput(second.stdout);
    }
    if (parsed.output) return { ok: true, output: parsed.output, log };
    return { ok: false, error: first.failed ?? parsed.error ?? 'no output', log };
  }

  async #invoke(args: string[], opts: RunOptions, deadline: number) {
    const res = await runGroup(
      this.#bin,
      [
        ...args,
        '--output-format',
        'json',
        '--json-schema',
        OUTPUT_SCHEMA,
        '--permission-mode',
        'bypassPermissions',
        ...(this.#model ? ['--model', this.#model] : []),
      ],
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
