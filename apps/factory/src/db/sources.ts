import { GithubSourceConfigSchema, JiraSourceConfigSchema, OwnershipRulesSchema } from '@factory/core';
import { z } from 'zod';
import type { Db } from './pool.ts';

export const SOURCE_TYPES = ['github_issues', 'github_prs', 'jira'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export type SourceRow = {
  id: string;
  project_id: string;
  source_type: SourceType | 'manual';
  config_json: unknown;
  ownership_rules_json: unknown;
  sync_cursor: string | null;
  last_synced_at: Date | null;
  is_enabled: boolean;
};

/** config_json is checked per type; credentials are rejected there (strict schemas), they live in the worker env. */
export function parseSourceConfig(type: SourceType, config: unknown) {
  return type === 'jira' ? JiraSourceConfigSchema.parse(config) : GithubSourceConfigSchema.parse(config);
}

export async function addSource(
  db: Db,
  s: { projectId: string; type: SourceType; config?: unknown; ownership?: unknown },
): Promise<SourceRow> {
  const type = z.enum(SOURCE_TYPES).parse(s.type);
  const config = parseSourceConfig(type, s.config ?? {});
  const ownership = OwnershipRulesSchema.parse(s.ownership ?? {});
  const { rows } = await db.query<SourceRow>(
    `INSERT INTO project_ingest_sources (project_id, source_type, config_json, ownership_rules_json)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [s.projectId, type, JSON.stringify(config), JSON.stringify(ownership)],
  );
  return rows[0] as SourceRow;
}

export async function listSources(db: Db, projectId?: string): Promise<SourceRow[]> {
  const { rows } = await db.query<SourceRow>(
    `SELECT * FROM project_ingest_sources WHERE ($1::uuid IS NULL OR project_id = $1) ORDER BY created_at`,
    [projectId ?? null],
  );
  return rows;
}
