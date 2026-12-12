import { ciState } from '@factory/core';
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
const IssueSchema = BaseSchema.extend({
  pull_request: z.unknown().optional(),
  author_association: z.string().optional(),
}).passthrough();
/** Authors with write access; anyone else's issue is a prompt from a stranger to an agent with the network. */
export const TRUSTED_AUTHORS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const RepoRef = z.object({ full_name: z.string() }).nullable().optional();
const PullSchema = BaseSchema.extend({
  user: z.object({ login: z.string() }),
  head: z.object({ ref: z.string(), sha: z.string().optional(), repo: RepoRef }),
  base: z.object({ repo: RepoRef }).optional(),
  draft: z.boolean().optional(),
}).passthrough();
/** Label that hands a pull request to the factory for PR_REMEDIATION (decision 2A). */
export const REMEDIATION_LABEL = 'factory:fix';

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

const PAGE = 100;
// shortcut: a bulk edit of more than 100 pages (10,000 issues with one timestamp) pins the cursor;
// page into the next poll when a repo gets there.
const MAX_PAGES = 100;

/**
 * Issues updated since the cursor, oldest first; pull requests in the issues API are skipped.
 * A full page that shares one timestamp is followed within the poll: since is inclusive, so the cursor
 * alone would return the same page forever. Any other page ends the poll, and the next one continues
 * from the cursor: offsets into a list that moves while we read it would skip issues.
 */
export async function fetchGithubIssues(
  deps: GithubDeps,
  repo: string,
  cursor: string | null,
): Promise<FetchResult> {
  const q = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'asc', per_page: String(PAGE) });
  if (cursor) q.set('since', cursor);
  const all: { i: z.infer<typeof IssueSchema>; item: IngestItem }[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (page > 1) q.set('page', String(page));
    const got = z
      .array(z.unknown())
      .parse(await githubClient(deps).call('GET', `/repos/${repo}/issues?${q}`))
      .map((r) => {
        const i = IssueSchema.parse(r);
        return {
          i,
          item: {
            ...normalize(i, 'issue', r),
            untrusted: !TRUSTED_AUTHORS.includes(i.author_association ?? ''),
          },
        };
      });
    all.push(...got);
    if (got.length < PAGE || got[0]?.i.updated_at !== got.at(-1)?.i.updated_at) break;
  }
  const items = all.filter(({ i }) => i.pull_request === undefined).map(({ item }) => item);
  // PRs move the cursor too: a full page of them would otherwise be read again on every poll.
  return {
    items,
    cursor: maxUpdated(
      all.map(({ item }) => item),
      cursor,
    ),
  };
}

/**
 * Open PRs: Dependabot's, and labelled PRs for remediation (decision 2A: factory:fix label, same repo,
 * no draft, not a factory branch); the latter carry their failing checks in the body.
 * shortcut: the list is small, so it is read whole each poll and the cursor is informational.
 */
export async function fetchGithubPrs(
  deps: GithubDeps,
  repo: string,
  cursor: string | null,
): Promise<FetchResult> {
  const gh = githubClient(deps);
  const q = new URLSearchParams({ state: 'open', sort: 'updated', direction: 'asc', per_page: '100' });
  const raw = z.array(z.unknown()).parse(await gh.call('GET', `/repos/${repo}/pulls?${q}`));
  const items: IngestItem[] = [];
  for (const r of raw) {
    const p = PullSchema.parse(r);
    if (p.user.login === 'dependabot[bot]') {
      items.push(normalize(p, 'dependabot_pr', r));
      continue;
    }
    const remediable =
      p.labels.some((l) => (typeof l === 'string' ? l : l.name) === REMEDIATION_LABEL) &&
      !p.draft &&
      !p.head.ref.startsWith('factory/') &&
      p.head.repo?.full_name !== undefined &&
      p.head.repo.full_name === p.base?.repo?.full_name;
    if (!remediable) continue;
    const item = normalize(p, 'pr', r);
    const failing = p.head.sha ? await failingChecks(gh, repo, p.head.sha) : [];
    if (failing.length > 0) item.body += `\n\n## Failing checks\n\n${failing.join('\n')}`;
    items.push(item);
  }
  return { items, cursor: maxUpdated(items, cursor) };
}

async function failingChecks(
  gh: ReturnType<typeof githubClient>,
  repo: string,
  sha: string,
): Promise<string[]> {
  return ciState(await gh.checkRuns(repo, sha)).failed.map((c) => `- ${c.name}: ${c.title ?? c.conclusion}`);
}
