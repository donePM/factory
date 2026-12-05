import { adfToMarkdown, type JiraSourceConfig } from '@factory/core';
import { z } from 'zod';
import { HttpError } from '../egress/github.ts';
import type { FetchResult, IngestItem } from './types.ts';

/** Jira access of the worker, from JIRA_* in its env only; never in config_json or a subprocess. */
export type JiraDeps = { baseUrl: string; email: string; apiToken: string; fetch?: typeof fetch };

const IssueSchema = z
  .object({
    key: z.string(),
    fields: z.object({
      summary: z.string(),
      description: z.unknown().optional(),
      labels: z.array(z.string()).default([]),
      assignee: z
        .object({
          accountId: z.string().optional(),
          emailAddress: z.string().optional(),
          displayName: z.string().optional(),
        })
        .nullable()
        .optional(),
      status: z
        .object({ name: z.string(), statusCategory: z.object({ key: z.string() }).optional() })
        .nullable()
        .optional(),
      issuetype: z.object({ name: z.string() }).nullable().optional(),
      created: z.string(),
      updated: z.string(),
    }),
  })
  .passthrough();
const PageSchema = z.object({
  issues: z.array(z.unknown()).default([]),
  nextPageToken: z.string().nullable().optional(),
  isLast: z.boolean().optional(),
});

const FIELDS = ['summary', 'description', 'labels', 'assignee', 'status', 'issuetype', 'created', 'updated'];
const MAX_PAGES = 10;
const OVERLAP_MS = 12 * 3_600_000;

/** JQL datetime "yyyy-MM-dd HH:mm" in UTC. */
const jqlDate = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');

/**
 * shortcut: JQL reads dates in the API user's timezone, so the cursor goes back 12 h and the
 * idempotent upsert absorbs the overlap; switch to a timezone-aware cursor if polls get too big.
 */
export function jiraJql(cfg: JiraSourceConfig, cursor: string | null): string {
  const base = cfg.jql ?? `project = ${cfg.project_key}`;
  const since = cursor
    ? ` AND updated >= "${jqlDate(new Date(new Date(cursor).getTime() - OVERLAP_MS))}"`
    : '';
  return `${base}${since} ORDER BY updated ASC`;
}

function normalize(raw: unknown, baseUrl: string): IngestItem {
  const { key, fields: f } = IssueSchema.parse(raw);
  const type = f.issuetype?.name.toLowerCase();
  const a = f.assignee;
  const status = f.status?.name ?? '';
  return {
    externalId: key,
    url: `${baseUrl}/browse/${key}`,
    kind: type === 'story' || type === 'task' ? type : 'issue',
    title: f.summary,
    body: adfToMarkdown(f.description),
    labels: f.labels,
    assignees: [a?.accountId, a?.emailAddress, a?.displayName].filter((x): x is string => !!x),
    status,
    closed: f.status?.statusCategory?.key === 'done',
    createdAt: f.created,
    updatedAt: f.updated,
    raw,
  };
}

export async function fetchJiraIssues(
  deps: JiraDeps,
  cfg: JiraSourceConfig,
  cursor: string | null,
): Promise<FetchResult> {
  const base = deps.baseUrl.replace(/\/+$/, '');
  const doFetch = deps.fetch ?? fetch;
  const auth = `Basic ${Buffer.from(`${deps.email}:${deps.apiToken}`).toString('base64')}`;
  const jql = jiraJql(cfg, cursor);
  const items: IngestItem[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const path = '/rest/api/3/search/jql';
    const res = await doFetch(`${base}${path}`, {
      method: 'POST',
      headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        jql,
        fields: FIELDS,
        maxResults: 100,
        ...(token ? { nextPageToken: token } : {}),
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new HttpError('POST', path, res.status, res.headers, text);
    const body = PageSchema.parse(JSON.parse(text));
    items.push(...body.issues.map((i) => normalize(i, base)));
    if (body.isLast || !body.nextPageToken) break;
    token = body.nextPageToken;
  }
  const max = items.reduce<string | null>((m, i) => {
    const iso = new Date(i.updatedAt).toISOString();
    return m === null || iso > m ? iso : m;
  }, cursor);
  return { items, cursor: max };
}
