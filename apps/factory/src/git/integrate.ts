import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { revParse } from './bare-repo.ts';
import { FACTORY_IDENTITY, type GitOptions, git } from './exec.ts';

const MAX_CONFLICT_DIFF = 20_000;

export type RebaseResult = { ok: true } | { ok: false; conflictedFiles: string[]; conflictDiff: string };

/** Rebases the package branch onto the fetched target. On conflict it collects the context and aborts. */
export async function rebaseOnto(
  worktreePath: string,
  targetBranch: string,
  opts: GitOptions = {},
): Promise<RebaseResult> {
  const res = await git(
    worktreePath,
    [...FACTORY_IDENTITY, 'rebase', `refs/remotes/origin/${targetBranch}`],
    { ...opts, allowFail: true },
  );
  if (res.exitCode === 0) return { ok: true };
  const conflicted = await git(worktreePath, ['diff', '--name-only', '-z', '--diff-filter=U'], {
    allowFail: true,
  });
  const diff = await git(worktreePath, ['diff'], { allowFail: true });
  await git(worktreePath, ['rebase', '--abort'], { allowFail: true });
  const conflictedFiles = conflicted.stdout.split('\0').filter(Boolean);
  if (conflictedFiles.length === 0) throw new Error(`rebase failed without conflicts: ${res.stderr}`);
  return { ok: false, conflictedFiles, conflictDiff: diff.stdout.slice(0, MAX_CONFLICT_DIFF) };
}

/**
 * Pushes the package branch, overwriting only what we pushed before (lease on the remote-tracking ref;
 * an absent ref means the remote branch must not exist yet).
 */
export async function pushBranch(worktreePath: string, branch: string, opts: GitOptions = {}): Promise<void> {
  const expected = (await revParse(worktreePath, `refs/remotes/origin/${branch}`)) ?? '';
  await git(
    worktreePath,
    [
      'push',
      '--porcelain',
      `--force-with-lease=refs/heads/${branch}:${expected}`,
      'origin',
      `HEAD:refs/heads/${branch}`,
    ],
    opts,
  );
}

export type FfPushResult = { ok: true } | { ok: false; reason: 'rejected' };

/**
 * Fast-forwards the target on the remote to HEAD. A plain (non-force) push can only fast-forward, so a
 * target that moved since our fetch is rejected instead of overwritten (decision 14). Pushing an
 * already merged HEAD is a no-op, which makes the step safe to repeat.
 */
export async function ffPush(
  worktreePath: string,
  targetBranch: string,
  opts: GitOptions = {},
): Promise<FfPushResult> {
  const res = await git(worktreePath, ['push', '--porcelain', 'origin', `HEAD:refs/heads/${targetBranch}`], {
    ...opts,
    allowFail: true,
  });
  if (res.exitCode === 0) return { ok: true };
  if (/\[rejected\]|non-fast-forward|fetch first/.test(`${res.stdout}\n${res.stderr}`))
    return { ok: false, reason: 'rejected' };
  throw new Error(`push to ${targetBranch} failed: ${res.stderr || res.stdout}`);
}

/**
 * Conflict path: moves the branch onto the fetched target and re-applies the package's change (up to
 * `head`) as one uncommitted squash merge. Conflicting hunks stay as markers for the coder to resolve.
 * Repeatable, since `head` is a fixed commit.
 */
export async function restartOnTarget(
  worktreePath: string,
  targetBranch: string,
  head: string,
  opts: GitOptions = {},
): Promise<void> {
  await git(worktreePath, ['reset', '-q', '--hard', `refs/remotes/origin/${targetBranch}`], opts);
  // merge needs a committer identity even with --squash; exit 1 means conflicts (expected), anything else is fatal.
  const res = await git(worktreePath, [...FACTORY_IDENTITY, 'merge', '--squash', '--no-verify', head], {
    ...opts,
    allowFail: true,
  });
  if (res.exitCode !== 0 && res.exitCode !== 1) {
    throw new Error(`squash restart failed (${res.exitCode}): ${res.stderr}`);
  }
}

/** Files that still contain conflict markers. */
export async function filesWithConflictMarkers(
  worktreePath: string,
  files: readonly string[],
): Promise<string[]> {
  const left: string[] = [];
  for (const f of files) {
    const text = await readFile(join(worktreePath, f), 'utf8').catch(() => '');
    if (/^(<<<<<<<|>>>>>>>)( |$)/m.test(text)) left.push(f);
  }
  return left;
}
