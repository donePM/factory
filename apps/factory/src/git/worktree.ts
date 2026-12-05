import { access, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { revParse } from './bare-repo.ts';
import { FACTORY_IDENTITY, type GitOptions, git } from './exec.ts';

/**
 * Idempotent: an existing worktree is kept (with its commits); an existing package branch without a
 * worktree (crash between the two steps) is checked out again instead of being reset to the base.
 */
export async function ensureWorktree(
  barePath: string,
  worktreePath: string,
  branch: string,
  targetBranch: string,
): Promise<void> {
  if (
    await access(join(worktreePath, '.git')).then(
      () => true,
      () => false,
    )
  )
    return;
  await mkdir(dirname(worktreePath), { recursive: true });
  await git(barePath, ['worktree', 'prune']);
  if (await revParse(barePath, `refs/heads/${branch}`)) {
    await git(barePath, ['worktree', 'add', worktreePath, branch]);
  } else {
    await git(barePath, [
      'worktree',
      'add',
      '--no-track',
      '-b',
      branch,
      worktreePath,
      `refs/remotes/origin/${targetBranch}`,
    ]);
  }
}

/** Back to the last commit: whatever a crashed or failed run left behind is discarded. Ignored files stay (vendor/, node_modules/). */
export async function resetWorktree(worktreePath: string, opts: GitOptions = {}): Promise<void> {
  await git(worktreePath, ['rebase', '--abort'], { ...opts, allowFail: true });
  await git(worktreePath, ['reset', '--hard', 'HEAD'], opts);
  await git(worktreePath, ['clean', '-fd'], opts);
}

/** Commits everything (decision 6). Returns the new sha, or null when there was nothing to commit. */
export async function commitAll(
  worktreePath: string,
  message: string,
  opts: GitOptions = {},
): Promise<string | null> {
  await git(worktreePath, ['add', '-A'], opts);
  const staged = await git(worktreePath, ['diff', '--cached', '--quiet'], { ...opts, allowFail: true });
  if (staged.exitCode === 0) return null;
  await git(worktreePath, [...FACTORY_IDENTITY, 'commit', '--no-verify', '-q', '-m', message], opts);
  return (await git(worktreePath, ['rev-parse', 'HEAD'])).stdout;
}

/** Files the package branch changes against the target (merge base), for the auto-merge policy. */
export async function changedFiles(worktreePath: string, targetBranch: string): Promise<string[]> {
  const res = await git(worktreePath, [
    'diff',
    '--name-only',
    '-z',
    `refs/remotes/origin/${targetBranch}...HEAD`,
  ]);
  return res.stdout.split('\0').filter(Boolean);
}

/** Diff of the package branch against the target, for the coder prompt on re-loops. */
export async function branchDiff(worktreePath: string, targetBranch: string): Promise<string> {
  return (await git(worktreePath, ['diff', `refs/remotes/origin/${targetBranch}...HEAD`])).stdout;
}

export async function removeWorktree(barePath: string, worktreePath: string): Promise<void> {
  await git(barePath, ['worktree', 'remove', '--force', worktreePath], { allowFail: true });
  await git(barePath, ['worktree', 'prune']);
}
