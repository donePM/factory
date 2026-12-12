import { PACKAGE_STATES, type PackageState, TERMINAL_STATES } from '@factory/core';
import { humanTransition } from '../db/packages.ts';
import { githubClient, parseGithubRepo } from '../egress/github.ts';
import type { WorkerDeps } from '../worker/context.ts';

// Any open package, or one cancelled in the last week, whose PR someone merged on GitHub.
const FROM = PACKAGE_STATES.filter((s: PackageState) => !TERMINAL_STATES.includes(s) || s === 'CANCELLED');

/**
 * A PR merged on GitHub ends its package: COMPLETED, so the packages that wait for it start.
 * Skips packages a worker holds right now; their step finishes first and the next poll sees them.
 * Returns the ids it completed.
 */
export async function mergedOutsideOnce(deps: WorkerDeps): Promise<string[]> {
  if (!deps.github) return [];
  const gh = githubClient(deps.github);
  const { rows } = await deps.pool.query<{ id: string; pr_number: number; repo_url: string }>(
    `SELECT p.id, p.pr_number, j.repo_url FROM execution_packages p JOIN projects j ON j.id = p.project_id
      WHERE p.pr_number IS NOT NULL AND j.is_active AND p.state = ANY($1::text[])
        AND (p.lease_expires_at IS NULL OR p.lease_expires_at < now())
        AND (p.state <> 'CANCELLED' OR EXISTS (SELECT 1 FROM state_transitions t WHERE t.package_id = p.id
              AND t.to_state = 'CANCELLED' AND t.created_at > now() - interval '7 days'))`,
    [FROM],
  );
  const done: string[] = [];
  for (const r of rows) {
    try {
      const repo = (deps.github.repoOf ?? parseGithubRepo)(r.repo_url);
      if (!repo || !(await gh.getPr(repo, r.pr_number)).merged) continue;
      await humanTransition(deps.pool, {
        packageId: r.id,
        from: FROM,
        to: 'COMPLETED',
        actor: 'github',
        reasonCode: 'HUMAN_MERGED_OUTSIDE',
        summary: `PR #${r.pr_number} was merged on GitHub`,
        patch: { completed_at: new Date() },
        edge: (from, to) => to === 'COMPLETED' && FROM.includes(from),
      });
      done.push(r.id);
    } catch (err) {
      deps.log.warn({ err, pkg: r.id }, 'merged-PR check failed');
    }
  }
  if (done.length) deps.log.info({ packages: done }, 'PRs merged on GitHub');
  return done;
}
