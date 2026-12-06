import { existsSync } from 'node:fs';
import { withAdvisoryLock } from '../db/locks.ts';
import type { PackageRow } from '../db/packages.ts';
import { gitAuthEnv } from '../egress/github-app.ts';
import { ensureBareRepo, fetchOrigin } from '../git/bare-repo.ts';
import { ensureWorktree, resetWorktree } from '../git/worktree.ts';
import type { StepContext } from './context.ts';
import { barePath, branchName, worktreePath } from './paths.ts';

/** Serialises worktree add/remove/prune on the project's shared bare repo across all workers. */
export const withWorktreeLock = <T>(ctx: StepContext, fn: () => Promise<T>): Promise<T> =>
  withAdvisoryLock(ctx.pool, `worktrees:${ctx.project.id}`, fn);

export type Workspace = { bare: string; wt: string; branch: string };

/** Options for a git call that talks to the remote: the App token is asked for right before it. */
export const remoteGit = async (ctx: StepContext) => ({
  signal: ctx.signal,
  env: await gitAuthEnv(ctx.github, ctx.project.repo_url),
});

/**
 * Mirror + worktree of a package, recreated when missing (crash, other container), so every step can
 * run on its own. reset discards whatever an interrupted run left behind.
 */
export async function openWorkspace(
  ctx: StepContext,
  pkg: PackageRow,
  opts: { fetch?: boolean; reset?: boolean } = {},
): Promise<Workspace> {
  const { cfg, project, signal } = ctx;
  const bare = barePath(cfg.dataDir, project.slug);
  const wt = pkg.worktree_path ?? worktreePath(cfg.dataDir, project.slug, pkg.id);
  const branch = pkg.branch_name ?? branchName(pkg);
  // Only clone and fetch reach the remote; other steps must not depend on GitHub being up.
  const remote = opts.fetch || !existsSync(bare) ? await remoteGit(ctx) : { signal };
  await ensureBareRepo(project.repo_url, bare, remote);
  if (opts.fetch) await fetchOrigin(bare, remote);
  await withWorktreeLock(ctx, () => ensureWorktree(bare, wt, branch, pkg.target_branch));
  if (opts.reset !== false) await resetWorktree(wt, { signal });
  return { bare, wt, branch };
}
