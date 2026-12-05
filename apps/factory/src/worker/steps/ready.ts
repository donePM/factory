import { scopesOverlap } from '@factory/core';
import { activePackages, defer } from '../../db/packages.ts';
import { git } from '../../git/exec.ts';
import type { Step } from '../context.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace } from '../workspace.ts';

/** READY → IMPLEMENTING: mirror + worktree, then start unless a running package overlaps in scope. */
export const ready: Step = async (ctx, pkg) => {
  const { cfg, project, pool } = ctx;
  const { wt, branch } = await openWorkspace(ctx, pkg, { fetch: true });
  // READY always starts from the target: a no-op for new packages, drops old commits after a reset/retry.
  await git(wt, ['reset', '--hard', `refs/remotes/origin/${pkg.target_branch}`], { signal: ctx.signal });

  // Check and start under a per-project lock, so two workers cannot start overlapping packages at once.
  const client = await pool.connect();
  const key = `scope:${project.id}`;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [key]);
    const blocker = (await activePackages(client, project.id, pkg.id)).find((p) =>
      scopesOverlap(pkg.scope_hints_json, p.scope_hints_json),
    );
    if (blocker) {
      ctx.log.info({ pkg: pkg.id, blocker: blocker.id }, 'scope overlap, waiting');
      await defer(pool, pkg, cfg.workerId, cfg.waitSeconds);
      return null;
    }
    return await enterImplementing(
      ctx,
      pkg,
      { reason_code: 'CLAIMED_FROM_READY', summary: `worktree ready on ${branch}` },
      { patch: { branch_name: branch, worktree_path: wt, started_at: new Date() } },
    );
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => {});
    client.release();
  }
};
