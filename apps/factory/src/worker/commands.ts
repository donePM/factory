import { type Commands, VERIFY_STEPS, type VerifyStep } from '@factory/core';
import { runGroup } from '../proc.ts';
import { sandboxEnv } from '../runner/env.ts';
import { writeArtifact } from './artifacts.ts';

export type VerifyResult =
  | { ok: true }
  | { ok: false; step: VerifyStep; summary: string; logPath: string; logTail: string };

/**
 * Runs the configured commands_json steps in order, stopping at the first failure. Commands run in
 * the worktree with the sandbox env (no DATABASE_URL, no credentials) and in their own process group.
 */
export async function runVerify(
  commands: Commands,
  opts: { cwd: string; signal: AbortSignal; dataDir: string; packageId: string; label: string },
): Promise<VerifyResult> {
  for (const step of VERIFY_STEPS) {
    const cmd = commands[step];
    if (!cmd) continue;
    const res = await runGroup(cmd, [], {
      cwd: opts.cwd,
      env: sandboxEnv({ agentAuth: false }),
      timeoutMs: commands.step_timeout_seconds * 1000,
      signal: opts.signal,
      shell: true,
    });
    if (res.exitCode === 0 && !res.timedOut && !res.cancelled) continue;
    const why = res.timedOut
      ? `timed out after ${commands.step_timeout_seconds}s`
      : res.cancelled
        ? 'cancelled'
        : `exit ${res.exitCode}`;
    const log = `$ ${cmd}\n${res.stdout}\n${res.stderr}\n[${why}]\n`;
    const art = await writeArtifact(opts.dataDir, opts.packageId, `${opts.label}-${step}`, log);
    return { ok: false, step, summary: `${step} failed (${why})`, logPath: art.path, logTail: art.tail };
  }
  return { ok: true };
}
