import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../test/helpers/db.ts';
import { findProject } from '../db/projects.ts';
import { git } from '../git/exec.ts';
import { initProject } from './init.ts';

const prd = `# PRD Notes\n\nEine SwiftUI-App für macOS.\n\n## Phase 0: Spikes\n- A\n\n## v1: Features\n### Editor\n- B\n### Export\n- C\n`;

describe('project init', () => {
  let db: TestDb;
  let root: string;
  beforeAll(async () => {
    db = await createTestDb();
    root = await mkdtemp(join(tmpdir(), 'factory-init-'));
  });
  afterAll(async () => {
    await db.drop();
    await rm(root, { recursive: true, force: true });
  });

  it('turns a folder with PRD and mockups into a factory project with one item per phase', async () => {
    const dir = join(root, 'notes');
    const remote = join(root, 'notes.git');
    await mkdir(join(dir, 'docs', 'mockups'), { recursive: true });
    await writeFile(join(dir, 'docs', 'prd.md'), prd);
    await writeFile(join(dir, 'docs', 'mockups', 'main.png'), 'png');
    await git(root, ['init', '-q', '--bare', remote]);
    await git(root, ['init', '-q', '-b', 'main', dir]);
    for (const [k, v] of [
      ['user.name', 'T'],
      ['user.email', 't@x'],
      ['commit.gpgsign', 'false'],
    ])
      await git(dir, ['config', k as string, v as string]);
    await git(dir, ['remote', 'add', 'origin', remote]);

    const asked: string[] = [];
    const answers: Record<string, string> = { toolchain: 'j', verify: 'n' };
    await initProject(db.pool, dir, {
      ask: async (id, _q, def) => {
        asked.push(id);
        return answers[id] ?? def;
      },
      log: () => {},
    });

    expect(asked).toEqual(
      expect.arrayContaining([
        'prd',
        'name',
        'slug',
        'stack',
        'skeleton',
        'commit',
        'push',
        'target',
        'items',
      ]),
    );
    expect(await readFile(join(dir, 'Package.swift'), 'utf8')).toContain('name: "Notes"');
    expect(existsSync(join(dir, 'Tests', 'NotesTests', 'NotesCoreTests.swift'))).toBe(true);
    expect((await git(remote, ['log', '--oneline', 'main'])).stdout).toContain('chore: Factory-Setup');

    const proj = await findProject(db.pool, 'notes');
    expect(proj).toMatchObject({ execution_target: 'macos', repo_url: remote, default_branch: 'main' });
    expect(proj?.commands_json).toMatchObject({ test: 'scripts/test.sh --disable-sandbox' });
    const { rows } = await db.pool.query<{ title: string; body: string; depends: boolean }>(
      `SELECT p.title, wi.body_markdown AS body, cardinality(p.depends_on_package_ids) > 0 AS depends
         FROM execution_packages p
         JOIN package_work_items pw ON pw.package_id = p.id
         JOIN work_items wi ON wi.id = pw.work_item_id
        WHERE p.project_id = $1 ORDER BY p.created_at`,
      [proj?.id],
    );
    expect(rows.map((r) => r.title)).toEqual([
      'Phase 0: Spikes',
      'v1: Features – Editor',
      'v1: Features – Export',
    ]);
    expect(rows.map((r) => r.depends)).toEqual([false, true, true]);
    expect(rows[1]?.body).toContain('docs/mockups/main.png');

    // A second run changes nothing and creates no duplicates.
    await expect(
      initProject(db.pool, dir, { ask: async (id, _q, def) => answers[id] ?? def, log: () => {} }),
    ).rejects.toThrow(/schon/);
  });
});
