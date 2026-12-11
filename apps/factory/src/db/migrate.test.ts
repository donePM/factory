import { PACKAGE_STATES, WORKER_STATES } from '@factory/core';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '../../test/helpers/db.ts';
import { migrate } from './migrate.ts';

describe('migrations', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let pool: pg.Pool;
  let projectId: string;

  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
    pool = db.pool;
    expect(await migrate(pool)).toEqual([
      '0001_initial_schema.sql',
      '0002_slice1_hardening.sql',
      '0003_slice3.sql',
      '0004_slice4.sql',
      '0005_slice6.sql',
      '0006_macos_target.sql',
      '0007_slice_brief.sql',
      '0008_pause.sql',
      '0009_multi_deps.sql',
    ]);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO projects (slug, name, repo_url) VALUES ('p', 'P', 'file:///x') RETURNING id`,
    );
    projectId = rows[0]?.id ?? '';
  });
  afterAll(() => db.drop());

  it('is idempotent', async () => {
    expect(await migrate(pool)).toEqual([]);
  });

  it('indexes every worker state as claimable', async () => {
    const { rows } = await pool.query<{ def: string }>(
      `SELECT pg_get_indexdef('idx_packages_claimable'::regclass) AS def`,
    );
    for (const state of WORKER_STATES) expect(rows[0]?.def).toContain(`'${state}'`);
  });

  it('accepts exactly the states the core knows', async () => {
    for (const state of PACKAGE_STATES) {
      await pool.query(
        `INSERT INTO execution_packages (project_id, loop_type, title, state) VALUES ($1, 'SMALL_TASK', 't', $2)`,
        [projectId, state],
      );
    }
    await expect(
      pool.query(
        `INSERT INTO execution_packages (project_id, loop_type, title, state) VALUES ($1, 'SMALL_TASK', 't', 'DONE')`,
        [projectId],
      ),
    ).rejects.toThrow(/execution_packages_state_check/);
  });

  it('rejects unknown loop types and half-set leases', async () => {
    await expect(
      pool.query(`INSERT INTO execution_packages (project_id, loop_type, title) VALUES ($1, 'BIG', 't')`, [
        projectId,
      ]),
    ).rejects.toThrow(/loop_type_check/);
    await expect(
      pool.query(
        `INSERT INTO execution_packages (project_id, loop_type, title, lease_owner) VALUES ($1, 'SMALL_TASK', 't', 'w1')`,
        [projectId],
      ),
    ).rejects.toThrow(/lease_check/);
  });

  it('keeps manual work items unique although ingest_source_id is NULL', async () => {
    const insert = () =>
      pool.query(
        `INSERT INTO work_items (project_id, external_id, item_kind, title, content_hash)
         VALUES ($1, 'manual-1', 'task', 't', 'h')`,
        [projectId],
      );
    await insert();
    await expect(insert()).rejects.toThrow(/work_items_source_external_key/);
  });

  it('maintains updated_at', async () => {
    const before = await pool.query<{ updated_at: Date }>('SELECT updated_at FROM projects WHERE id = $1', [
      projectId,
    ]);
    await pool.query(`UPDATE projects SET name = 'Q' WHERE id = $1`, [projectId]);
    const after = await pool.query<{ updated_at: Date }>('SELECT updated_at FROM projects WHERE id = $1', [
      projectId,
    ]);
    expect(after.rows[0]?.updated_at.getTime()).toBeGreaterThan(before.rows[0]?.updated_at.getTime() ?? 0);
  });
});
