import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { TERMINAL_STATES } from '@factory/core';
import { withAdvisoryLock } from '../db/locks.ts';
import { git } from '../git/exec.ts';
import { removeWorktree } from '../git/worktree.ts';
import type { WorkerDeps } from './context.ts';
import { barePath } from './paths.ts';

export type HousekeepingResult = { removedWorktrees: string[]; expiredLocks: number };

/**
 * Doc 10 §4: drops expired branch locks and removes the worktrees of finished packages (CANCELLED split
 * parents, FAILED, anything a crash left behind) from this worker's data dir, then prunes each bare repo.
 * Runs on every worker, because worktrees live on the worker's own disk; the project's worktree lock
 * keeps it apart from steps that add worktrees.
 */
export async function housekeepOnce(deps: WorkerDeps): Promise<HousekeepingResult> {
  const { pool, cfg, log } = deps;
  const { rowCount } = await pool.query('DELETE FROM branch_locks WHERE expires_at < now()');
  const removedWorktrees: string[] = [];
  const root = join(cfg.dataDir, 'worktrees');
  // Only directories: Finder drops .DS_Store files into the data dir.
  const slugs = existsSync(root)
    ? (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
    : [];
  for (const slug of slugs) {
    const dirs = (await readdir(join(root, slug))).filter((d) => /^pkg-[0-9a-f]{8}$/.test(d));
    const { rows: projects } = await pool.query<{ id: string }>('SELECT id FROM projects WHERE slug = $1', [
      slug,
    ]);
    const projectId = projects[0]?.id;
    const bare = barePath(cfg.dataDir, slug);
    if (!projectId) {
      // Project gone: nothing can add a worktree here any more.
      for (const d of dirs) await rm(join(root, slug, d), { recursive: true, force: true });
      removedWorktrees.push(...dirs.map((d) => `${slug}/${d}`));
      continue;
    }
    const { rows: live } = await pool.query<{ short: string }>(
      `SELECT left(id::text, 8) AS short FROM execution_packages
        WHERE project_id = $1 AND left(id::text, 8) = ANY($2::text[]) AND NOT (state = ANY($3::text[]))`,
      [projectId, dirs.map((d) => d.slice(4)), TERMINAL_STATES],
    );
    const keep = new Set(live.map((r) => `pkg-${r.short}`));
    const stale = dirs.filter((d) => !keep.has(d));
    if (!existsSync(bare)) continue;
    await withAdvisoryLock(pool, `worktrees:${projectId}`, async () => {
      for (const d of stale) {
        await removeWorktree(bare, join(root, slug, d));
        // remove fails on a directory git no longer knows; the files go anyway.
        await rm(join(root, slug, d), { recursive: true, force: true });
      }
      // Also drops registrations whose directory vanished without a removeWorktree.
      await git(bare, ['worktree', 'prune']);
    });
    removedWorktrees.push(...stale.map((d) => `${slug}/${d}`));
  }
  if (rowCount || removedWorktrees.length)
    log.info({ expiredLocks: rowCount, removedWorktrees }, 'housekeeping');
  return { removedWorktrees, expiredLocks: rowCount ?? 0 };
}
