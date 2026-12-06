import { isOwned, OwnershipRulesSchema, scopesOverlap } from '@factory/core';
import { openFactoryPrs } from '../../db/outbox.ts';
import { activePackages, defer, listTransitions, transition } from '../../db/packages.ts';
import { packageWorkItems } from '../../db/work-items.ts';
import { git } from '../../git/exec.ts';
import type { Step } from '../context.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace } from '../workspace.ts';

/** Backpressure: READY waits this many wait intervals while max_open_factory_prs is reached. */
export const PR_LIMIT_WAIT_FACTOR = 4;

/** READY → IMPLEMENTING: mirror + worktree, then start unless a running package overlaps in scope. */
export const ready: Step = async (ctx, pkg) => {
  const { cfg, project, pool } = ctx;
  if (!(await stillOurs(pool, pkg.id))) {
    return transition(pool, {
      pkg,
      to: 'CANCELLED',
      workerId: cfg.workerId,
      reasonCode: 'OWNERSHIP_CHANGED',
      summary: 'every ticket of the package was closed or no longer matches the ownership rules',
    });
  }
  // Remediation fixes an existing PR, so it never adds to the open-PR count.
  const limit = project.policy.pr_and_integration.max_open_factory_prs;
  if (pkg.loop_type !== 'PR_REMEDIATION' && (await openFactoryPrs(pool, project.id, pkg.id)) >= limit) {
    const deferSeconds = cfg.waitSeconds * PR_LIMIT_WAIT_FACTOR;
    // One audit row per wait, not one per retry.
    if ((await listTransitions(pool, pkg.id)).at(-1)?.reason_code === 'PR_LIMIT_REACHED') {
      await defer(pool, pkg, cfg.workerId, deferSeconds);
    } else {
      await transition(pool, {
        pkg,
        to: 'READY',
        workerId: cfg.workerId,
        reasonCode: 'PR_LIMIT_REACHED',
        summary: `${limit} factory PR(s) open or awaiting approval, not starting new work`,
        deferSeconds,
      });
    }
    return null;
  }
  const { wt, branch } = await openWorkspace(ctx, pkg, { fetch: true });
  // READY always starts from the target (drops old commits after a reset/retry); remediation from the PR head.
  const base = pkg.loop_type === 'PR_REMEDIATION' ? branch : pkg.target_branch;
  await git(wt, ['reset', '--hard', `refs/remotes/origin/${base}`], { signal: ctx.signal });
  const patch = { branch_name: branch, worktree_path: wt, started_at: new Date() };

  // A PRD without a plan is planned first; planning only reads, so it needs no scope check.
  if (pkg.loop_type === 'PRD_FEATURE' && !pkg.execution_plan_markdown) {
    return transition(pool, {
      pkg,
      to: 'PLANNING',
      workerId: cfg.workerId,
      reasonCode: 'CLAIMED_FROM_READY',
      summary: `planning on ${branch}`,
      patch,
    });
  }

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
      { patch },
    );
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => {});
    client.release();
  }
};

/**
 * recheck_ownership_before_implement: false once every ingested ticket was closed or lost ownership.
 * shortcut: a package with some lost tickets still runs for all of them, split it when that bites.
 */
async function stillOurs(pool: Parameters<typeof packageWorkItems>[0], packageId: string): Promise<boolean> {
  const items = (await packageWorkItems(pool, packageId))
    .filter((w) => w.ownership_rules_json !== null)
    .map((w) => ({ w, rules: OwnershipRulesSchema.parse(w.ownership_rules_json) }));
  if (items.length === 0 || items.some((i) => !i.rules.recheck_ownership_before_implement)) return true;
  return items.some(
    ({ w, rules }) =>
      !w.external_closed && isOwned(rules, { labels: w.labels_json, assignees: w.external_assignees_json }),
  );
}
