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
 * Runs a command in its own process group and kills the whole group on timeout or abort, so that
 * grandchildren (an agent's shell tools, `composer` under `sh -c`) cannot outlive the step and keep
 * its pipes open. Never throws for a non-zero exit.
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
  const killGroup = (signal: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, signal);
    } catch {
      // group already gone
    }
  };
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
