import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '../../test/helpers/db.ts';
import { HumanActionError, humanTransition } from './packages.ts';
import { deleteProject, findProject, insertProject, setProjectActive } from './projects.ts';
import { createManualItem } from './work-items.ts';

describe('project hide and delete', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    db = await createTestDb();
  });
  afterAll(() => db.drop());

  const make = (slug: string) =>
    insertProject(db.pool, {
      slug,
      name: slug,
      repoUrl: `file:///r/${slug}.git`,
      defaultBranch: 'main',
      commands: {},
      policy: {},
    });

  it('hides and shows a project', async () => {
    const p = await make('hide');
    await setProjectActive(db.pool, p.id, false);
    expect((await findProject(db.pool, 'hide'))?.is_active).toBe(false);
    await setProjectActive(db.pool, p.id, true);
    expect((await findProject(db.pool, 'hide'))?.is_active).toBe(true);
  });

  it('refuses to delete while a task is open, then deletes with its tasks', async () => {
    const p = await make('del');
    const { pkg } = await createManualItem(db.pool, p, { title: 't', body: 'b', scopeHints: [] });
    await expect(deleteProject(db.pool, p.id)).rejects.toBeInstanceOf(HumanActionError);
    await humanTransition(db.pool, {
      packageId: pkg.id,
      from: ['READY'],
      to: 'CANCELLED',
      actor: 'test',
      reasonCode: 'HUMAN_CANCELLED',
      summary: 'x',
    });
    await deleteProject(db.pool, p.id);
    expect(await findProject(db.pool, 'del')).toBeNull();
    const { rows } = await db.pool.query('SELECT 1 FROM execution_packages WHERE id = $1', [pkg.id]);
    expect(rows).toHaveLength(0);
  });
});
