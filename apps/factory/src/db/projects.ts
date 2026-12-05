import { type Commands, type Policy, parseCommands, parsePolicy } from '@factory/core';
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
  },
): Promise<ProjectRow> {
  // Validate before storing so a broken config fails at `project add`, not inside a worker.
  parseCommands(p.commands);
  parsePolicy(p.policy);
  const { rows } = await db.query<ProjectRow>(
    `INSERT INTO projects (slug, name, repo_url, default_branch, commands_json, policy_json)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [p.slug, p.name, p.repoUrl, p.defaultBranch, p.commands ?? {}, p.policy ?? {}],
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
