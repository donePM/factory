import type { LoopType } from '@factory/core';
import { HumanActionError, type PackageRow } from './packages.ts';
import { type Db, type Pool, withTx } from './pool.ts';
import { findProject } from './projects.ts';
import { packageItems } from './work-items.ts';

/** A PENDING suggestion holds its items back from the bundler this long (doc 09 §3). */
export const SUGGESTION_HOLD_HOURS = 24;

export type SuggestionRow = {
  id: string;
  project_id: string;
  project_slug: string;
  suggested_loop_type: LoopType;
  rationale: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'DISMISSED' | 'EXPIRED';
  created_at: Date;
  resolved_at: Date | null;
  items: { id: string; title: string; status: string; external_url: string | null }[];
};

export async function listSuggestions(db: Db, status = 'PENDING'): Promise<SuggestionRow[]> {
  const { rows } = await db.query<SuggestionRow>(
    `SELECT g.*, p.slug AS project_slug,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('id', w.id, 'title', w.title, 'status', w.status,
                                                          'external_url', w.external_url) ORDER BY w.created_at)
                        FROM work_items w WHERE g.work_item_ids ? w.id::text), '[]') AS items
       FROM grouping_suggestions g JOIN projects p ON p.id = g.project_id
      WHERE g.status = $1 ORDER BY g.created_at DESC LIMIT 100`,
    [status],
  );
  return rows;
}

/**
 * Bundler side: a PENDING suggestion expires after SUGGESTION_HOLD_HOURS or once fewer than two of
 * its items are still INGESTED (closed, packaged by hand); the rest then bundle one by one.
 */
export async function expireSuggestions(db: Db, now: Date): Promise<void> {
  await db.query(
    `UPDATE grouping_suggestions g SET status = 'EXPIRED', resolved_at = $1
      WHERE status = 'PENDING' AND (
        created_at <= $1::timestamptz - make_interval(hours => $2)
        OR (SELECT count(*) FROM work_items w WHERE g.work_item_ids ? w.id::text AND w.status = 'INGESTED') < 2)`,
    [now, SUGGESTION_HOLD_HOURS],
  );
}

/** Accept: the items still INGESTED become one package of the suggested loop type, atomically. */
export async function acceptSuggestion(pool: Pool, id: string, actor: string): Promise<PackageRow> {
  return withTx(pool, async (client) => {
    const { rows } = await client.query<{ project_id: string; suggested_loop_type: LoopType; ids: string[] }>(
      `SELECT project_id, suggested_loop_type,
              ARRAY(SELECT w.id::text FROM work_items w
                     WHERE g.work_item_ids ? w.id::text AND w.status = 'INGESTED'
                     ORDER BY w.external_created_at NULLS LAST, w.created_at) AS ids
         FROM grouping_suggestions g WHERE id = $1 AND status = 'PENDING' FOR UPDATE`,
      [id],
    );
    const g = rows[0];
    if (!g) throw new HumanActionError('suggestion is not pending');
    if (g.ids.length < 2) throw new HumanActionError('fewer than two of its items are still open');
    const project = await findProject(client, g.project_id);
    if (!project) throw new HumanActionError('project not found');
    const { rows: items } = await client.query<{ title: string; scope_hints_json: string[] }>(
      'SELECT title, scope_hints_json FROM work_items WHERE id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], id)',
      [g.ids],
    );
    const pkg = await packageItems(client, project, {
      loopType: g.suggested_loop_type,
      title: `${items[0]?.title} (+${items.length - 1} more)`,
      scopeHints: [...new Set(items.flatMap((i) => i.scope_hints_json))],
      itemIds: g.ids,
      actor,
    });
    await client.query(
      `UPDATE grouping_suggestions SET status = 'ACCEPTED', resolved_at = now() WHERE id = $1`,
      [id],
    );
    return pkg;
  });
}

/** Dismiss: the items bundle one by one on the next tick. */
export async function dismissSuggestion(db: Db, id: string): Promise<void> {
  const res = await db.query(
    `UPDATE grouping_suggestions SET status = 'DISMISSED', resolved_at = now() WHERE id = $1 AND status = 'PENDING'`,
    [id],
  );
  if (res.rowCount !== 1) throw new HumanActionError('suggestion is not pending');
}
