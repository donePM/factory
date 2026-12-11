import { type Commands, type Policy, parseCommands, parsePolicy, TERMINAL_STATES } from '@factory/core';
import type { ExecutionTarget } from '../config.ts';
import { HumanActionError } from './packages.ts';
import type { Db } from './pool.ts';

export type ProjectRow = {
  id: string;
  slug: string;
  name: string;
  repo_url: string;
  local_bare_repo_path: string | null;
  default_branch: string;
  commands_json: unknown;
  policy_json: unknown;
  is_active: boolean;
  execution_target: ExecutionTarget;
  updated_at: Date;
};

export type Project = ProjectRow & { commands: Commands; policy: Policy };

export async function insertProject(
  db: Db,
  p: {
    slug: string;
    name: string;
    repoUrl: string;
    defaultBranch: string;
    commands: unknown;
    policy: unknown;
    executionTarget?: ExecutionTarget;
  },
): Promise<ProjectRow> {
  // Validate before storing so a broken config fails at `project add`, not inside a worker.
  parseCommands(p.commands);
  parsePolicy(p.policy);
  const { rows } = await db.query<ProjectRow>(
    `INSERT INTO projects (slug, name, repo_url, default_branch, commands_json, policy_json, execution_target)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      p.slug,
      p.name,
      p.repoUrl,
      p.defaultBranch,
      p.commands ?? {},
      p.policy ?? {},
      p.executionTarget ?? 'local',
    ],
  );
  return rows[0] as ProjectRow;
}

export async function findProject(db: Db, idOrSlug: string): Promise<ProjectRow | null> {
  const { rows } = await db.query<ProjectRow>('SELECT * FROM projects WHERE id::text = $1 OR slug = $1', [
    idOrSlug,
  ]);
  return rows[0] ?? null;
}

export async function listProjects(db: Db): Promise<ProjectRow[]> {
  const { rows } = await db.query<ProjectRow>('SELECT * FROM projects ORDER BY slug');
  return rows;
}

/** Parses commands and policy; throws a ZodError when the stored JSON is invalid. */
export function hydrateProject(row: ProjectRow): Project {
  return { ...row, commands: parseCommands(row.commands_json), policy: parsePolicy(row.policy_json) };
}

/** UI editor: commands and policy are validated like at `project add`, then stored as given. */
export async function updateProject(
  db: Db,
  id: string,
  p: { commands: unknown; policy: unknown },
): Promise<ProjectRow> {
  parseCommands(p.commands);
  parsePolicy(p.policy);
  const { rows } = await db.query<ProjectRow>(
    'UPDATE projects SET commands_json = $2, policy_json = $3, updated_at = now() WHERE id = $1 RETURNING *',
    [id, JSON.stringify(p.commands ?? {}), JSON.stringify(p.policy ?? {})],
  );
  if (!rows[0]) throw new Error('project not found');
  return rows[0];
}

export type ProjectStatus = {
  id: string;
  slug: string;
  name: string;
  active: number;
  waiting: number;
  escalated: number;
  outbox_pending: number;
  outbox_failed: number;
  suggestions: number;
};

/** Cockpit tiles: work in progress, waiting for a human (approval or an open PR), escalations, outbox. */
export async function projectStatus(db: Db): Promise<ProjectStatus[]> {
  const { rows } = await db.query<ProjectStatus>(
    `SELECT p.id, p.slug, p.name,
            (SELECT count(*)::int FROM execution_packages e WHERE e.project_id = p.id
               AND e.state NOT IN ('COMPLETED', 'CANCELLED', 'ESCALATED', 'AWAITING_HUMAN_APPROVAL')) AS active,
            (SELECT count(*)::int FROM execution_packages e WHERE e.project_id = p.id
               AND e.state = 'AWAITING_HUMAN_APPROVAL') AS waiting,
            (SELECT count(*)::int FROM execution_packages e WHERE e.project_id = p.id
               AND e.state = 'ESCALATED') AS escalated,
            (SELECT count(*)::int FROM egress_outbox o WHERE o.project_id = p.id
               AND o.status IN ('PENDING', 'PROCESSING')) AS outbox_pending,
            (SELECT count(*)::int FROM egress_outbox o WHERE o.project_id = p.id AND o.status = 'FAILED') AS outbox_failed,
            (SELECT count(*)::int FROM grouping_suggestions g WHERE g.project_id = p.id
               AND g.status = 'PENDING') AS suggestions
       FROM projects p ORDER BY p.slug`,
  );
  return rows;
}

/** UI: a hidden project leaves the control room; workers claim nothing of it and ingest skips it. */
export async function setProjectActive(db: Db, id: string, active: boolean): Promise<void> {
  await db.query('UPDATE projects SET is_active = $2, updated_at = now() WHERE id = $1', [id, active]);
}

/**
 * UI: deletes the project with its sources, tasks and history (ON DELETE CASCADE). Refused while a
 * task is still open, so no worker loses its package mid-step. Worktrees go with housekeeping;
 * artifacts and the bare repo stay (doc 10 §18).
 */
export async function deleteProject(db: Db, id: string): Promise<void> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM execution_packages
      WHERE project_id = $1 AND state <> ALL($2::text[])`,
    [id, TERMINAL_STATES],
  );
  const n = rows[0]?.n ?? 0;
  if (n > 0) throw new HumanActionError(`project still has ${n} open task(s); finish or cancel them first`);
  await db.query('DELETE FROM projects WHERE id = $1', [id]);
}
