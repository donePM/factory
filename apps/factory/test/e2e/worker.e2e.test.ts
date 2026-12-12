import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReviewerOutput, SecurityOutput } from '@factory/core';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  approvePackage,
  cancelPackage,
  markMerged,
  mergePackage,
  rescopePackage,
  resetPackage,
  resumeAfterFix,
  retryPackage,
  splitPackage,
} from '../../src/cli/actions.ts';
import { setPause } from '../../src/db/control.ts';
import { enqueue, listOutbox } from '../../src/db/outbox.ts';
import { getPackage, listTransitions } from '../../src/db/packages.ts';
import { listReviews } from '../../src/db/reviews.ts';
import { createManualItem } from '../../src/db/work-items.ts';
import { dispatchOnce } from '../../src/egress/dispatch.ts';
import { git } from '../../src/git/exec.ts';
import { mergedOutsideOnce } from '../../src/ingest/merged.ts';
import { housekeepOnce } from '../../src/worker/housekeeping.ts';
import { barePath, worktreePath } from '../../src/worker/paths.ts';
import { backgroundTick, runOnce } from '../../src/worker/run.ts';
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

const GREEN = { check_runs: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' }] };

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
    const deps = workerDeps(pool, env.dataDir);
    await drain(deps);

    const done = await getPackage(pool, pkg.id);
    expect(done?.state).toBe('COMPLETED');
    expect(await reasons(pool, pkg.id)).toEqual([
      'CREATED',
      'CLAIMED_FROM_READY',
      'AGENT_DONE',
      'VERIFY_PASSED',
      'SECURITY_PASSED',
      'REVIEW_PASSED',
      'LOCK_ACQUIRED',
      'MERGED',
    ]);
    expect(deps.runner.reviewerCalls.map((c) => c.kind)).toEqual(['CODE_ARCH']);
    expect(await env.remote.show('main', 'src/new.txt')).toBe('hello');
    // Merged without a PR: the factory deletes its branch itself.
    expect(await env.remote.head(done?.branch_name as string)).toBeNull();
    expect(existsSync(done?.worktree_path as string)).toBe(false);
  });

  it('1b: a paused factory claims nothing until it is resumed', async () => {
    env = await setupProject(pool, { commands: { test: 'test -f src/new.txt' } });
    const pkg = await addItem(pool, env.project, 'Add file', fileBlock('src/new.txt', 'hello\n'));
    const deps = workerDeps(pool, env.dataDir);
    await setPause(pool, 'ui:tester');
    try {
      expect(await runOnce(deps, new AbortController().signal)).toBe(false);
      expect(await stateOf(pool, pkg.id)).toBe('READY');
    } finally {
      await setPause(pool, null);
    }
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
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

  it('2b: checks the branch again when the agent changes nothing after a flaky check', async () => {
    const flag = join(await mkdtemp(join(tmpdir(), 'flaky-')), 'ran');
    env = await setupProject(pool, { commands: { test: `test -f ${flag} || { touch ${flag}; exit 1; }` } });
    const deps = workerDeps(pool, env.dataDir, (input) => ({
      files: input.attempt === 1 ? { 'src/app.txt': 'done\n' } : {},
    }));
    const pkg = await addItem(pool, env.project, 'Change app');
    await drain(deps);

    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(deps.runner.calls).toHaveLength(2);
    const t = (await listTransitions(pool, pkg.id)).find((x) => x.reason_code === 'NO_CHANGES');
    expect(t?.to_state).toBe('VERIFYING_LOCAL');
    expect(await env.remote.show('main', 'src/app.txt')).toBe('done');
  });

  it('2c: escalates at once when the agent changes nothing and the same check fails again', async () => {
    env = await setupProject(pool, { commands: { test: 'exit 1' } });
    const deps = workerDeps(pool, env.dataDir, (input) => ({
      files: input.attempt === 1 ? { 'src/app.txt': 'done\n' } : {},
    }));
    const pkg = await addItem(pool, env.project, 'Change app');
    await drain(deps);

    expect(await stateOf(pool, pkg.id)).toBe('ESCALATED');
    expect(deps.runner.calls).toHaveLength(2);
    expect((await listTransitions(pool, pkg.id)).at(-1)?.reason_code).toBe('VERIFY_FAILED_UNCHANGED');
  });

  it('2d: runs the setup command before the agent, so it finds the dependencies', async () => {
    const flag = join(await mkdtemp(join(tmpdir(), 'deps-')), 'ready');
    env = await setupProject(pool, { commands: { setup: `touch ${flag}`, test: 'test -f src/app.txt' } });
    const seen: boolean[] = [];
    const deps = workerDeps(pool, env.dataDir, () => {
      seen.push(existsSync(flag));
      return { files: { 'src/app.txt': 'done\n' } };
    });
    await addItem(pool, env.project, 'Change app');
    await drain(deps);

    expect(seen).toEqual([true]);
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

  it('4b: "just merge" takes an escalated package straight to integration', async () => {
    env = await setupProject(pool);
    let green = false;
    const stub: typeof fetch = async (url) =>
      String(url).includes('/check-runs?')
        ? Response.json(
            green
              ? GREEN
              : { check_runs: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'failure' }] },
          )
        : Response.json({});
    const deps = {
      ...workerDeps(pool, env.dataDir, () => ({ files: { 'src/app.txt': 'done\n' } })),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(pool, env.project, 'Red CI');
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('ESCALATED');
    const coderRuns = deps.runner.calls.length;

    green = true;
    expect((await mergePackage(pool, pkg.id, 'cli:test')).state).toBe('AWAITING_INTEGRATION');
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(deps.runner.calls).toHaveLength(coderRuns);
    expect(await env.remote.show('main', 'src/app.txt')).toBe('done');
  });

  it('4c: a cancelled package merged by hand can be marked done, so its dependent starts', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(pool, env.dataDir);
    const first = await addItem(pool, env.project, 'First', fileBlock('src/a.txt', 'a\n'));
    const next = await addItem(pool, env.project, 'Next', fileBlock('src/b.txt', 'b\n'));
    await pool.query('UPDATE execution_packages SET depends_on_package_ids = $1 WHERE id = $2', [
      [first.id],
      next.id,
    ]);
    await cancelPackage(pool, first.id, 'cli:test');
    await drain(deps);
    expect(await stateOf(pool, next.id)).toBe('READY');

    expect((await markMerged(pool, first.id, 'cli:test')).state).toBe('COMPLETED');
    await drain(deps);
    expect(await stateOf(pool, next.id)).toBe('COMPLETED');
    await expect(markMerged(pool, next.id, 'cli:test')).rejects.toThrow(/expected one of/);
  });

  it('4d: a PR merged on GitHub completes its package, an open one stays', async () => {
    env = await setupProject(pool);
    const stub: typeof fetch = async (url) =>
      Response.json({
        number: 1,
        html_url: String(url),
        state: String(url).endsWith('/3') ? 'closed' : 'open',
        merged: String(url).endsWith('/3'),
      });
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const merged = await addItem(pool, env.project, 'Merged', fileBlock('src/a.txt', 'a\n'));
    const open = await addItem(pool, env.project, 'Open', fileBlock('src/b.txt', 'b\n'));
    await pool.query('UPDATE execution_packages SET pr_number = 3 WHERE id = $1', [merged.id]);
    await pool.query('UPDATE execution_packages SET pr_number = 4 WHERE id = $1', [open.id]);
    // Cancelled long ago: no longer asked about, or the poll grows with every cancelled PR.
    const old = await addItem(pool, env.project, 'Old', fileBlock('src/c.txt', 'c\n'));
    await pool.query('UPDATE execution_packages SET pr_number = 3 WHERE id = $1', [old.id]);
    await cancelPackage(pool, old.id, 'cli:test');
    await pool.query(
      `UPDATE state_transitions SET created_at = now() - interval '8 days' WHERE package_id = $1`,
      [old.id],
    );

    expect(await mergedOutsideOnce(deps)).toEqual([merged.id]);
    expect(await stateOf(pool, old.id)).toBe('CANCELLED');
    expect(await stateOf(pool, merged.id)).toBe('COMPLETED');
    expect(await stateOf(pool, open.id)).toBe('READY');
    expect(await reasons(pool, merged.id)).toContain('HUMAN_MERGED_OUTSIDE');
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

    // The human approves hours later: the wait is not the coder's time, no PACKAGE_TIMEOUT.
    await pool.query("UPDATE execution_packages SET started_at = now() - interval '2 hours'");
    await approvePackage(pool, pkg.id.slice(0, 8), 'cli:test');
    await drain(deps);
    p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('COMPLETED');
    expect(p?.approved_by).toBe('cli:test');
    expect(await env.remote.show('main', 'database/migrations/001.sql')).toBe('select 1;');
  });

  it('5b: an approval covers only the code the human saw: after a red CI the new round waits again', async () => {
    env = await setupProject(pool);
    let first: string | undefined;
    const stub: typeof fetch = async (url) => {
      const sha = /commits\/(\w+)\/check-runs/.exec(String(url))?.[1];
      if (!sha) return Response.json({});
      first ??= sha;
      return Response.json(
        sha === first
          ? { check_runs: [{ id: 1, name: 'ci', status: 'completed', conclusion: 'failure' }] }
          : GREEN,
      );
    };
    const deps = {
      ...workerDeps(pool, env.dataDir, (input) => ({
        files: { 'database/migrations/001.sql': `select ${input.attempt};\n` },
      })),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(pool, env.project, 'Migration');
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('AWAITING_HUMAN_APPROVAL');

    await approvePackage(pool, pkg.id, 'cli:test');
    await drain(deps);
    const p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('AWAITING_HUMAN_APPROVAL');
    expect(p?.approved_at).toBeNull();
    expect(await reasons(pool, pkg.id)).toContain('CI_FAILED');
    // Its OPEN_PR must not reach the dispatch of a later test.
    await pool.query('DELETE FROM egress_outbox WHERE package_id = $1', [pkg.id]);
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
    const ids = [p1.id, p2.id];
    await Promise.all([runUntil(w1, settled, ids), runUntil(w2, settled, ids)]);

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

  const high = {
    severity: 'HIGH',
    file: 'src/app.txt',
    line: 1,
    category: 'injection',
    fix_hint: 'escape it',
  } as const;
  const medium = { ...high, severity: 'MEDIUM' } as const;
  const failing: SecurityOutput = { decision: 'FAIL', findings: [high] };
  const passing: SecurityOutput = { decision: 'PASS', findings: [] };

  it('8: re-loops with the blocking findings after a security failure, then completes', async () => {
    env = await setupProject(pool);
    let reviews = 0;
    const deps = workerDeps(
      pool,
      env.dataDir,
      (input) => ({ files: { 'src/app.txt': input.attempt === 1 ? 'unsafe\n' : 'safe\n' } }),
      {},
      () => (reviews++ === 0 ? failing : passing),
    );
    const pkg = await addItem(pool, env.project, 'Secure app');
    await drain(deps);

    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(deps.runner.calls[1]?.reloop).toMatchObject({ reason_code: 'SECURITY_FAILED', findings: [high] });
    expect(deps.runner.securityCalls[0]?.diff).toContain('+unsafe');
    // The second security run sees what the first one sent back.
    expect(deps.runner.securityCalls.map((c) => c.earlier)).toEqual([[], [high]]);
    const sec = (await listReviews(pool, pkg.id)).filter((r) => r.reviewer_type === 'SECURITY');
    expect(sec.map((r) => [r.review_round, r.status])).toEqual([
      [1, 'CHANGES_REQUESTED'],
      [2, 'PASSED'],
    ]);
    expect((await getPackage(pool, pkg.id))?.attempt_counters_json).toMatchObject({
      implement: 2,
      security: 1,
    });
    expect(await env.remote.show('main', 'src/app.txt')).toBe('safe');
  });

  it('9: escalates on the second security rejection', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(
      pool,
      env.dataDir,
      (input) => ({ files: { 'src/app.txt': `try ${input.attempt}\n` } }),
      {},
      () => failing,
    );
    const pkg = await addItem(pool, env.project, 'Never secure');
    await drain(deps);

    const p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('ESCALATED');
    expect(p?.escalation_context_json).toMatchObject({
      budget: 'security',
      last: { reason_code: 'SECURITY_FAILED', findings: [high] },
    });
    expect(deps.runner.securityCalls).toHaveLength(2);
  });

  it('10: standard strictness passes with only MEDIUM findings, strict (default) does not', async () => {
    env = await setupProject(pool, { policy: { gates: { security_strictness: 'standard' } } });
    const deps = workerDeps(pool, env.dataDir, undefined, {}, () => ({
      decision: 'FAIL',
      findings: [medium],
    }));
    const pkg = await addItem(pool, env.project, 'Medium', fileBlock('src/m.txt', 'm\n'));
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect((await listReviews(pool, pkg.id))[0]).toMatchObject({ status: 'PASSED', findings_json: [medium] });
    await env.cleanup();

    env = await setupProject(pool);
    const strict = workerDeps(pool, env.dataDir, undefined, {}, () => ({
      decision: 'PASS',
      findings: [medium],
    }));
    const s = await addItem(pool, env.project, 'Medium strict', fileBlock('src/m.txt', 'm\n'));
    await drain(strict);
    expect(await stateOf(pool, s.id)).toBe('ESCALATED');
  });

  it('11: asks a human when the PR exceeds the size guardrails', async () => {
    env = await setupProject(pool);
    const body = Array.from({ length: 9 }, (_, i) => fileBlock(`src/f${i}.txt`, `${i}\n`)).join('\n');
    const pkg = await addItem(pool, env.project, 'Too large', body);
    await drain(workerDeps(pool, env.dataDir));

    expect(await stateOf(pool, pkg.id)).toBe('AWAITING_HUMAN_APPROVAL');
    expect((await listTransitions(pool, pkg.id)).at(-1)?.context_payload_json).toMatchObject({
      reason: 'pr_too_large',
      files: 9,
    });
  });

  it('12: reset to READY starts from a fresh branch, reset to IMPLEMENTING keeps it', async () => {
    let secure = false;
    let firstRun = true;
    const script = () => ({ files: firstRun ? { 'src/old.txt': 'old\n' } : { 'src/new.txt': 'new\n' } });
    const security = () => (secure ? passing : failing);

    for (const to of ['READY', 'IMPLEMENTING'] as const) {
      env = await setupProject(pool);
      [secure, firstRun] = [false, true];
      const deps = workerDeps(pool, env.dataDir, script, {}, security);
      const pkg = await addItem(pool, env.project, `Reset ${to}`);
      await drain(deps);
      expect(await stateOf(pool, pkg.id)).toBe('ESCALATED');

      [secure, firstRun] = [true, false];
      const reset = await resetPackage(pool, pkg.id, 'cli:test', to, 'drop old.txt');
      expect(reset.state).toBe(to);
      expect(reset.escalation_context_json).toBeNull();
      await drain(deps);

      expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
      expect(await env.remote.show('main', 'src/new.txt')).toBe('new');
      const tree = (await git(env.remote.remote, ['ls-tree', '--name-only', 'main', 'src/'])).stdout;
      expect(tree.includes('src/old.txt')).toBe(to === 'IMPLEMENTING');
      if (to === 'IMPLEMENTING') {
        expect(deps.runner.calls.at(-1)?.reloop).toMatchObject({
          reason_code: 'HUMAN_RESET',
          summary: 'drop old.txt',
        });
      }
      await env.cleanup();
    }
  });

  const archFinding = { file: 'src/app.txt', description: 'name says nothing', fix_hint: 'rename' };
  const changes: ReviewerOutput = { decision: 'CHANGES_REQUESTED', findings: [archFinding] };

  it('13: re-loops with the CODE_ARCH findings, then completes', async () => {
    env = await setupProject(pool);
    let round = 0;
    const deps = workerDeps(
      pool,
      env.dataDir,
      (input) => ({ files: { 'src/app.txt': input.attempt === 1 ? 'x\n' : 'clear\n' } }),
      {},
      undefined,
      () => (round++ === 0 ? changes : { decision: 'PASSED', findings: [] }),
    );
    const pkg = await addItem(pool, env.project, 'Readable app');
    await drain(deps);

    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(deps.runner.calls[1]?.reloop).toMatchObject({
      reason_code: 'REVIEW_CHANGES_REQUESTED',
      findings: [{ reviewer: 'CODE_ARCH', ...archFinding }],
    });
    expect(deps.runner.reviewerCalls[0]?.input.diff).toContain('+x');
    const arch = (await listReviews(pool, pkg.id)).filter((r) => r.reviewer_type === 'CODE_ARCH');
    expect(arch.map((r) => [r.gate_phase, r.review_round, r.status])).toEqual([
      [2, 1, 'CHANGES_REQUESTED'],
      [2, 2, 'PASSED'],
    ]);
    // Security runs again on the changed code before the next domain review.
    expect(deps.runner.securityCalls).toHaveLength(2);
    expect((await getPackage(pool, pkg.id))?.attempt_counters_json).toMatchObject({
      implement: 2,
      review: 1,
    });
    expect(await env.remote.show('main', 'src/app.txt')).toBe('clear');
  });

  it('14: a UI file adds UX_A11Y with the a11y runtime report; other files only CODE_ARCH', async () => {
    env = await setupProject(pool, {
      commands: { a11y_runtime: 'echo "missing label on $(ls src)"; exit 3' },
    });
    const deps = workerDeps(pool, env.dataDir);
    const ui = await addItem(pool, env.project, 'Form', fileBlock('src/components/Form.tsx', 'export {}\n'));
    await drain(deps);

    expect(await stateOf(pool, ui.id)).toBe('COMPLETED');
    expect((await getPackage(pool, ui.id))?.ux_review_required).toBe(true);
    expect(deps.runner.reviewerCalls.map((c) => c.kind).sort()).toEqual(['CODE_ARCH', 'UX_A11Y']);
    const uxCall = deps.runner.reviewerCalls.find((c) => c.kind === 'UX_A11Y');
    expect(uxCall?.input.a11yReport).toContain('missing label on');
    expect(uxCall?.input.a11yReport).toContain('[exit 3]');
    expect(deps.runner.reviewerCalls.find((c) => c.kind === 'CODE_ARCH')?.input.a11yReport).toBeUndefined();
    const ux = (await listReviews(pool, ui.id)).find((r) => r.reviewer_type === 'UX_A11Y');
    expect(ux?.artifacts_json).toHaveProperty('a11y_path');

    const plain = await addItem(pool, env.project, 'Docs', fileBlock('docs/readme.txt', 'docs\n'));
    deps.runner.reviewerCalls.length = 0;
    await drain(deps);
    expect(await stateOf(pool, plain.id)).toBe('COMPLETED');
    expect(deps.runner.reviewerCalls.map((c) => c.kind)).toEqual(['CODE_ARCH']);
    expect((await getPackage(pool, plain.id))?.ux_review_required).toBe(false);
  });

  it('15: escalates on the second review rejection', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(
      pool,
      env.dataDir,
      (input) => ({ files: { 'src/app.txt': `try ${input.attempt}\n` } }),
      {},
      undefined,
      () => changes,
    );
    const pkg = await addItem(pool, env.project, 'Never clean');
    await drain(deps);

    const p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('ESCALATED');
    expect(p?.escalation_context_json).toMatchObject({
      budget: 'review',
      last: { reason_code: 'REVIEW_CHANGES_REQUESTED' },
    });
    expect(deps.runner.reviewerCalls).toHaveLength(2);
  });

  it('16: opens the PR through the outbox with rate-limit backoff, holds the PR limit, reports the merge, deletes the branch', async () => {
    // GitHub App mode: the token comes per repo from a function (installation token).
    const appToken = async (repo: string) => `inst-${repo}`;
    env = await setupProject(pool, { policy: { pr_and_integration: { max_open_factory_prs: 1 } } });
    const calls: { req: string; auth: string | null; body: string }[] = [];
    let posts = 0;
    // GitHub stub: the first PR request is rate limited, then PRs #7 and #8; #7 reads as merged.
    const stub: typeof fetch = async (url, init) => {
      const req = `${init?.method} ${String(url).replace('https://api.github.com', '')}`;
      calls.push({
        req,
        auth: new Headers(init?.headers).get('authorization'),
        body: String(init?.body ?? ''),
      });
      const pr = (n: number, extra = {}) => ({
        number: n,
        html_url: `https://github.com/o/r/pull/${n}`,
        ...extra,
      });
      if (req === 'POST /repos/o/r/pulls') {
        if (posts++ === 0) return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } });
        return Response.json(pr(5 + posts, { state: 'open' }), { status: 201 });
      }
      if (req.includes('/check-runs')) return Response.json(GREEN);
      if (req === 'GET /repos/o/r/pulls/7')
        return Response.json(
          pr(7, {
            state: 'closed',
            merged: true,
            head: { ref: 'factory/pkg-7', repo: { full_name: 'o/r' } },
          }),
        );
      if (req === 'POST /repos/o/r/issues/7/comments') return Response.json({}, { status: 201 });
      if (req === 'DELETE /repos/o/r/git/refs/heads/factory/pkg-7')
        return new Response(null, { status: 204 });
      return new Response('unexpected', { status: 404 });
    };
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: appToken, fetch: stub, repoOf: () => 'o/r' },
    };
    const outbox = async (pkgId: string, action: string) =>
      (await listOutbox(pool)).find((r) => r.package_id === pkgId && r.action_type === action);

    const first = await addItem(
      pool,
      env.project,
      'Migration 1',
      fileBlock('database/migrations/001.sql', 'a;\n'),
    );
    await drain(deps);
    expect(await stateOf(pool, first.id)).toBe('AWAITING_HUMAN_APPROVAL');
    const branch = (await getPackage(pool, first.id))?.branch_name;
    expect(await outbox(first.id, 'OPEN_PR')).toMatchObject({
      status: 'PENDING',
      payload_json: { repo: 'o/r', head: branch, base: 'main' },
    });

    // A second PR would exceed the limit: the package waits in READY (backpressure, decision 07).
    const second = await addItem(
      pool,
      env.project,
      'Migration 2',
      fileBlock('database/migrations/002.sql', 'b;\n'),
    );
    await drain(deps);
    expect(await stateOf(pool, second.id)).toBe('READY');
    expect(await reasons(pool, second.id)).toContain('PR_LIMIT_REACHED');
    expect(await outbox(second.id, 'OPEN_PR')).toBeUndefined();
    expect((await pool.query('SELECT 1 FROM branch_locks')).rowCount).toBe(0);

    expect(await dispatchOnce(deps)).toBe(0);
    expect(await outbox(first.id, 'OPEN_PR')).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect((await outbox(first.id, 'OPEN_PR'))?.last_error).toMatch(/429/);
    expect(await dispatchOnce(deps)).toBe(0); // not due before retry-after
    await pool.query('UPDATE egress_outbox SET next_retry_at = now() WHERE package_id = $1', [first.id]);
    expect(await dispatchOnce(deps)).toBe(1);
    expect(await getPackage(pool, first.id)).toMatchObject({
      pr_number: 7,
      pr_url: 'https://github.com/o/r/pull/7',
    });
    expect((await outbox(first.id, 'OPEN_PR'))?.status).toBe('SENT');

    await approvePackage(pool, first.id.slice(0, 8), 'cli:test');
    await runUntil(
      deps,
      async () =>
        (await stateOf(pool, first.id)) === 'COMPLETED' &&
        (await stateOf(pool, second.id)) === 'AWAITING_HUMAN_APPROVAL',
      [first.id, second.id],
    );
    const head = await env.remote.head('main');
    expect(await outbox(first.id, 'MERGE_PR')).toMatchObject({
      status: 'PENDING',
      payload_json: { repo: 'o/r', pr_number: 7, sha: head },
    });

    await backgroundTick(deps);
    expect((await outbox(first.id, 'MERGE_PR'))?.status).toBe('SENT');
    expect(await getPackage(pool, second.id)).toMatchObject({ pr_number: 8 });
    expect(calls.find((c) => c.req.endsWith('/comments'))?.body).toContain(head?.slice(0, 12));
    const reqs = calls.map((c) => c.req);
    expect(reqs.indexOf('DELETE /repos/o/r/git/refs/heads/factory/pkg-7')).toBeLessThan(
      reqs.lastIndexOf('POST /repos/o/r/issues/7/comments'),
    );
    expect(reqs).toContain('DELETE /repos/o/r/git/refs/heads/factory/pkg-7');
    expect(calls.every((c) => c.auth === 'Bearer inst-o/r')).toBe(true);
  });

  it('16b: drops OPEN_PR when the branch is already in the target (422 no commits)', async () => {
    env = await setupProject(pool);
    const stub: typeof fetch = async () =>
      Response.json(
        { message: 'Validation Failed', errors: [{ message: 'No commits between main and factory/x' }] },
        { status: 422 },
      );
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(
      pool,
      env.project,
      'Migration',
      fileBlock('database/migrations/001.sql', 'a;\n'),
    );
    await drain(deps);
    expect(await dispatchOnce(deps)).toBe(1);
    const row = (await listOutbox(pool)).find((r) => r.package_id === pkg.id && r.action_type === 'OPEN_PR');
    expect(row?.status).toBe('SENT');
    expect((await getPackage(pool, pkg.id))?.pr_number).toBeNull();
  });

  it('16c: a failed event holds back the later events of its package, in order', async () => {
    env = await setupProject(pool);
    const calls: string[] = [];
    let fail = true;
    const stub: typeof fetch = async (url, init) => {
      const req = `${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`;
      calls.push(req);
      if (req === 'POST /repos/o/r/pulls') {
        if (fail) return new Response('boom', { status: 500 });
        return Response.json(
          { number: 9, html_url: 'https://github.com/o/r/pull/9', state: 'open' },
          { status: 201 },
        );
      }
      return Response.json({}, { status: 201 });
    };
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(
      pool,
      env.project,
      'Migration',
      fileBlock('database/migrations/001.sql', 'a;\n'),
    );
    await drain(deps);
    const item = (
      await pool.query<{ work_item_id: string }>(
        'SELECT work_item_id FROM package_work_items WHERE package_id = $1',
        [pkg.id],
      )
    ).rows[0]?.work_item_id as string;
    await enqueue(pool, {
      projectId: env.project.id,
      packageId: pkg.id,
      workItemId: item,
      target: 'github',
      action: 'UPDATE_PR',
      key: `16c-${pkg.id}`,
      payload: { repo: 'o/r', pr_number: 9, comment: 'later' },
    });
    // Shares only the work item with the held comment: it waits behind it, in every tick.
    await enqueue(pool, {
      projectId: env.project.id,
      workItemId: item,
      target: 'github',
      action: 'UPDATE_PR',
      key: `16c-last-${pkg.id}`,
      payload: { repo: 'o/r', pr_number: 9, comment: 'last' },
    });

    expect(await dispatchOnce(deps)).toBe(0);
    expect(calls).toEqual(['POST /repos/o/r/pulls']);
    const update = (await listOutbox(pool)).find(
      (r) => r.package_id === pkg.id && r.action_type === 'UPDATE_PR',
    );
    expect(update).toMatchObject({ status: 'PENDING', attempts: 0 });
    expect(await dispatchOnce(deps)).toBe(0); // OPEN_PR not due yet, the comment waits for it
    expect(calls).toHaveLength(1);

    fail = false;
    await pool.query('UPDATE egress_outbox SET next_retry_at = now() WHERE package_id = $1', [pkg.id]);
    await pool.query('UPDATE egress_outbox SET next_retry_at = now() WHERE work_item_id = $1', [item]);
    expect(await dispatchOnce(deps)).toBe(3);
    expect(calls.slice(1)).toEqual([
      'POST /repos/o/r/pulls',
      'POST /repos/o/r/issues/9/comments',
      'POST /repos/o/r/issues/9/comments',
    ]);
    await pool.query('DELETE FROM egress_outbox WHERE package_id = $1 OR work_item_id = $2', [pkg.id, item]);
  });

  it('16g: marks the GitHub issue in progress and closes it when its packages are done', async () => {
    env = await setupProject(pool, { policy: { tracker: { assignee: 'rokde', on_done: 'close' } } });
    const calls: { req: string; body: string }[] = [];
    const stub: typeof fetch = async (url, init) => {
      const req = `${init?.method} ${String(url).replace('https://api.github.com', '')}`;
      calls.push({ req, body: String(init?.body ?? '') });
      if (req.includes('/check-runs')) return Response.json(GREEN);
      if (req === 'POST /repos/o/r/pulls')
        return Response.json({ number: 9, html_url: 'https://github.com/o/r/pull/9', state: 'open' });
      return Response.json({});
    };
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(pool, env.project, 'Small', fileBlock('src/small.txt', 's\n'));
    await pool.query(
      `UPDATE work_items SET external_url = 'https://github.com/o/r/issues/5', item_kind = 'issue'
        WHERE id IN (SELECT work_item_id FROM package_work_items WHERE package_id = $1)`,
      [pkg.id],
    );
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    while ((await dispatchOnce(deps)) > 0);
    const issue = calls.filter((c) => c.req.includes('/issues/5'));
    expect(issue.map((c) => c.req)).toEqual([
      'POST /repos/o/r/issues/5/assignees',
      'POST /repos/o/r/issues/5/labels',
      'POST /repos/o/r/issues/5/comments',
      'DELETE /repos/o/r/issues/5/labels/factory%3Ain-progress',
      'POST /repos/o/r/issues/5/comments',
      'PATCH /repos/o/r/issues/5',
    ]);
    expect(issue[0]?.body).toContain('rokde');
    expect(issue[5]?.body).toContain('closed');
  });

  it('16d: waits for CI before merging and re-loops with the failed job log', async () => {
    env = await setupProject(pool);
    let first: string | undefined;
    let polls = 0;
    const stub: typeof fetch = async (url) => {
      const path = String(url).replace('https://api.github.com', '');
      const sha = /commits\/(\w+)\/check-runs/.exec(path)?.[1];
      if (sha) {
        first ??= sha;
        if (sha !== first) return Response.json(GREEN);
        // Hours on the CI queue: neither the wait nor the new round may hit the package timeout.
        if (polls === 0)
          await pool.query("UPDATE execution_packages SET started_at = now() - interval '2 hours'");
        const run = { id: 42, name: 'test', app: { slug: 'github-actions' } };
        return Response.json({
          check_runs: [
            polls++ === 0
              ? { ...run, status: 'in_progress', conclusion: null }
              : { ...run, status: 'completed', conclusion: 'failure' },
          ],
        });
      }
      if (path === '/repos/o/r/actions/jobs/42/logs')
        return new Response('2026-12-11T10:00:00.0000000Z Error: expected fixed, got broken\n');
      return Response.json({});
    };
    const deps = {
      ...workerDeps(pool, env.dataDir, (input) => ({
        files: { 'src/app.txt': input.attempt === 1 ? 'broken\n' : 'fixed\n' },
      })),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(pool, env.project, 'Fix app');
    await runUntil(deps, async () => (await stateOf(pool, pkg.id)) === 'COMPLETED', [pkg.id]);

    const r = await reasons(pool, pkg.id);
    expect(r.slice(r.indexOf('LOCK_ACQUIRED'), r.indexOf('CI_FAILED') + 1)).toEqual([
      'LOCK_ACQUIRED',
      'CI_PENDING',
      'CI_FAILED',
    ]);
    expect(deps.runner.calls[1]?.reloop?.log_tail).toBe(
      '## test: failure\n\nError: expected fixed, got broken',
    );
    expect(await env.remote.show('main', 'src/app.txt')).toBe('fixed');
  });

  it('16f: a failing check-runs call waits like a running CI instead of failing the step', async () => {
    env = await setupProject(pool);
    let polls = 0;
    const stub: typeof fetch = async (url) => {
      if (String(url).includes('/check-runs?'))
        return polls++ < 4 ? new Response('bad gateway', { status: 502 }) : Response.json(GREEN);
      return Response.json({});
    };
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(pool, env.project, 'Flaky API', fileBlock('src/a.txt', 'a\n'));
    await runUntil(deps, async () => (await stateOf(pool, pkg.id)) === 'COMPLETED', [pkg.id]);
    expect(polls).toBeGreaterThan(4);
    expect(await reasons(pool, pkg.id)).toContain('CI_PENDING');
    expect(await reasons(pool, pkg.id)).not.toContain('INFRA_ERROR');
  });

  it('16h: a check-runs call without access fails the step instead of waiting', async () => {
    env = await setupProject(pool);
    let polls = 0;
    const stub: typeof fetch = async (url) => {
      if (String(url).includes('/check-runs?')) {
        polls++;
        return new Response('bad credentials', { status: 401 });
      }
      return Response.json({});
    };
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(pool, env.project, 'No access', fileBlock('src/a.txt', 'a\n'));
    await drain(deps);
    expect(polls).toBeGreaterThan(0);
    expect(await reasons(pool, pkg.id)).not.toContain('CI_PENDING');
    expect(await stateOf(pool, pkg.id)).not.toBe('COMPLETED');
  });

  it('16e: merges when GitHub cancelled the CI job for lack of a runner', async () => {
    env = await setupProject(pool);
    const stub: typeof fetch = async (url) => {
      const path = String(url).replace('https://api.github.com', '');
      if (path.includes('/check-runs?'))
        return Response.json({
          check_runs: [
            {
              id: 7,
              name: 'test',
              status: 'completed',
              conclusion: 'cancelled',
              output: { annotations_count: 1 },
            },
          ],
        });
      if (path === '/repos/o/r/check-runs/7/annotations')
        return Response.json([
          { message: 'The job was not acquired by Runner of type hosted even after multiple attempts' },
        ]);
      return Response.json({});
    };
    const deps = {
      ...workerDeps(pool, env.dataDir),
      github: { token: 't', fetch: stub, repoOf: () => 'o/r' },
    };
    const pkg = await addItem(pool, env.project, 'Add file', fileBlock('src/new.txt', 'hello\n'));
    await drain(deps);
    expect(await stateOf(pool, pkg.id)).toBe('COMPLETED');
    expect(await env.remote.show('main', 'src/new.txt')).toBe('hello');
  });

  it('20: backpressure holds new packages in READY while max_open_factory_prs is reached', async () => {
    env = await setupProject(pool, { policy: { pr_and_integration: { max_open_factory_prs: 1 } } });
    const deps = workerDeps(pool, env.dataDir);
    const first = await addItem(
      pool,
      env.project,
      'Migration',
      fileBlock('database/migrations/001.sql', 'a;\n'),
    );
    await drain(deps);
    expect(await stateOf(pool, first.id)).toBe('AWAITING_HUMAN_APPROVAL');

    const second = await addItem(pool, env.project, 'Small', fileBlock('src/small.txt', 's\n'));
    for (let i = 0; i < 3; i++) {
      await pool.query('UPDATE execution_packages SET available_at = now()');
      await drain(deps);
    }
    expect(await stateOf(pool, second.id)).toBe('READY');
    // One audit row for the whole wait, not one per retry.
    expect(await reasons(pool, second.id)).toEqual(['CREATED', 'PR_LIMIT_REACHED']);
    expect(deps.runner.calls).toHaveLength(1);

    await approvePackage(pool, first.id.slice(0, 8), 'cli:test');
    await runUntil(
      deps,
      async () =>
        (await stateOf(pool, first.id)) === 'COMPLETED' && (await stateOf(pool, second.id)) === 'COMPLETED',
      [first.id, second.id],
    );
    expect(await env.remote.show('main', 'src/small.txt')).toBe('s');
  });

  it('23: plans a PRD feature first and hands the plan to the coder', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(pool, env.dataDir);
    const pkg = await addItem(pool, env.project, 'Profile', fileBlock('src/profile.txt', 'p\n'), [], 'prd');
    expect(pkg.loop_type).toBe('PRD_FEATURE');
    await drain(deps);

    // PRD_FEATURE is not in auto_merge.allowed_loop_types: it waits for a human.
    expect(await stateOf(pool, pkg.id)).toBe('AWAITING_HUMAN_APPROVAL');
    expect((await reasons(pool, pkg.id)).slice(0, 4)).toEqual([
      'CREATED',
      'CLAIMED_FROM_READY',
      'PLANNED',
      'AGENT_DONE',
    ]);
    expect(deps.runner.plannerCalls).toHaveLength(1);
    expect(deps.runner.plannerCalls[0]).toMatchObject({ maxFiles: 8, maxLines: 400 });
    expect(deps.runner.calls[0]?.plan).toContain('Profile');
    expect(await getPackage(pool, pkg.id)).toMatchObject({
      execution_plan_markdown: expect.stringContaining('Profile'),
      estimated_files_json: ['src/profile.txt'],
      ux_relevant: false,
    });
  });

  it('24: splits a PRD above max_files into sub-slices; a slice waits for all slices it builds on', async () => {
    env = await setupProject(pool, {
      policy: { pr_and_integration: { pr_size_guardrails: { max_files: 2 } } },
    });
    const slice = (n: number) => ({
      title: `part-${n}`,
      plan_markdown: `do ${n}`,
      estimated_files: [`src/part-${n}.txt`],
    });
    const deps = workerDeps(
      pool,
      env.dataDir,
      // Sub-slices write their plan; the unplanned task writes its file block.
      (input) => ({
        files: input.plan ? { [`src/${input.title}.txt`]: `${input.plan}\n` } : { 'src/after.txt': 'a\n' },
      }),
      {},
      undefined,
      undefined,
      () => ({
        plan_markdown: 'big plan',
        estimated_files: ['src/a.txt', 'src/b.txt', 'src/c.txt'],
        ux_relevant: true,
        split_recommendations: [slice(1), slice(2), { ...slice(3), after: [0, 1] }],
      }),
    );
    const parent = await addItem(pool, env.project, 'Big feature', '', [], 'prd');
    const later = (
      await createManualItem(pool, env.project, {
        title: 'After',
        body: '',
        scopeHints: [],
        dependsOn: parent.id,
      })
    ).pkg;
    await drain(deps);

    expect(await stateOf(pool, parent.id)).toBe('CANCELLED');
    expect((await reasons(pool, parent.id)).at(-1)).toBe('SPLIT');
    const { rows: kids } = await pool.query(
      `SELECT id, title, depends_on_package_ids, execution_plan_markdown, loop_type, ux_relevant
         FROM execution_packages WHERE parent_package_id = $1 ORDER BY title`,
      [parent.id],
    );
    expect(kids.map((k) => [k.title, k.execution_plan_markdown, k.loop_type, k.ux_relevant])).toEqual([
      ['part-1', 'do 1', 'PRD_FEATURE', true],
      ['part-2', 'do 2', 'PRD_FEATURE', true],
      ['part-3', 'do 3', 'PRD_FEATURE', true],
    ]);
    const [one, two, three] = kids;
    expect(one.depends_on_package_ids).toEqual([]);
    expect(two.depends_on_package_ids).toEqual([]);
    expect(three.depends_on_package_ids).toEqual([one.id, two.id]);
    // Packages that waited for the parent now wait for every sub-slice.
    expect((await getPackage(pool, later.id))?.depends_on_package_ids).toEqual([one.id, two.id, three.id]);
    expect(await stateOf(pool, one.id)).toBe('AWAITING_HUMAN_APPROVAL');
    expect(await stateOf(pool, two.id)).toBe('AWAITING_HUMAN_APPROVAL');
    expect(await stateOf(pool, three.id)).toBe('READY');

    await approvePackage(pool, one.id.slice(0, 8), 'cli:test');
    await runUntil(deps, async () => (await stateOf(pool, one.id)) === 'COMPLETED', [one.id]);
    await drain(deps);
    // part-3 still waits for part-2.
    expect(await stateOf(pool, three.id)).toBe('READY');
    await approvePackage(pool, two.id.slice(0, 8), 'cli:test');
    await runUntil(deps, async () => (await stateOf(pool, three.id)) === 'AWAITING_HUMAN_APPROVAL', [
      two.id,
      three.id,
    ]);
    await approvePackage(pool, three.id.slice(0, 8), 'cli:test');
    await runUntil(deps, async () => (await stateOf(pool, later.id)) === 'COMPLETED', [three.id, later.id]);

    expect(deps.runner.plannerCalls).toHaveLength(1);
    expect(await env.remote.show('main', 'src/part-1.txt')).toBe('do 1');
    expect(await env.remote.show('main', 'src/part-2.txt')).toBe('do 2');
    expect(await env.remote.show('main', 'src/part-3.txt')).toBe('do 3');
    expect(await env.remote.show('main', 'src/after.txt')).toBe('a');
    expect(deps.runner.reviewerCalls.map((c) => c.kind)).toContain('UX_A11Y');
  });

  it('24b: plans a still too big slice again with its brief, runs independent slices in parallel', async () => {
    env = await setupProject(pool, {
      policy: { pr_and_integration: { pr_size_guardrails: { max_files: 2 } } },
    });
    const files = (...n: string[]) => n.map((f) => `src/${f}.txt`);
    const deps = workerDeps(
      pool,
      env.dataDir,
      (input) => ({ files: { [`src/${input.title}.txt`]: 'x\n' } }),
      {},
      undefined,
      undefined,
      (input) =>
        input.brief
          ? // The re-planned slice cannot shrink further: accepted with three files.
            {
              plan_markdown: `own ${input.brief}`,
              estimated_files: files('a', 'b', 'c'),
              ux_relevant: false,
              split_recommendations: [],
            }
          : {
              plan_markdown: 'big plan',
              estimated_files: files('a', 'b', 'c', 'd', 'e'),
              ux_relevant: false,
              split_recommendations: [
                { title: 'big', plan_markdown: 'do big', estimated_files: files('a', 'b', 'c') },
                { title: 'small', plan_markdown: 'do small', estimated_files: files('d') },
              ],
            },
    );
    const parent = await addItem(pool, env.project, 'Huge feature', '', [], 'prd');
    await drain(deps);

    const { rows: kids } = await pool.query(
      `SELECT title, depends_on_package_ids, execution_plan_markdown, slice_brief_markdown
         FROM execution_packages WHERE parent_package_id = $1 ORDER BY title`,
      [parent.id],
    );
    expect(kids.map((k) => [k.title, k.depends_on_package_ids, k.slice_brief_markdown])).toEqual([
      ['big', [], 'do big'],
      ['small', [], null],
    ]);
    expect(kids[0].execution_plan_markdown).toBe('own do big');
    expect(deps.runner.plannerCalls.map((c) => c.brief)).toEqual([undefined, 'do big']);
  });

  it('25: takes over a manual fix pushed to the branch, escalates while none is pushed', async () => {
    env = await setupProject(pool, { commands: { test: 'grep -q fixed src/app.txt' } });
    const deps = workerDeps(pool, env.dataDir, () => ({ fail: 'model refused' }));
    const pkg = await addItem(pool, env.project, 'Hard one');
    await drain(deps);
    const branch = (await getPackage(pool, pkg.id))?.branch_name as string;
    expect(await stateOf(pool, pkg.id)).toBe('ESCALATED');

    await resumeAfterFix(pool, pkg.id, 'ui:test');
    await drain(deps);
    let p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('ESCALATED');
    expect(p?.escalation_context_json).toMatchObject({ last: { reason_code: 'FIX_NOT_FOUND' } });

    await env.remote.pushCommit({ 'src/app.txt': 'fixed\n' }, 'human fix', branch);
    await resumeAfterFix(pool, pkg.id, 'ui:test');
    // A failed first try (fetch down) must not hide the HUMAN_FIX from the retry.
    await pool.query(
      `INSERT INTO state_transitions (package_id, from_state, to_state, actor, reason_code, summary)
       VALUES ($1, 'VERIFYING_LOCAL', 'VERIFYING_LOCAL', 'worker:test', 'INFRA_ERROR', 'fetch failed')`,
      [pkg.id],
    );
    await drain(deps);
    p = await getPackage(pool, pkg.id);
    expect(p?.state).toBe('COMPLETED');
    expect(await env.remote.show('main', 'src/app.txt')).toBe('fixed');
    expect(deps.runner.calls).toHaveLength(3);
    expect((await reasons(pool, pkg.id)).slice(-7)).toEqual([
      'HUMAN_FIX',
      'INFRA_ERROR',
      'VERIFY_PASSED',
      'SECURITY_PASSED',
      'REVIEW_PASSED',
      'LOCK_ACQUIRED',
      'MERGED',
    ]);
  });

  it('26: rescopes an escalation with a new plan, or splits it into chained slices', async () => {
    env = await setupProject(pool);
    let works = false;
    const deps = workerDeps(pool, env.dataDir, () =>
      works ? { files: { 'src/app.txt': 'small\n' } } : { fail: 'too big' },
    );
    const a = await addItem(pool, env.project, 'Too big');
    const b = await addItem(pool, env.project, 'Also too big');
    await drain(deps);
    expect(await stateOf(pool, a.id)).toBe('ESCALATED');
    expect(await stateOf(pool, b.id)).toBe('ESCALATED');

    await expect(rescopePackage(pool, a.id, 'ui:test', '  ')).rejects.toThrow(/empty/);
    expect((await rescopePackage(pool, a.id, 'ui:test', 'Only change src/app.txt')).state).toBe('READY');
    works = true;
    await drain(deps);
    expect(await stateOf(pool, a.id)).toBe('COMPLETED');
    expect(deps.runner.calls.at(-1)).toMatchObject({ plan: 'Only change src/app.txt', attempt: 1 });

    await expect(splitPackage(pool, b.id, 'ui:test', 'just one')).rejects.toThrow(/two slices/);
    await splitPackage(pool, b.id, 'ui:test', 'Part A\nfiles: src/a.txt\ndo a\n---\nPart B\ndo b');
    expect(await stateOf(pool, b.id)).toBe('CANCELLED');
    const { rows: kids } = await pool.query(
      `SELECT id, title, execution_plan_markdown, scope_hints_json, depends_on_package_ids, state
         FROM execution_packages WHERE parent_package_id = $1 ORDER BY title`,
      [b.id],
    );
    expect(kids.map((k) => [k.title, k.execution_plan_markdown, k.scope_hints_json, k.state])).toEqual([
      ['Part A', 'do a', ['src/a.txt'], 'READY'],
      ['Part B', 'do b', [], 'READY'],
    ]);
    expect(kids[1].depends_on_package_ids).toEqual([kids[0].id]);
    expect((await listTransitions(pool, b.id)).at(-1)).toMatchObject({
      reason_code: 'SPLIT',
      actor: 'ui:test',
    });
  });
  it('27: a planned PRD waits in READY while a running package overlaps its estimated files', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(pool, env.dataDir);
    const blocker = await addItem(
      pool,
      env.project,
      'Migration A',
      fileBlock('database/migrations/001.sql', 'a;\n'),
      ['database/**'],
    );
    await drain(deps);
    expect(await stateOf(pool, blocker.id)).toBe('AWAITING_HUMAN_APPROVAL');

    // No scope hints: only the planner's estimated files reveal the overlap.
    const prd = await addItem(
      pool,
      env.project,
      'Migration B',
      fileBlock('database/migrations/002.sql', 'b;\n'),
      [],
      'prd',
    );
    await drain(deps);
    expect(await stateOf(pool, prd.id)).toBe('READY');
    expect(await reasons(pool, prd.id)).toEqual(['CREATED', 'CLAIMED_FROM_READY', 'SCOPE_WAIT']);
    expect(await getPackage(pool, prd.id)).toMatchObject({
      estimated_files_json: ['database/migrations/002.sql'],
    });

    // READY keeps the plan and keeps waiting, without another audit row or planner run.
    await pool.query('UPDATE execution_packages SET available_at = now()');
    await drain(deps);
    expect(await reasons(pool, prd.id)).toEqual(['CREATED', 'CLAIMED_FROM_READY', 'SCOPE_WAIT']);
    expect(deps.runner.calls).toHaveLength(1);

    await approvePackage(pool, blocker.id.slice(0, 8), 'cli:test');
    await runUntil(
      deps,
      async () =>
        (await stateOf(pool, blocker.id)) === 'COMPLETED' &&
        (await stateOf(pool, prd.id)) === 'AWAITING_HUMAN_APPROVAL',
      [blocker.id, prd.id],
    );
    expect(deps.runner.plannerCalls).toHaveLength(1);
    expect((await reasons(pool, prd.id)).slice(3, 4)).toEqual(['CLAIMED_FROM_READY']);
    expect(deps.runner.calls.at(-1)?.plan).toContain('Migration B');
  });

  it('28: max_tokens_per_package escalates once the recorded usage reaches the limit', async () => {
    env = await setupProject(pool, { policy: { budgets: { max_tokens_per_package: 1000 } } });
    const deps = workerDeps(pool, env.dataDir);
    deps.runner.usage = { tokens: 600, costUsd: 0.01 };
    const item = await addItem(pool, env.project, 'Token hungry', fileBlock('src/app.txt', 'two\n'));
    await drain(deps);

    expect(await stateOf(pool, item.id)).toBe('ESCALATED');
    expect((await reasons(pool, item.id)).at(-1)).toBe('BUDGET_EXHAUSTED');
    const p = await getPackage(pool, item.id);
    expect(p).toMatchObject({ tokens_used: 1200 });
    expect(p?.cost_usd).toBeCloseTo(0.02);
    expect(p?.escalation_context_json).toMatchObject({ budget: 'tokens', tokens_used: 1200 });
    const rows = await listTransitions(pool, item.id);
    expect(rows.filter((r) => r.tokens_used !== null).map((r) => r.tokens_used)).toEqual([600, 600]);
  });

  it('29: housekeeping removes worktrees of finished packages and expired branch locks', async () => {
    env = await setupProject(pool);
    const deps = workerDeps(pool, env.dataDir);
    const slug = env.project.slug;
    const keep = await addItem(pool, env.project, 'Keep', fileBlock('database/migrations/001.sql', 'a;\n'));
    const drop = await addItem(pool, env.project, 'Drop', fileBlock('database/migrations/002.sql', 'b;\n'));
    await drain(deps);
    expect(await stateOf(pool, keep.id)).toBe('AWAITING_HUMAN_APPROVAL');
    expect(await stateOf(pool, drop.id)).toBe('AWAITING_HUMAN_APPROVAL');
    await cancelPackage(pool, drop.id.slice(0, 8), 'cli:test');
    const stray = worktreePath(env.dataDir, slug, 'deadbeef');
    await mkdir(stray, { recursive: true });
    await writeFile(join(env.dataDir, 'worktrees', '.DS_Store'), '');
    await pool.query(
      `INSERT INTO branch_locks (project_id, target_branch, owner_package_id, expires_at)
       VALUES ($1, 'stale', $2, now() - interval '1 second')`,
      [env.project.id, keep.id],
    );

    // A file next to the project folders (Finder's .DS_Store) must not abort the sweep.
    expect(await housekeepOnce(deps)).toMatchObject({ expiredLocks: 1 });

    expect(existsSync(worktreePath(env.dataDir, slug, keep.id))).toBe(true);
    expect(existsSync(worktreePath(env.dataDir, slug, drop.id))).toBe(false);
    expect(existsSync(stray)).toBe(false);
    const list = (await git(barePath(env.dataDir, slug), ['worktree', 'list', '--porcelain'])).stdout;
    expect(list).toContain(`pkg-${keep.id.slice(0, 8)}`);
    expect(list).not.toContain(`pkg-${drop.id.slice(0, 8)}`);
    const { rowCount } = await pool.query(`SELECT 1 FROM branch_locks WHERE target_branch = 'stale'`);
    expect(rowCount).toBe(0);
  });
});
