import { access, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { revParse } from './bare-repo.ts';
import { FACTORY_IDENTITY, type GitOptions, git } from './exec.ts';

/**
 * Idempotent: an existing worktree is kept (with its commits); an existing package branch without a
 * worktree (crash between the two steps) is checked out again instead of being reset to the base.
 * A broken worktree (directory or registration lost) is rebuilt from its branch.
 * Callers hold the worktree lock of the project (see withWorktreeLock): removeWorktree prunes.
 */
export async function ensureWorktree(
  barePath: string,
  worktreePath: string,
  branch: string,
  targetBranch: string,
): Promise<void> {
  // .git first: without it rev-parse would find any repository above the data dir.
  const healthy =
    (await access(join(worktreePath, '.git')).then(
      () => true,
      () => false,
    )) && (await git(worktreePath, ['rev-parse', '--git-dir'], { allowFail: true })).exitCode === 0;
  if (healthy) return;
  await rm(worktreePath, { recursive: true, force: true });
  await mkdir(dirname(worktreePath), { recursive: true });
  if (await revParse(barePath, `refs/heads/${branch}`)) {
    await git(barePath, ['worktree', 'add', '-f', worktreePath, branch]);
  } else {
    await git(barePath, [
      'worktree',
      'add',
      '-f',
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
  await git(worktreePath, ['clean', '-ffd'], opts);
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

export type DiffStat = { files: { path: string; added: number; deleted: number }[]; lines: number };

/**
 * `git diff --numstat` of the branch against the target (merge base). Commit to commit, so it never
 * writes the index and also works on the UI's read-only mount. Binary files count as 0 lines.
 */
/** The branch's changes as a unified diff; shortcut: cut at 200 kB, the file list above still shows everything. */
export async function diffPatch(worktreePath: string, targetBranch: string): Promise<string> {
  const res = await git(worktreePath, ['diff', '--no-color', `refs/remotes/origin/${targetBranch}...HEAD`]);
  return res.stdout.length > 200_000 ? `${res.stdout.slice(0, 200_000)}\n…` : res.stdout;
}

export async function diffStat(worktreePath: string, targetBranch: string): Promise<DiffStat> {
  const res = await git(worktreePath, [
    'diff',
    '--numstat',
    '-z',
    `refs/remotes/origin/${targetBranch}...HEAD`,
  ]);
  const files: DiffStat['files'] = [];
  const parts = res.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(parts[i] ?? '');
    if (!m) continue;
    let path = m[3] ?? '';
    if (!path) {
      // A rename has an empty path here, followed by the old and the new path.
      i += 2;
      path = parts[i] ?? '';
    }
    files.push({ path, added: Number(m[1]) || 0, deleted: Number(m[2]) || 0 });
  }
  return { files, lines: files.reduce((n, f) => n + f.added + f.deleted, 0) };
}

/** Diff of the package branch against the target, for the coder prompt on re-loops. */
export async function branchDiff(worktreePath: string, targetBranch: string): Promise<string> {
  return (await git(worktreePath, ['diff', `refs/remotes/origin/${targetBranch}...HEAD`])).stdout;
}

/**
 * Removes the worktree and prunes entries whose directory is gone (crash, manual delete). Only under
 * the worktree lock: prune on the shared bare repo can delete an entry mid `worktree add`.
 */
export async function removeWorktree(barePath: string, worktreePath: string): Promise<void> {
  await git(barePath, ['worktree', 'remove', '--force', worktreePath], { allowFail: true });
  await git(barePath, ['worktree', 'prune']);
}
