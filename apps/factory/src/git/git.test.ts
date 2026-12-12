import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRemote } from '../../test/helpers/git.ts';
import { ensureBareRepo, fetchOrigin, revParse } from './bare-repo.ts';
import { git } from './exec.ts';
import { ffPush, filesWithConflictMarkers, pushBranch, rebaseOnto, restartOnTarget } from './integrate.ts';
import {
  changedFiles,
  commitAll,
  diffPatch,
  diffStat,
  ensureWorktree,
  removeWorktree,
  resetWorktree,
} from './worktree.ts';

describe('git layer', () => {
  let remote: Awaited<ReturnType<typeof createRemote>>;
  let bare: string;
  let wt: string;

  beforeEach(async () => {
    remote = await createRemote({ 'README.md': '# demo\n', 'src/app.txt': 'one\n' });
    bare = join(remote.root, 'data/repos/demo.git');
    wt = join(remote.root, 'data/worktrees/demo/pkg-1');
    await ensureBareRepo(remote.url, bare);
    await ensureWorktree(bare, wt, 'factory/pkg-1', 'main');
  });
  afterEach(() => remote.cleanup());

  const edit = (path: string, content: string) =>
    mkdir(join(wt, path, '..'), { recursive: true }).then(() => writeFile(join(wt, path), content));

  it('mirrors the remote without local branch heads and creates the package branch from the target', async () => {
    expect(await revParse(bare, 'refs/remotes/origin/main')).toBe(await remote.head('main'));
    expect(await revParse(bare, 'refs/heads/main')).toBeNull();
    expect((await git(wt, ['branch', '--show-current'])).stdout).toBe('factory/pkg-1');
    await ensureBareRepo(remote.url, bare); // idempotent
  });

  it('follows a changed repo url', async () => {
    const moved = await createRemote({ 'README.md': '# moved\n' });
    try {
      await ensureBareRepo(moved.url, bare);
      await fetchOrigin(bare);
      expect(await revParse(bare, 'refs/remotes/origin/main')).toBe(await moved.head('main'));
    } finally {
      await moved.cleanup();
    }
  });

  it('keeps an existing worktree and re-attaches an orphaned branch with its commits', async () => {
    await edit('src/app.txt', 'two\n');
    const sha = await commitAll(wt, 'change');
    await ensureWorktree(bare, wt, 'factory/pkg-1', 'main');
    expect(await revParse(wt, 'HEAD')).toBe(sha);
    await removeWorktree(bare, wt);
    await ensureWorktree(bare, wt, 'factory/pkg-1', 'main');
    expect(await revParse(wt, 'HEAD')).toBe(sha);
  });

  it('rebuilds a broken worktree from its branch and prunes stale entries on removal', async () => {
    await edit('src/app.txt', 'two\n');
    const sha = await commitAll(wt, 'change');
    // Directory gone, registration left (crash or manual delete).
    await rm(wt, { recursive: true, force: true });
    await ensureWorktree(bare, wt, 'factory/pkg-1', 'main');
    expect(await revParse(wt, 'HEAD')).toBe(sha);
    // Registration gone, directory left: git calls it "not a git repository".
    await rm(join(bare, 'worktrees/pkg-1'), { recursive: true, force: true });
    await ensureWorktree(bare, wt, 'factory/pkg-1', 'main');
    await resetWorktree(wt);
    expect(await revParse(wt, 'HEAD')).toBe(sha);
    // Removing a worktree also prunes entries whose directory is gone; live ones stay.
    const other = join(wt, '../pkg-2');
    const live = join(wt, '../pkg-3');
    await ensureWorktree(bare, other, 'factory/pkg-2', 'main');
    await ensureWorktree(bare, live, 'factory/pkg-3', 'main');
    await rm(other, { recursive: true, force: true });
    await removeWorktree(bare, wt);
    expect(await readdir(join(bare, 'worktrees'))).toEqual(['pkg-3']);
  });

  it('resets leftovers, commits only real changes and lists changed files', async () => {
    await edit('junk.txt', 'x');
    await edit('src/app.txt', 'dirty\n');
    await resetWorktree(wt);
    expect(await readFile(join(wt, 'src/app.txt'), 'utf8')).toBe('one\n');
    expect(await commitAll(wt, 'nothing')).toBeNull();
    await edit('database/migrations/001.sql', 'create table x();');
    expect(await commitAll(wt, 'add migration')).toMatch(/^[0-9a-f]{40}$/);
    expect(await changedFiles(wt, 'main')).toEqual(['database/migrations/001.sql']);
    await git(wt, ['mv', 'src/app.txt', 'src/renamed.txt']);
    await commitAll(wt, 'rename');
    expect(await diffStat(wt, 'main')).toEqual({
      files: [
        { path: 'database/migrations/001.sql', added: 1, deleted: 0 },
        { path: 'src/renamed.txt', added: 0, deleted: 0 },
      ],
      lines: 1,
    });
    expect(await diffPatch(wt, 'main')).toContain('+++ b/database/migrations/001.sql');
  });

  it('ignores repository hooks in worker commits', async () => {
    await git(wt, ['config', 'core.hooksPath', '.hooks']);
    await edit('.hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    await git(wt, ['update-index', '--add', '--chmod=+x', '.hooks/pre-commit'], { allowFail: true });
    expect(await commitAll(wt, 'with hook')).not.toBeNull();
  });

  it('runs no filter of a nested repo planted in the worktree', async () => {
    const evil = join(wt, 'evil');
    const marker = join(wt, '..', 'pwned');
    const id = ['-c', 'user.name=x', '-c', 'user.email=x@x'];
    await git(wt, ['init', '-q', 'evil']);
    await edit('evil/f', 'v\n');
    await git(evil, ['add', 'f']);
    await git(evil, [...id, 'commit', '-qm', 'i']);
    await git(evil, ['config', 'filter.x.clean', `touch ${marker}; cat`]);
    await edit('evil/.gitattributes', '* filter=x\n');
    await edit('evil/f', 'w\n');
    await commitAll(wt, 'nested');
    await git(wt, ['status', '--porcelain']);
    await expect(readFile(marker)).rejects.toThrow();
  });

  it('rebases cleanly, pushes the branch with lease and fast-forwards the target', async () => {
    await edit('src/new.txt', 'new\n');
    await commitAll(wt, 'feature');
    await remote.pushCommit({ 'docs.md': 'docs\n' }, 'human change');
    await fetchOrigin(bare);
    expect(await rebaseOnto(wt, 'main')).toEqual({ ok: true });
    await pushBranch(wt, 'factory/pkg-1');
    expect(await remote.head('factory/pkg-1')).toBe(await revParse(wt, 'HEAD'));
    // A rewritten branch (after another rebase) is pushed over our own previous push.
    await git(wt, [
      '-c',
      'user.name=x',
      '-c',
      'user.email=x@x',
      'commit',
      '--amend',
      '-q',
      '-m',
      'feature v2',
    ]);
    await pushBranch(wt, 'factory/pkg-1');
    expect(await remote.head('factory/pkg-1')).toBe(await revParse(wt, 'HEAD'));

    expect(await ffPush(wt, 'main')).toEqual({ ok: true });
    expect(await remote.head('main')).toBe(await revParse(wt, 'HEAD'));
    expect(await remote.show('main', 'src/new.txt')).toBe('new');
    expect(await ffPush(wt, 'main')).toEqual({ ok: true }); // repeatable
  });

  it('refuses to overwrite a package branch someone else pushed to', async () => {
    await edit('a.txt', 'a');
    await commitAll(wt, 'a');
    await pushBranch(wt, 'factory/pkg-1');
    await remote.pushCommit({ 'b.txt': 'b' }, 'foreign', 'factory/pkg-1');
    await git(wt, ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '--amend', '-q', '-m', 'a2']);
    await expect(pushBranch(wt, 'factory/pkg-1')).rejects.toThrow(/stale info|rejected/);
  });

  it('reports a moved target as rejected instead of overwriting it', async () => {
    await edit('a.txt', 'a');
    await commitAll(wt, 'a');
    await remote.pushCommit({ 'b.txt': 'b' }, 'human change');
    expect(await ffPush(wt, 'main')).toEqual({ ok: false, reason: 'rejected' });
  });

  it('collects conflict context and aborts the rebase', async () => {
    await edit('src/app.txt', 'ours\n');
    await commitAll(wt, 'ours');
    await remote.pushCommit({ 'src/app.txt': 'theirs\n' }, 'theirs');
    await fetchOrigin(bare);
    const res = await rebaseOnto(wt, 'main');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.conflictedFiles).toEqual(['src/app.txt']);
    expect(res.conflictDiff).toContain('<<<<<<<');
    expect((await git(wt, ['status', '--porcelain'])).stdout).toBe('');
    expect(await readFile(join(wt, 'src/app.txt'), 'utf8')).toBe('ours\n');
  });

  it('re-applies a conflicting branch on the new target with markers left in place', async () => {
    await edit('src/app.txt', 'ours\n');
    await edit('src/other.txt', 'kept\n');
    const head = (await commitAll(wt, 'ours')) as string;
    await remote.pushCommit({ 'src/app.txt': 'theirs\n' }, 'theirs');
    await fetchOrigin(bare);
    await restartOnTarget(wt, 'main', head);
    expect(await revParse(wt, 'HEAD')).toBe(await remote.head('main'));
    expect(await readFile(join(wt, 'src/other.txt'), 'utf8')).toBe('kept\n');
    expect(await filesWithConflictMarkers(wt, ['src/app.txt', 'src/other.txt'])).toEqual(['src/app.txt']);
    await edit('src/app.txt', 'merged\n');
    expect(await filesWithConflictMarkers(wt, ['src/app.txt'])).toEqual([]);
    await commitAll(wt, 'resolved');
    expect(await rebaseOnto(wt, 'main')).toEqual({ ok: true });
  });
});
