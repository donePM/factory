import { createHash } from 'node:crypto';
import {
  GithubSourceConfigSchema,
  groupingSuggestions,
  isOwned,
  JiraSourceConfigSchema,
  type LoopType,
  OwnershipRulesSchema,
} from '@factory/core';
import { hydrateProject, listProjects, type Project } from '../db/projects.ts';
import { listSources, type SourceRow } from '../db/sources.ts';
import { HttpError, parseGithubRepo } from '../egress/github.ts';
import type { WorkerDeps } from '../worker/context.ts';
import { fetchGithubIssues, fetchGithubPrs, TRUSTED_AUTHORS } from './github.ts';
import { fetchJiraIssues } from './jira.ts';
import type { FetchResult, IngestItem } from './types.ts';

/**
 * One poll of every enabled source (doc 03 §5b): fetch since the cursor, ownership filter, upsert
 * on (project, source, external id), then the cursor. A failing source is logged, the others go on.
 */
export async function ingestOnce(deps: WorkerDeps): Promise<void> {
  const projects = new Map((await listProjects(deps.pool)).map((p) => [p.id, hydrateProject(p)]));
  for (const source of await listSources(deps.pool)) {
    const project = projects.get(source.project_id);
    if (!source.is_enabled || source.source_type === 'manual' || !project?.is_active) continue;
    try {
      const res = await fetchSource(deps, project, source);
      if (!res) continue;
      await upsertAll(deps, project, source, res.items);
      // Items the factory never packaged are forgotten once closed (CANCELLED by the upsert); the PR list
      // holds only open PRs, so one missing from it was merged or closed on GitHub.
      // A stranger's closed issue stays: reopened after an edit, it must not come back with a fresh text.
      // shortcut: assumes at most 100 open PRs (one page), see fetchGithubPrs.
      await deps.pool.query(
        `DELETE FROM work_items WHERE ingest_source_id = $1 AND status = ANY($2::text[])
            AND ((status = 'CANCELLED' AND coalesce(raw_payload_json->>'author_association', $5) = ANY($6::text[]))
                 OR ($3 AND NOT (external_id = ANY($4::text[]))))`,
        [
          source.id,
          OPEN_STATUSES,
          source.source_type === 'github_prs',
          res.items.map((i) => i.externalId),
          TRUSTED_AUTHORS[0],
          TRUSTED_AUTHORS,
        ],
      );
      await deps.pool.query(
        'UPDATE project_ingest_sources SET sync_cursor = $2, last_synced_at = now() WHERE id = $1',
        [source.id, res.cursor],
      );
    } catch (err) {
      // GitHub answers 404 for a private repo the token cannot see; an empty repo gives 200 [].
      if (err instanceof HttpError && err.status === 404) {
        deps.log.error(
          { source: source.id, type: source.source_type },
          'ingest source failed: repo not found or the token/GitHub App has no access to it',
        );
        continue;
      }
      deps.log.error({ err, source: source.id, type: source.source_type }, 'ingest source failed');
    }
  }
}

async function fetchSource(deps: WorkerDeps, project: Project, s: SourceRow): Promise<FetchResult | null> {
  if (s.source_type === 'jira') {
    if (!deps.jira) {
      deps.log.warn({ source: s.id }, 'jira source skipped: JIRA_* not set');
      return null;
    }
    return fetchJiraIssues(deps.jira, JiraSourceConfigSchema.parse(s.config_json), s.sync_cursor);
  }
  if (!deps.github) {
    deps.log.warn({ source: s.id }, 'github source skipped: neither the GitHub App nor GITHUB_TOKEN is set');
    return null;
  }
  const repo =
    GithubSourceConfigSchema.parse(s.config_json).repo ??
    (deps.github.repoOf ?? parseGithubRepo)(project.repo_url);
  if (!repo) throw new Error(`no github repo for ${project.repo_url}; set config.repo`);
  const fetcher = s.source_type === 'github_prs' ? fetchGithubPrs : fetchGithubIssues;
  return fetcher(deps.github, repo, s.sync_cursor);
}

const LOOP_BY_KIND: Record<string, LoopType> = {
  dependabot_pr: 'DEPENDABOT_BATCH',
  pr: 'PR_REMEDIATION',
  prd: 'PRD_FEATURE',
};

/** Statuses an external update may still move; PACKAGED and later belong to the package. */
const OPEN_STATUSES = ['INGESTED', 'QUEUED_FOR_BUNDLING', 'IGNORED_OWNERSHIP', 'CANCELLED'];

