import { spawnSync } from 'node:child_process';
import { execa } from 'execa';

export type ProcResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
};

const KILL_GRACE_MS = 5_000;

/**
 * Runs a command in its own session and kills everything in it on timeout, abort and exit, so that
 * grandchildren (an agent's shell tools, `composer` under `sh -c`, SwiftPM helpers in their own process
 * group) cannot outlive the step and keep its pipes open. Never throws for a non-zero exit.
 */
export async function runGroup(
  file: string,
  args: readonly string[],
  opts: {
    cwd: string;
    env: Record<string, string>;
    timeoutMs: number;
    signal?: AbortSignal;
    shell?: boolean;
    onStdout?: ((chunk: string) => void) | undefined;
  },
): Promise<ProcResult> {
  const child = execa(file, args, {
    cwd: opts.cwd,
    env: opts.env,
    extendEnv: false,
    stdin: 'ignore',
    reject: false,
    detached: true,
    shell: opts.shell ?? false,
    all: false,
  });
  if (opts.onStdout) child.stdout?.on('data', (b: Buffer) => opts.onStdout?.(String(b)));
  let timedOut = false;
  let cancelled = false;
  // detached makes the child a session leader: its sid is its pid, and only a setsid() escapes it.
  const killGroup = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      // group already gone
    }
    spawnSync('pkill', [`-${signal.slice(3)}`, '-s', String(child.pid)], { stdio: 'ignore' });
  };
  // Background jobs left behind would hold the pipes open, and `await child` would wait for them.
  child.nodeChildProcess.once('exit', () => killGroup('SIGKILL'));
  const stop = () => {
    killGroup('SIGTERM');
    setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS).unref();
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, opts.timeoutMs);
  const onAbort = () => {
    cancelled = true;
    stop();
  };
  if (opts.signal?.aborted) onAbort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await child;
    return {
      stdout: String(res.stdout),
      stderr: String(res.stderr),
      exitCode: res.exitCode ?? null,
      timedOut,
      cancelled,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}
