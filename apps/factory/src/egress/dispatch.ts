import {
  ClosePrPayloadSchema,
  MergePrPayloadSchema,
  OpenPrPayloadSchema,
  TrackIssuePayloadSchema,
  UpdatePrPayloadSchema,
} from '@factory/core';
import { claimDue, markRetry, markSent, type OutboxRow, release, setPackagePr } from '../db/outbox.ts';
import type { WorkerDeps } from '../worker/context.ts';
import { type GithubClient, githubClient, HttpError, retryDelay } from './github.ts';

const BATCH = 10;

type Handler = (gh: GithubClient, row: OutboxRow, deps: WorkerDeps) => Promise<void>;

const GITHUB: Record<string, Handler> = {
  async OPEN_PR(gh, row, { pool }) {
    const pr = await gh.createPr(OpenPrPayloadSchema.parse(row.payload_json)).catch((err: unknown) => {
      // The branch already landed in the target (merged locally meanwhile): no PR to open.
      if (err instanceof HttpError && err.status === 422 && /No commits between/.test(err.message))
        return null;
      throw err;
    });
    if (pr && row.package_id) await setPackagePr(pool, row.package_id, pr.number, pr.html_url);
  },
  /** The worker fast-forwarded the target; GitHub then marks the PR merged by itself. */
  async MERGE_PR(gh, row) {
    const p = MergePrPayloadSchema.parse(row.payload_json);
    const pr = await gh.getPr(p.repo, p.pr_number);
    if (!pr.merged) throw new Error(`PR #${p.pr_number} is not merged yet`);
    // Delete first: a retry repeats the delete (404/422 pass), not the comment.
    // Only the factory's own branch in the same repo: an author's branch stays theirs.
    const ref = pr.head?.ref;
    if (ref?.startsWith('factory/') && pr.head?.repo?.full_name === p.repo) {
      await gh.call('DELETE', `/repos/${p.repo}/git/refs/heads/${ref}`).catch((err: unknown) => {
        if (!(err instanceof HttpError && (err.status === 404 || err.status === 422))) throw err;
      });
    }
    await gh.comment(p.repo, p.pr_number, `Merged by the donePM factory as ${p.sha.slice(0, 12)}.`);
  },
  /** shortcut: a retry after the close may comment twice, until events track their sub-steps. */
  async CLOSE_PR(gh, row) {
    const p = ClosePrPayloadSchema.parse(row.payload_json);
    const pr = await gh.getPr(p.repo, p.pr_number);
    if (pr.state === 'closed') return;
    await gh.comment(p.repo, p.pr_number, p.comment);
    await gh.closePr(p.repo, p.pr_number);
  },
  /** PR_REMEDIATION pushed onto the author's branch: tell the PR what changed. */
  async UPDATE_PR(gh, row) {
    const p = UpdatePrPayloadSchema.parse(row.payload_json);
    await gh.comment(p.repo, p.pr_number, p.comment);
  },
  /** shortcut: a retry after the comment may comment twice, until events track their sub-steps. */
  async TRACK_ISSUE(gh, row) {
    const p = TrackIssuePayloadSchema.parse(row.payload_json);
    const path = `/repos/${p.repo}/issues/${p.number}`;
    if (p.assignees.length) await gh.call('POST', `${path}/assignees`, { assignees: p.assignees });
    if (p.add_label) await gh.call('POST', `${path}/labels`, { labels: [p.add_label] });
    if (p.remove_label)
      await gh
        .call('DELETE', `${path}/labels/${encodeURIComponent(p.remove_label)}`)
        .catch((err: unknown) => {
          if (!(err instanceof HttpError && err.status === 404)) throw err;
        });
    if (p.comment) await gh.comment(p.repo, p.number, p.comment);
    if (p.close) await gh.call('PATCH', path, { state: 'closed', state_reason: 'completed' });
  },
};

/**
 * Sends due outbox events. Without GITHUB_TOKEN the GitHub events wait. Failures are retried with
 * backoff (rate limits wait for their window) until MAX_OUTBOX_ATTEMPTS. Returns the number sent.
 */
export async function dispatchOnce(deps: WorkerDeps): Promise<number> {
  if (!deps.github) return 0;
  const gh = githubClient(deps.github);
  let sent = 0;
  const failed = new Map<string, number>(); // key -> retry delay of the event that failed
  for (const row of await claimDue(deps.pool, BATCH)) {
    const keys = [row.package_id, row.work_item_id].filter((k): k is string => k !== null);
    const wait = Math.max(-1, ...keys.map((k) => failed.get(k) ?? -1));
    if (wait >= 0) {
      // Not due before its blocker: the claim query then holds this row's other key in later ticks too.
      for (const k of keys) failed.set(k, Math.max(wait, failed.get(k) ?? 0));
      await release(deps.pool, row.id, wait);
      continue;
    }
    try {
      const handler = row.target_system === 'github' ? GITHUB[row.action_type] : undefined;
      if (!handler) throw new Error(`no handler for ${row.target_system}/${row.action_type}`);
      await handler(gh, row, deps);
      await markSent(deps.pool, row.id);
      sent++;
    } catch (err) {
      const delay = retryDelay(
        err instanceof HttpError ? err : { status: 0, headers: new Headers() },
        row.attempts - 1,
      );
      deps.log.warn({ outbox: row.id, action: row.action_type, err, delay }, 'egress retry');
      await markRetry(deps.pool, row, (err as Error).message, delay);
      for (const k of keys) failed.set(k, delay);
    }
  }
  return sent;
}
