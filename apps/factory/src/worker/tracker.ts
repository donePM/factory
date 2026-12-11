import { enqueue } from '../db/outbox.ts';
import type { PackageRow } from '../db/packages.ts';
import { packageWorkItems, type WorkItemRow } from '../db/work-items.ts';
import type { StepContext } from './context.ts';

/** owner/name, number and kind of a GitHub issue or PR work item; dependabot PRs have their own flow. */
function githubRef(item: WorkItemRow) {
  if (item.item_kind === 'dependabot_pr') return null;
  const m = /github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)/.exec(item.external_url ?? '');
  return m?.[1] && m[3] ? { repo: m[1], number: Number(m[3]), issue: m[2] === 'issues' } : null;
}

/** Once per work item: assign, label in progress, comment. Each claim calls it; the key keeps it single. */
export async function trackStart(ctx: StepContext, pkg: PackageRow): Promise<void> {
  if (!ctx.github) return;
  const t = ctx.project.policy.tracker;
  for (const item of await packageWorkItems(ctx.pool, pkg.id)) {
    const ref = githubRef(item);
    if (!ref) continue;
    await enqueue(ctx.pool, {
      projectId: ctx.project.id,
      packageId: pkg.id,
      workItemId: item.id,
      target: 'github',
      action: 'TRACK_ISSUE',
      key: `issue_start:${item.id}`,
      payload: {
        repo: ref.repo,
        number: ref.number,
        assignees: t.assign && t.assignee ? [t.assignee] : [],
        add_label: t.in_progress_label || undefined,
        comment: 'The donePM factory is working on this.',
      },
    });
  }
}

/**
 * Called just before pkg goes COMPLETED (a retry enqueues again, same key): a work item whose packages (PRD slices included) are all terminal, at
 * least one completed, loses the label and gets a summary; issues close when on_done is close.
 * shortcut: when the last open package of an item ends CANCELLED or FAILED, no summary is sent.
 */
export async function trackDone(ctx: StepContext, pkg: PackageRow): Promise<void> {
  if (!ctx.github) return;
  const t = ctx.project.policy.tracker;
  for (const item of await packageWorkItems(ctx.pool, pkg.id)) {
    const ref = githubRef(item);
    if (!ref) continue;
    const { rows } = await ctx.pool.query<{ open: boolean; title: string | null; pr_url: string | null }>(
      `SELECT p.id <> $2 AND p.state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED') AS open,
              CASE WHEN p.id = $2 OR p.state = 'COMPLETED' THEN p.title END AS title, p.pr_url
         FROM package_work_items pw JOIN execution_packages p ON p.id = pw.package_id
        WHERE pw.work_item_id = $1 ORDER BY p.created_at`,
      [item.id, pkg.id],
    );
    if (rows.some((r) => r.open)) continue;
    const done = rows.filter((r) => r.title !== null);
    if (!done.length) continue;
    const list = done.map((r) => `- ${r.title}${r.pr_url ? ` (${r.pr_url})` : ''}`).join('\n');
    await enqueue(ctx.pool, {
      projectId: ctx.project.id,
      packageId: pkg.id,
      workItemId: item.id,
      target: 'github',
      action: 'TRACK_ISSUE',
      key: `issue_done:${item.id}`,
      payload: {
        repo: ref.repo,
        number: ref.number,
        remove_label: t.in_progress_label || undefined,
        comment: `Done by the donePM factory:\n${list}`,
        close: ref.issue && t.on_done === 'close',
      },
    });
  }
}
