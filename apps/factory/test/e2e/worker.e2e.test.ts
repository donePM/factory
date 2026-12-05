import { existsSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { approvePackage, retryPackage } from '../../src/cli/actions.ts';
import { getPackage, listTransitions } from '../../src/db/packages.ts';
import { git } from '../../src/git/exec.ts';
import { runOnce } from '../../src/worker/run.ts';
import { createTestDb } from '../helpers/db.ts';
import {
  addItem,
  drain,
  fileBlock,
  reasons,
  runUntil,
  setupProject,
  stateOf,
  workerDeps,
} from './harness.ts';

describe('worker e2e (fake runner, real Postgres, file:// remote)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let pool: pg.Pool;
  let env: Awaited<ReturnType<typeof setupProject>>;

  beforeAll(async () => {
    db = await createTestDb();
    pool = db.pool;
  });
  afterAll(() => db.drop());
  afterEach(() => env?.cleanup());

  const factoryCommits = async (branch = 'main') =>
    (await git(env.remote.remote, ['log', '--format=%s', branch])).stdout
      .split('\n')
      .filter((s) => s.startsWith('factory('));

  it('1: implements, verifies and fast-forwards the target', async () => {
    env = await setupProject(pool, { commands: { test: 'test -f src/new.txt' } });
    const pkg = await addItem(pool, env.project, 'Add file', fileBlock('src/new.txt', 'hello\n'));
    await drain(workerDeps(pool, env.dataDir));

    const done = await getPackage(pool, pkg.id);
    expect(done?.state).toBe('COMPLETED');
    expect(await reasons(pool, pkg.id)).toEqual([
      'CREATED',
      'CLAIMED_FROM_READY',
      'AGENT_DONE',
      'VERIFY_PASSED',
      'LOCK_ACQUIRED',
      'MERGED',
    ]);
    expect(await env.remote.show('main', 'src/new.txt')).toBe('hello');
    expect(await env.remote.head(done?.branch_name as string)).toBe(await env.remote.head('main'));
    expect(existsSync(done?.worktree_path as string)).toBe(false);
  });

  it('2: re-loops with the failing log after a verify failure', async () => {
    env = await setupProject(pool, { commands: { test: 'grep -q fixed src/app.txt' } });
    const deps = workerDeps(pool, env.dataDir, (input) => ({
      files: { 'src/app.txt': input.attempt === 1 ? 'broken\n' : 'fixed\n' },
    }));
    const pkg = await addItem(pool, env.project, 'Fix app');
    await drain(deps);

    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(deps.runner.calls).toHaveLength(2);
    expect(deps.runner.calls[1]?.reloop).toMatchObject({ reason_code: 'VERIFY_FAILED' });
    expect(deps.runner.calls[1]?.reloop?.log_tail).toContain('grep -q fixed');
    expect((await getPackage(pool, pkg.id))?.attempt_counters_json).toMatchObject({
      implement: 2,
      verify: 1,
    });
    expect(await env.remote.show('main', 'src/app.txt')).toBe('fixed');
  });

  it('3: resolves a rebase conflict with the conflict context', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(pool, env.dataDir, async (input) => {
      if (input.attempt === 1) {
        // A human changes the same line while the package is being built.
        await env.remote.pushCommit({ 'src/app.txt': 'theirs\n' }, 'human edit');
        return { files: { 'src/app.txt': 'ours\n' } };
      }
      return { files: { 'src/app.txt': 'merged\n' } };
    });
    const pkg = await addItem(pool, env.project, 'Change app');
    await drain(deps);

    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    const second = deps.runner.calls[1];
    expect(second?.reloop).toMatchObject({
      reason_code: 'REBASE_CONFLICT',
      conflicted_files: ['src/app.txt'],
    });
    expect(second?.reloop?.conflict_diff).toContain('<<<<<<<');
    const conflict = (await listTransitions(pool, pkg.id)).find((t) => t.reason_code === 'REBASE_CONFLICT');
    expect(conflict?.context_payload_json).toMatchObject({ conflicted_files: ['src/app.txt'] });
    expect(await env.remote.show('main', 'src/app.txt')).toBe('merged');
    const log = (await git(env.remote.remote, ['log', '--format=%s', 'main'])).stdout;
    expect(log).toContain('human edit');
    expect(await factoryCommits()).toHaveLength(1);
  });

  it('4: escalates with context and keeps the worktree when the budget runs out; retry resumes', async () => {
    env = await setupProject(pool);
    let works = false;
    const deps = workerDeps(pool, env.dataDir, () =>
      works ? { files: { 'src/app.txt': 'done\n' } } : { fail: 'model refused' },
    );
    const pkg = await addItem(pool, env.project, 'Impossible');
    await drain(deps);

    const p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('ESCALATED');
    expect(deps.runner.calls).toHaveLength(3);
    expect(p?.escalation_context_json).toMatchObject({
      budget: 'implement',
      last: { reason_code: 'AGENT_FAILED', summary: 'model refused' },
    });
    expect(existsSync(p?.worktree_path as string)).toBe(true);
    expect(p?.lease_owner).toBeNull();

    works = true;
    expect((await retryPackage(pool, pkg.id, 'cli:test', 'try a smaller change')).state).toBe('IMPLEMENTING');
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(deps.runner.calls[3]?.reloop).toMatchObject({
      reason_code: 'HUMAN_RETRY',
      summary: 'try a smaller change',
    });
    expect(deps.runner.calls[3]?.attempt).toBe(1);
  });

  it('5: waits for approval on protected paths, then merges', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(pool, env.dataDir);
    const before = await env.remote.head('main');
    const pkg = await addItem(
      pool,
      env.project,
      'Migration',
      fileBlock('database/migrations/001.sql', 'select 1;\n'),
    );
    await drain(deps);

    let p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('AWAITING_HUMAN_APPROVAL');
    expect(await env.remote.head('main')).toBe(before);
    expect(await env.remote.head(p?.branch_name as string)).not.toBeNull();
    expect((await listTransitions(pool, pkg.id)).at(-1)?.context_payload_json).toMatchObject({
      reason: 'protected_paths',
      paths: ['database/migrations/001.sql'],
    });

    await approvePackage(pool, pkg.id.slice(0, 8), 'cli:test');
    await drain(deps);
    p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('COMPLETED');
    expect(p?.approved_by).toBe('cli:test');
    expect(await env.remote.show('main', 'database/migrations/001.sql')).toBe('select 1;');
  });

  it('6: a second worker takes over an expired lease without a duplicate commit', async () => {
    env = await setupProject(pool);
    let slowCalls = 0;
    // Worker A hangs inside the agent and never heartbeats (crashed process).
    const a = workerDeps(
      pool,
      env.dataDir,
      () => {
        slowCalls++;
        return { files: { 'src/app.txt': 'from A\n' }, delayMs: 1500 };
      },
      { workerId: 'A', heartbeatSeconds: 3600 },
    );
    const b = workerDeps(pool, env.dataDir, () => ({ files: { 'src/app.txt': 'from B\n' } }), {
      workerId: 'B',
    });
    const pkg = await addItem(pool, env.project, 'Takeover');

    const runA = runOnce(a, new AbortController().signal);
    while (slowCalls === 0) await new Promise((r) => setTimeout(r, 20));
    await pool.query(
      `UPDATE execution_packages SET lease_expires_at = now() - interval '1 second' WHERE id = $1`,
      [pkg.id],
    );
    await drain(b);
    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    await runA; // A wakes up and loses every write

    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(await env.remote.show('main', 'src/app.txt')).toBe('from B');
    expect(await factoryCommits()).toHaveLength(1);
    const rows = await listTransitions(pool, pkg.id);
    expect(rows.filter((t) => t.reason_code === 'AGENT_DONE').map((t) => t.actor)).toEqual(['B']);
    expect(rows.some((t) => t.actor === 'A' && t.reason_code !== 'CLAIMED_FROM_READY')).toBe(false);
  });

  it('7: two workers run two packages and the branch lock serialises integration', async () => {
    env = await setupProject(pool, { commands: { test: 'true' } });
    const files = (n: string) => fileBlock(`${n}/file.txt`, `${n}\n`);
    const p1 = await addItem(pool, env.project, 'one', files('a'), ['a/**']);
    const p2 = await addItem(pool, env.project, 'two', files('b'), ['b/**']);
    const w1 = workerDeps(pool, env.dataDir, undefined, { workerId: 'w1' });
    const w2 = workerDeps(pool, env.dataDir, undefined, { workerId: 'w2' });
    const settled = async () =>
      (await stateOf(pool, p1.id)) === 'COMPLETED' && (await stateOf(pool, p2.id)) === 'COMPLETED';
    await Promise.all([runUntil(w1, settled), runUntil(w2, settled)]);

    expect(await env.remote.show('main', 'a/file.txt')).toBe('a');
    expect(await env.remote.show('main', 'b/file.txt')).toBe('b');
    expect(await factoryCommits()).toHaveLength(2);
    // Integration windows (lock acquired → merged) must not overlap.
    const window = async (id: string) => {
      const rows = await listTransitions(pool, id);
      const from = rows.findLast((t) => t.reason_code === 'LOCK_ACQUIRED')?.created_at.getTime() ?? 0;
      const to = rows.find((t) => t.reason_code === 'MERGED')?.created_at.getTime() ?? 0;
      return [from, to] as const;
    };
    const [[s1, e1], [s2, e2]] = [await window(p1.id), await window(p2.id)];
    expect(e1 <= s2 || e2 <= s1).toBe(true);
  });
});