async function upsertAll(
  deps: WorkerDeps,
  project: Project,
  s: SourceRow,
  items: IngestItem[],
): Promise<void> {
  const rules = OwnershipRulesSchema.parse(s.ownership_rules_json);
  const fresh: { id: string; labels: string[] }[] = [];
  for (const item of items) {
    // A prd label makes an issue or story a PRD (planned, maybe split) instead of a small task.
    const kind =
      item.kind !== 'dependabot_pr' && item.kind !== 'pr' && item.labels.includes('prd') ? 'prd' : item.kind;
    const status = item.closed
      ? 'CANCELLED'
      : // A stranger's issue counts only once a maintainer gave it a required label (labels need triage rights).
        // Issue templates can set labels themselves: required labels must not be ones a template adds.
        !isOwned(rules, item) || (item.untrusted && rules.required_labels.length === 0)
        ? 'IGNORED_OWNERSHIP'
        : item.kind === 'dependabot_pr'
          ? 'QUEUED_FOR_BUNDLING'
          : 'INGESTED';
    const hash = createHash('sha256')
      .update(JSON.stringify([item.title, item.body, item.labels, item.assignees, item.status]))
      .digest('hex');
    // A new closed item is not worth a row; an existing one is cancelled by the UPDATE branch.
    const { rows } = await deps.pool.query<{ id: string; inserted: boolean; status: string }>(
      `INSERT INTO work_items (project_id, ingest_source_id, external_id, external_url, item_kind, title,
                               body_markdown, content_hash, external_assignee, external_status, labels_json,
                               raw_payload_json, status, suggested_loop_type, external_created_at,
                               external_assignees_json, external_closed)
       SELECT $1::uuid, $2::uuid, $3::text, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::text, $14,
              $15::timestamptz, $17::jsonb, $18
        WHERE $13::text <> 'CANCELLED' OR EXISTS (
          SELECT 1 FROM work_items WHERE project_id = $1::uuid AND ingest_source_id = $2::uuid AND external_id = $3::text)
       ON CONFLICT (project_id, ingest_source_id, external_id) DO UPDATE SET
         external_url = EXCLUDED.external_url,
         -- A stranger's text freezes once a maintainer labelled it: a later edit must not swap the task.
         title = CASE WHEN $19 AND work_items.status <> 'IGNORED_OWNERSHIP' THEN work_items.title ELSE EXCLUDED.title END,
         body_markdown = CASE WHEN $19 AND work_items.status <> 'IGNORED_OWNERSHIP'
                              THEN work_items.body_markdown ELSE EXCLUDED.body_markdown END,
         content_hash = EXCLUDED.content_hash, external_assignee = EXCLUDED.external_assignee,
         external_status = EXCLUDED.external_status, labels_json = EXCLUDED.labels_json,
         raw_payload_json = EXCLUDED.raw_payload_json, external_assignees_json = EXCLUDED.external_assignees_json,
         external_closed = EXCLUDED.external_closed,
         status = CASE WHEN work_items.status = ANY($16::text[]) THEN EXCLUDED.status ELSE work_items.status END
       WHERE work_items.content_hash <> EXCLUDED.content_hash
          OR (work_items.status = ANY($16::text[]) AND work_items.status <> EXCLUDED.status)
       RETURNING id, (xmax = 0) AS inserted, status`,
      [
        project.id,
        s.id,
        item.externalId,
        item.url,
        kind,
        item.title,
        item.body,
        hash,
        item.assignees[0]?.slice(0, 150) ?? null,
        item.status.slice(0, 100),
        JSON.stringify(item.labels),
        JSON.stringify(item.raw),
        status,
        LOOP_BY_KIND[kind] ?? 'SMALL_TASK',
        item.createdAt,
        OPEN_STATUSES,
        JSON.stringify(item.assignees),
        item.closed,
        item.untrusted === true,
      ],
    );
    const row = rows[0];
    if (row?.inserted && row.status === 'INGESTED') fresh.push({ id: row.id, labels: item.labels });
  }
  if (!project.policy.bundling.suggest_groupings) return;
  for (const g of groupingSuggestions(fresh)) {
    await deps.pool.query(
      `INSERT INTO grouping_suggestions (project_id, work_item_ids, suggested_loop_type, rationale)
       VALUES ($1, $2, 'SMALL_TASK', $3)`,
      [project.id, JSON.stringify(g.itemIds), `${g.itemIds.length} new items share the label "${g.label}"`],
    );
  }
}
