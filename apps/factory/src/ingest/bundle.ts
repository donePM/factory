import { dependabotGroups, type LoopType } from '@factory/core';
import { hydrateProject, type ProjectRow } from '../db/projects.ts';
import { expireSuggestions } from '../db/suggestions.ts';
import { createPackageForItems } from '../db/work-items.ts';
import type { WorkerDeps } from '../worker/context.ts';

type Row = {
  id: string;
  title: string;
  scope_hints_json: string[];
  suggested_loop_type: LoopType | null;
  external_id: string | null;
  external_url: string | null;
  branch: string | null;
};
type QueuedRow = {
  id: string;
  title: string;
  branch: string | null;
  labels_json: string[];
  external_created_at: Date | null;
};

/**
 * Turns ingested items into packages (doc 03 §5b). preserve: one package per item (its suggested loop
 * type: SMALL_TASK, PRD_FEATURE or PR_REMEDIATION) once its last change is debounce_seconds old. Dependabot: one DEPENDABOT_BATCH per due group (dependabotGroups), oldest PR primary.
 * Items of a PENDING grouping suggestion wait for the human (accept or dismiss) until it expires.
 * shortcut: bundling.mode auto behaves like preserve; real auto-grouping comes with the classifier.
 * Returns the number of packages created.
 */
export async function bundleOnce(deps: WorkerDeps, now = new Date()): Promise<number> {
  await expireSuggestions(deps.pool, now);
  const { rows: projects } = await deps.pool.query<ProjectRow>(
    `SELECT * FROM projects p WHERE EXISTS (
       SELECT 1 FROM work_items w WHERE w.project_id = p.id AND w.status IN ('INGESTED', 'QUEUED_FOR_BUNDLING'))`,
  );
  let created = 0;
  for (const row of projects) {
    const project = hydrateProject(row);
    const { rows: ready } = await deps.pool.query<Row>(
      `SELECT id, title, scope_hints_json, suggested_loop_type, external_id, external_url,
              raw_payload_json->'head'->>'ref' AS branch FROM work_items
        WHERE project_id = $1 AND status = 'INGESTED' AND updated_at <= $2::timestamptz - make_interval(secs => $3)
          AND NOT EXISTS (SELECT 1 FROM grouping_suggestions g
                           WHERE g.project_id = $1 AND g.status = 'PENDING' AND g.work_item_ids ? work_items.id::text)
        ORDER BY external_created_at NULLS LAST, created_at`,
      [project.id, now, project.policy.bundling.debounce_seconds],
    );
    for (const item of ready) {
      const loopType = item.suggested_loop_type ?? 'SMALL_TASK';
      // A remediation works on the PR's own branch and knows its PR from the start.
      const pr =
        loopType === 'PR_REMEDIATION' && item.branch && item.external_url
          ? { number: Number(item.external_id), url: item.external_url, branch: item.branch }
          : undefined;
      await createPackageForItems(deps.pool, project, {
        loopType,
        title: item.title,
        scopeHints: item.scope_hints_json,
        itemIds: [item.id],
        pr,
      });
      created++;
    }

    const { rows: queued } = await deps.pool.query<QueuedRow>(
      `SELECT id, title, raw_payload_json->'head'->>'ref' AS branch, labels_json, external_created_at FROM work_items
        WHERE project_id = $1 AND status = 'QUEUED_FOR_BUNDLING' ORDER BY external_created_at, created_at`,
      [project.id],
    );
    const groups = dependabotGroups(
      queued.map((q) => ({
        id: q.id,
        branch: q.branch ?? '',
        title: q.title,
        labels: q.labels_json,
        createdAt: q.external_created_at ?? now,
      })),
      project.policy.dependencies,
      now,
    );
    for (const g of groups) {
      const n = g.itemIds.length;
      await createPackageForItems(deps.pool, project, {
        loopType: 'DEPENDABOT_BATCH',
        title: `Dependabot: ${g.ecosystem} (${n} ${n === 1 ? 'update' : 'updates'})`,
        scopeHints: [],
        itemIds: g.itemIds,
      });
      created++;
    }
  }
  return created;
}
