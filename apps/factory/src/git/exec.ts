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

// What git needs to reach the remote the way the operator set it up: SSH, proxy, CA, config dirs.
const GIT_ENV = [
  'PATH',
  'HOME',
  'TMPDIR',
  'SSH_AUTH_SOCK',
  'GIT_EXEC_PATH',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_SSL_CAINFO',
  'SSL_CERT_FILE',
  'XDG_CONFIG_HOME',
  'GNUPGHOME',
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY'].flatMap((k) => [k, k.toLowerCase()]),
];
const pick = (env: NodeJS.ProcessEnv, keys: string[]): Record<string, string> =>
  Object.fromEntries(keys.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]])));

/**
 * Runs git with hooks disabled: repo content (husky & co.) must never execute inside the worker's
 * own git calls, and no call may block on a credential prompt.
 */
export async function git(cwd: string, args: readonly string[], opts: GitOptions = {}): Promise<GitResult> {
  // fsmonitor runs a configured command on status/add: a repo config written in a sandbox must not reach it.
  // A nested repo in the worktree brings its own config (filters): status must not descend into it.
  const full = [
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'diff.ignoreSubmodules=all',
    ...args,
  ];
  const res = await execa('git', full, {
    cwd,
    reject: false,
    stripFinalNewline: true,
    // Only what git needs: the worker's own secrets (DATABASE_URL, tokens) stay out of anything git starts.
    env: { ...pick(process.env, GIT_ENV), GIT_TERMINAL_PROMPT: '0', ...opts.env },
    extendEnv: false,
    ...(opts.signal ? { cancelSignal: opts.signal } : {}),
  });
  if (res.isCanceled) throw opts.signal?.reason ?? new Error('git cancelled');
  const result = { stdout: String(res.stdout), stderr: String(res.stderr), exitCode: res.exitCode ?? -1 };
  if (result.exitCode !== 0 && !opts.allowFail) {
    throw new GitError(args, result.exitCode, [result.stderr, result.stdout].filter(Boolean).join('\n'));
  }
  return result;
}
