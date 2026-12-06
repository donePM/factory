import { dependabotGroups } from '@factory/core';
import { hydrateProject, type ProjectRow } from '../db/projects.ts';
import { createPackageForItems } from '../db/work-items.ts';
import type { WorkerDeps } from '../worker/context.ts';

type Row = { id: string; title: string; scope_hints_json: string[] };
type QueuedRow = {
  id: string;
  title: string;
  branch: string | null;
  labels_json: string[];
  external_created_at: Date | null;
};

/**
 * Turns ingested items into packages (doc 03 §5b). preserve: one SMALL_TASK per item once its last
 * change is debounce_seconds old. Dependabot: one DEPENDABOT_BATCH per due group (dependabotGroups), oldest PR primary.
 * shortcut: bundling.mode auto behaves like preserve; real auto-grouping comes with the classifier.
 * Returns the number of packages created.
 */
export async function bundleOnce(deps: WorkerDeps, now = new Date()): Promise<number> {
  const { rows: projects } = await deps.pool.query<ProjectRow>(
    `SELECT * FROM projects p WHERE EXISTS (
       SELECT 1 FROM work_items w WHERE w.project_id = p.id AND w.status IN ('INGESTED', 'QUEUED_FOR_BUNDLING'))`,
  );
  let created = 0;
  for (const row of projects) {
    const project = hydrateProject(row);
    const { rows: ready } = await deps.pool.query<Row>(
      `SELECT id, title, scope_hints_json FROM work_items
        WHERE project_id = $1 AND status = 'INGESTED' AND updated_at <= $2::timestamptz - make_interval(secs => $3)
        ORDER BY external_created_at NULLS LAST, created_at`,
      [project.id, now, project.policy.bundling.debounce_seconds],
    );
    for (const item of ready) {
      await createPackageForItems(deps.pool, project, {
        loopType: 'SMALL_TASK',
        title: item.title,
        scopeHints: item.scope_hints_json,
        itemIds: [item.id],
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
