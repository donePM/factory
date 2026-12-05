import { createHash, randomUUID } from 'node:crypto';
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
    const pkgRes = await client.query<PackageRow>(
      `INSERT INTO execution_packages (project_id, loop_type, title, target_branch, scope_hints_json,
                                       depends_on_package_id)
       VALUES ($1, 'SMALL_TASK', $2, $3, $4, $5) RETURNING *`,
      [
        project.id,
        item.title,
        project.default_branch,
        JSON.stringify(item.scopeHints),
        item.dependsOn ?? null,
      ],
    );
    const pkg = pkgRes.rows[0] as PackageRow;
    await client.query(
      `INSERT INTO package_work_items (package_id, work_item_id, relation_role) VALUES ($1, $2, 'primary')`,
      [pkg.id, workItemId],
    );
    await insertTransition(client, pkg.id, null, 'READY', 'cli', 'CREATED', 'package created');
    return { workItemId, pkg };
  });
}

export type WorkItemRow = {
  id: string;
  title: string;
  body_markdown: string | null;
  external_url: string | null;
};

export async function packageWorkItems(
  db: pg.Pool | pg.PoolClient,
  packageId: string,
): Promise<WorkItemRow[]> {
  const { rows } = await db.query<WorkItemRow>(
    `SELECT w.id, w.title, w.body_markdown, w.external_url
       FROM package_work_items pw JOIN work_items w ON w.id = pw.work_item_id
      WHERE pw.package_id = $1 ORDER BY pw.relation_role, w.created_at`,
    [packageId],
  );
  return rows;
}
