import { createHash, randomUUID } from 'node:crypto';
import type { LoopType } from '@factory/core';
import type pg from 'pg';
import { insertTransition, type PackageRow } from './packages.ts';
import { withTx } from './pool.ts';
import type { ProjectRow } from './projects.ts';

/**
 * `factory item add`: one manual work item and its SMALL_TASK package (decision 13), atomically.
 * target_branch comes from the project, not from the column default.
 */
export async function createManualItem(
  pool: pg.Pool,
  project: ProjectRow,
  item: { title: string; body: string; scopeHints: string[]; dependsOn?: string },
): Promise<{ workItemId: string; pkg: PackageRow }> {
  return withTx(pool, async (client) => {
    const source = await client.query<{ id: string }>(
      `WITH existing AS (
         SELECT id FROM project_ingest_sources WHERE project_id = $1 AND source_type = 'manual' LIMIT 1
       ), created AS (
         INSERT INTO project_ingest_sources (project_id, source_type)
         SELECT $1, 'manual' WHERE NOT EXISTS (SELECT 1 FROM existing)
         RETURNING id
       )
       SELECT id FROM existing UNION ALL SELECT id FROM created`,
      [project.id],
    );
    const contentHash = createHash('sha256').update(`${item.title}\n${item.body}`).digest('hex');
    const wi = await client.query<{ id: string }>(
      `INSERT INTO work_items (project_id, ingest_source_id, external_id, item_kind, title, body_markdown,
                               content_hash, status, suggested_loop_type, scope_hints_json)
       VALUES ($1, $2, $3, 'task', $4, $5, $6, 'PACKAGED', 'SMALL_TASK', $7) RETURNING id`,
      [
        project.id,
        source.rows[0]?.id,
        `manual-${randomUUID()}`,
        item.title,
        item.body,
        contentHash,
        JSON.stringify(item.scopeHints),
      ],
    );
    const workItemId = wi.rows[0]?.id as string;
    const pkg = await insertPackage(client, project, {
      loopType: 'SMALL_TASK',
      title: item.title,
      scopeHints: item.scopeHints,
      itemIds: [workItemId],
      dependsOn: item.dependsOn,
      actor: 'cli',
    });
    return { workItemId, pkg };
  });
}

type NewPackage = {
  loopType: LoopType;
  title: string;
  scopeHints: string[];
  /** The first item is primary, the others bundled. */
  itemIds: string[];
  dependsOn?: string | undefined;
  actor: string;
};

async function insertPackage(client: pg.PoolClient, project: ProjectRow, p: NewPackage): Promise<PackageRow> {
  const { rows } = await client.query<PackageRow>(
    `INSERT INTO execution_packages (project_id, loop_type, title, target_branch, scope_hints_json,
                                     depends_on_package_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [
      project.id,
      p.loopType,
      p.title,
      project.default_branch,
      JSON.stringify(p.scopeHints),
      p.dependsOn ?? null,
    ],
  );
  const pkg = rows[0] as PackageRow;
  await client.query(
    `INSERT INTO package_work_items (package_id, work_item_id, relation_role)
     SELECT $1, id, CASE WHEN ord = 1 THEN 'primary' ELSE 'bundled' END
       FROM unnest($2::uuid[]) WITH ORDINALITY AS t(id, ord)`,
    [pkg.id, p.itemIds],
  );
  await insertTransition(client, pkg.id, null, 'READY', p.actor, 'CREATED', 'package created');
  return pkg;
}

/**
 * The bundler's package for ingested items: the items become PACKAGED in the same transaction.
 * An item packaged meanwhile (another worker, a status change) rolls the whole package back.
 */
export async function createPackageForItems(
  pool: pg.Pool,
  project: ProjectRow,
  p: Omit<NewPackage, 'actor'>,
): Promise<PackageRow> {
  return withTx(pool, async (client) => {
    const res = await client.query(
      `UPDATE work_items SET status = 'PACKAGED'
        WHERE id = ANY($1::uuid[]) AND status IN ('INGESTED', 'QUEUED_FOR_BUNDLING')`,
      [p.itemIds],
    );
    if (res.rowCount !== p.itemIds.length) throw new Error('work items changed while packaging');
    return insertPackage(client, project, { ...p, actor: 'ingest' });
  });
}

export type WorkItemRow = {
  id: string;
  external_id: string | null;
  item_kind: string;
  title: string;
  body_markdown: string | null;
  external_url: string | null;
  labels_json: string[];
  external_assignees_json: string[];
  external_closed: boolean;
  /** Ownership rules of the item's source; null for manual items. */
  ownership_rules_json: unknown;
};

export async function packageWorkItems(
  db: pg.Pool | pg.PoolClient,
  packageId: string,
): Promise<WorkItemRow[]> {
  const { rows } = await db.query<WorkItemRow>(
    `SELECT w.id, w.external_id, w.item_kind, w.title, w.body_markdown, w.external_url, w.labels_json, w.external_assignees_json,
            w.external_closed, s.ownership_rules_json
       FROM package_work_items pw JOIN work_items w ON w.id = pw.work_item_id
       LEFT JOIN project_ingest_sources s ON s.id = w.ingest_source_id
      WHERE pw.package_id = $1 ORDER BY pw.relation_role, w.created_at`,
    [packageId],
  );
  return rows;
}
