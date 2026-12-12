import { realpath } from 'node:fs/promises';
import { type Commands, VERIFY_STEPS, type VerifyStep } from '@factory/core';
import { type ProcResult, runGroup } from '../proc.ts';
import { sandboxEnv } from '../runner/env.ts';
import { type Seatbelt, seatbeltProfile } from '../runner/seatbelt.ts';
import { writeArtifact } from './artifacts.ts';

export type VerifyResult =
  | { ok: true }
  | { ok: false; step: VerifyStep; summary: string; logPath: string; logTail: string };

/**
 * Runs one project command in the worktree with the sandbox env, in its own session, and on the Mac host
 * under Seatbelt (doc 11 §2).
 */
export async function runProjectCommand(
  cmd: string,
  opts: {
    cwd: string;
    timeoutMs: number;
    signal: AbortSignal;
    sandbox: Seatbelt | undefined;
    network: boolean;
  },
): Promise<ProcResult> {
  const run = {
    cwd: opts.cwd,
    env: sandboxEnv({ agentAuth: false }),
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  };
  if (!opts.sandbox) return runGroup(cmd, [], { ...run, shell: true });
  const profile = seatbeltProfile(opts.sandbox, await realpath(opts.cwd), opts.network);
  return runGroup('sandbox-exec', ['-p', profile, '/bin/sh', '-c', cmd], run);
}

/**
 * Runs the configured commands_json steps in order, stopping at the first failure. Commands run in
 * the worktree with the sandbox env (no DATABASE_URL, no credentials) and in their own process group.
 * On the Mac host they also run under Seatbelt (doc 11 §2); only the setup step gets the network.
 */
export async function runVerify(
  commands: Commands,
  opts: {
    cwd: string;
    signal: AbortSignal;
    dataDir: string;
    packageId: string;
    label: string;
    sandbox: Seatbelt | undefined;
  },
): Promise<VerifyResult> {
  for (const step of VERIFY_STEPS) {
    const cmd = commands[step];
    if (!cmd) continue;
    const res = await runProjectCommand(cmd, {
      cwd: opts.cwd,
      timeoutMs: commands.step_timeout_seconds * 1000,
      signal: opts.signal,
      sandbox: opts.sandbox,
      network: step === 'setup',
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
