import { execa } from 'execa';

export class GitError extends Error {
  readonly args: readonly string[];
  readonly exitCode: number;
  /** stderr followed by stdout: some commands (push --porcelain) report the reason on stdout. */
  readonly output: string;

  constructor(args: readonly string[], exitCode: number, output: string) {
    super(`git ${args.join(' ')} failed (${exitCode}): ${output.trim().split('\n').slice(-6).join(' | ')}`);
    this.name = 'GitError';
    this.args = args;
    this.exitCode = exitCode;
    this.output = output;
  }
}

/** Identity for every commit the worker makes itself (decision 6) and for rebased commits. */
export const FACTORY_IDENTITY = [
  '-c',
  'user.name=donePM Factory',
  '-c',
  'user.email=factory@donepm.invalid',
] as const;

export type GitResult = { stdout: string; stderr: string; exitCode: number };

export type GitOptions = {
  /** Extra env, e.g. GIT_ASKPASS for pushes (decision 3: only the integrator gets credentials). */
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Return the result instead of throwing on a non-zero exit. */
  allowFail?: boolean;
};

/**
 * Runs git with hooks disabled: repo content (husky & co.) must never execute inside the worker's
 * own git calls, and no call may block on a credential prompt.
 */
export async function git(cwd: string, args: readonly string[], opts: GitOptions = {}): Promise<GitResult> {
  const full = ['-c', 'core.hooksPath=/dev/null', ...args];
  const res = await execa('git', full, {
    cwd,
    reject: false,
    stripFinalNewline: true,
    env: { GIT_TERMINAL_PROMPT: '0', ...opts.env },
    ...(opts.signal ? { cancelSignal: opts.signal } : {}),
  });
  if (res.isCanceled) throw opts.signal?.reason ?? new Error('git cancelled');
  const result = { stdout: String(res.stdout), stderr: String(res.stderr), exitCode: res.exitCode ?? -1 };
  if (result.exitCode !== 0 && !opts.allowFail) {
    throw new GitError(args, result.exitCode, [result.stderr, result.stdout].filter(Boolean).join('\n'));
  }
  return result;
}
