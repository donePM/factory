import { z } from 'zod';
import { type GithubDeps, githubClient } from '../egress/github.ts';
import type { FetchResult, IngestItem } from './types.ts';

const LabelSchema = z.union([z.string(), z.object({ name: z.string() })]);
const BaseSchema = z.object({
  number: z.number().int(),
  html_url: z.string(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.string(),
  labels: z.array(LabelSchema).default([]),
  assignees: z
    .array(z.object({ login: z.string() }))
    .nullable()
    .default([]),
  created_at: z.string(),
  updated_at: z.string(),
});
const IssueSchema = BaseSchema.extend({ pull_request: z.unknown().optional() }).passthrough();
const PullSchema = BaseSchema.extend({
  user: z.object({ login: z.string() }),
  head: z.object({ ref: z.string() }),
}).passthrough();

const normalize = (i: z.infer<typeof BaseSchema>, kind: IngestItem['kind'], raw: unknown): IngestItem => ({
  externalId: String(i.number),
  url: i.html_url,
  kind,
  title: i.title,
  body: i.body ?? '',
  labels: i.labels.map((l) => (typeof l === 'string' ? l : l.name)),
  assignees: (i.assignees ?? []).map((a) => a.login),
  status: i.state,
  closed: i.state !== 'open',
  createdAt: i.created_at,
  updatedAt: i.updated_at,
  raw,
});

const maxUpdated = (items: IngestItem[], cursor: string | null): string | null =>
  items.reduce<string | null>((max, i) => {
    const iso = new Date(i.updatedAt).toISOString();
    return max === null || iso > max ? iso : max;
  }, cursor);

/**
 * Issues updated since the cursor, oldest first; pull requests in the issues API are skipped.
 * shortcut: one page (100) per poll, the next poll continues from the cursor; fine at poll intervals of a minute.
 */
export async function fetchGithubIssues(
  deps: GithubDeps,
  repo: string,
  cursor: string | null,
): Promise<FetchResult> {
  const q = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'asc', per_page: '100' });
  if (cursor) q.set('since', cursor);
  const raw = z.array(z.unknown()).parse(await githubClient(deps).call('GET', `/repos/${repo}/issues?${q}`));
  const items = raw
    .map((r) => ({ r, i: IssueSchema.parse(r) }))
    .filter(({ i }) => i.pull_request === undefined)
    .map(({ r, i }) => normalize(i, 'issue', r));
  return { items, cursor: maxUpdated(items, cursor) };
}

/**
 * Open Dependabot PRs. shortcut: other PRs are ignored (PR_REMEDIATION comes later); the list is
 * small, so it is read whole each poll and the cursor is informational.
 */
export async function fetchDependabotPrs(
  deps: GithubDeps,
  repo: string,
  cursor: string | null,
): Promise<FetchResult> {
  const q = new URLSearchParams({ state: 'open', sort: 'updated', direction: 'asc', per_page: '100' });
  const raw = z.array(z.unknown()).parse(await githubClient(deps).call('GET', `/repos/${repo}/pulls?${q}`));
  const items = raw
    .map((r) => ({ r, p: PullSchema.parse(r) }))
    .filter(({ p }) => p.user.login === 'dependabot[bot]')
    .map(({ r, p }) => normalize(p, 'dependabot_pr', r));
  return { items, cursor: maxUpdated(items, cursor) };
}
