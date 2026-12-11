import { createHash, randomUUID } from 'node:crypto';
import type { LoopType } from '@factory/core';
import type pg from 'pg';
import { insertTransition, type PackageRow } from './packages.ts';
import { withTx } from './pool.ts';
import type { ProjectRow } from './projects.ts';

/**
 * `factory item add`: one manual work item and its package (decision 13), atomically: SMALL_TASK, or
 * PRD_FEATURE for kind prd. target_branch comes from the project, not from the column default.
 */
export async function createManualItem(
  pool: pg.Pool,
  project: ProjectRow,
  item: { title: string; body: string; scopeHints: string[]; dependsOn?: string; kind?: 'task' | 'prd' },
): Promise<{ workItemId: string; pkg: PackageRow }> {
  const kind = item.kind ?? 'task';
  const loopType: LoopType = kind === 'prd' ? 'PRD_FEATURE' : 'SMALL_TASK';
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
       VALUES ($1, $2, $3, $8, $4, $5, $6, 'PACKAGED', $9, $7) RETURNING id`,
      [
        project.id,
        source.rows[0]?.id,
        `manual-${randomUUID()}`,
        item.title,
        item.body,
        contentHash,
        JSON.stringify(item.scopeHints),
        kind,
        loopType,
      ],
    );
    const workItemId = wi.rows[0]?.id as string;
    const pkg = await insertPackage(client, project, {
      loopType,
      title: item.title,
      scopeHints: item.scopeHints,
      itemIds: [workItemId],
      dependsOn: item.dependsOn ? [item.dependsOn] : [],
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
  dependsOn?: string[] | undefined;
  actor: string;
  /** Sub-slice of a split PRD: its parent, its slice plan and files, every item as sub_slice. */
  slice?: {
    parentId: string;
    plan: string | null;
    brief?: string;
    estimatedFiles: string[];
    uxRelevant: boolean;
  };
  /** PR_REMEDIATION: the existing PR and its branch, which the package works on. */
  pr?: { number: number; url: string; branch: string } | undefined;
};

async function insertPackage(
  client: pg.PoolClient,
  project: Pick<ProjectRow, 'id' | 'default_branch'>,
  p: NewPackage,
): Promise<PackageRow> {
  const { rows } = await client.query<PackageRow>(
    `INSERT INTO execution_packages (project_id, loop_type, title, target_branch, scope_hints_json,
                                     depends_on_package_ids, parent_package_id, execution_plan_markdown,
                                     estimated_files_json, ux_relevant, branch_name, pr_number, pr_url,
                                     slice_brief_markdown)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
    [
      project.id,
      p.loopType,
      p.title,
      project.default_branch,
      JSON.stringify(p.scopeHints),
      p.dependsOn ?? [],
      p.slice?.parentId ?? null,
      p.slice?.plan ?? null,
      p.slice ? JSON.stringify(p.slice.estimatedFiles) : null,
      p.slice?.uxRelevant ?? false,
      p.pr?.branch ?? null,
      p.pr?.number ?? null,
      p.pr?.url ?? null,
      p.slice?.brief ?? null,
    ],
  );
  const pkg = rows[0] as PackageRow;
  await client.query(
    `INSERT INTO package_work_items (package_id, work_item_id, relation_role)
     SELECT $1, id, CASE WHEN $3 THEN 'sub_slice' WHEN ord = 1 THEN 'primary' ELSE 'bundled' END
       FROM unnest($2::uuid[]) WITH ORDINALITY AS t(id, ord)`,
    [pkg.id, p.itemIds, p.slice !== undefined],
  );
  await insertTransition(client, pkg.id, null, 'READY', p.actor, 'CREATED', 'package created');
  return pkg;
}

/**
 * Split of a PRD (PLANNING): one PRD_FEATURE package per slice on the parent's target, with the
 * parent's work items. A slice with `after` waits for those earlier slices, the others inherit the
 * parent's dependencies and run in parallel (scope overlaps still wait in READY). A slice with
 * `replan` keeps its plan as brief only and goes back to PLANNING. Packages that waited for the
 * parent wait for every slice.
 * Runs inside the parent's transition to CANCELLED, so a crash leaves either both or neither.
 */
export async function insertSubSlices(
  client: pg.PoolClient,
  parent: PackageRow,
  slices: {
    title: string;
    plan_markdown: string;
    estimated_files: string[];
    after?: number | number[] | undefined;
    replan?: boolean;
  }[],
  uxRelevant: boolean,
  actor: string,
): Promise<PackageRow[]> {
  const { rows } = await client.query<{ work_item_id: string }>(
    `SELECT work_item_id FROM package_work_items WHERE package_id = $1 ORDER BY relation_role`,
    [parent.id],
  );
  const itemIds = rows.map((r) => r.work_item_id);
  const created: PackageRow[] = [];
  for (const slice of slices) {
    created.push(
      await insertPackage(
        client,
        { id: parent.project_id, default_branch: parent.target_branch },
        {
          loopType: 'PRD_FEATURE',
          title: slice.title,
          scopeHints: slice.estimated_files,
          itemIds,
          dependsOn:
            slice.after === undefined
              ? parent.depends_on_package_ids
              : [slice.after].flat().flatMap((i) => created[i]?.id ?? []),
          actor,
          slice: {
            parentId: parent.id,
            plan: slice.replan ? null : slice.plan_markdown,
            ...(slice.replan ? { brief: slice.plan_markdown } : {}),
            estimatedFiles: slice.estimated_files,
            uxRelevant,
          },
        },
      ),
    );
  }
  await client.query(
    `UPDATE execution_packages SET depends_on_package_ids = array_remove(depends_on_package_ids, $1) || $2::uuid[]
      WHERE $1 = ANY (depends_on_package_ids) AND parent_package_id IS DISTINCT FROM $1`,
    [parent.id, created.map((c) => c.id)],
  );
  return created;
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
  return withTx(pool, (client) => packageItems(client, project, { ...p, actor: 'ingest' }));
}

/** createPackageForItems inside a running transaction, with the caller's actor. */
export async function packageItems(
  client: pg.PoolClient,
  project: Pick<ProjectRow, 'id' | 'default_branch'>,
  p: NewPackage,
): Promise<PackageRow> {
  const res = await client.query(
    `UPDATE work_items SET status = 'PACKAGED'
      WHERE id = ANY($1::uuid[]) AND status IN ('INGESTED', 'QUEUED_FOR_BUNDLING')`,
    [p.itemIds],
  );
  if (res.rowCount !== p.itemIds.length) throw new Error('work items changed while packaging');
  return insertPackage(client, project, p);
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

export type IncomingItem = {
  id: string;
  project_id: string;
  title: string;
  external_url: string | null;
  status: string;
  updated_at: Date;
};

/** Items seen but not packaged yet: the bundler takes INGESTED ones debounce_seconds after their last change. */
export async function listIncoming(db: pg.Pool | pg.PoolClient): Promise<IncomingItem[]> {
  const { rows } = await db.query<IncomingItem>(
    `SELECT id, project_id, title, external_url, status, updated_at FROM work_items
      WHERE status IN ('INGESTED', 'QUEUED_FOR_BUNDLING') ORDER BY updated_at`,
  );
  return rows;
}
