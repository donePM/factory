import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../../test/helpers/db.ts';
import { acquireBranchLock, holdsBranchLock, withAdvisoryLock } from './locks.ts';
import {
  claimNext,
  defer,
  getPackage,
  HumanActionError,
  heartbeat,
  humanTransition,
  LeaseLostError,
  listTransitions,
  type PackageRow,
  transition,
} from './packages.ts';
import { insertProject, type ProjectRow } from './projects.ts';
import { createManualItem, packageWorkItems } from './work-items.ts';

describe('package db layer', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let pool: pg.Pool;
  let project: ProjectRow;

  beforeAll(async () => {
    db = await createTestDb();
    pool = db.pool;
    project = await insertProject(pool, {
      slug: 'demo',
      name: 'Demo',
      repoUrl: 'file:///remotes/demo.git',
      defaultBranch: 'develop',
      commands: {},
      policy: {},
    });
  });
  afterAll(() => db.drop());
  beforeEach(async () => {
    await pool.query('DELETE FROM branch_locks');
    await pool.query('DELETE FROM execution_packages');
  });

  const add = async (title = 't', dependsOn?: string) =>
    (
      await createManualItem(pool, project, {
        title,
        body: 'b',
        scopeHints: ['src/**'],
        ...(dependsOn ? { dependsOn } : {}),
      })
    ).pkg;

  /** Claim a package and move it to IMPLEMENTING, the usual start of a run. */
  const start = async (workerId = 'w1'): Promise<PackageRow> => {
    const claimed = await claimNext(pool, workerId, 60);
    if (!claimed) throw new Error('nothing to claim');
    return transition(pool, {
      pkg: claimed,
      to: 'IMPLEMENTING',
      workerId,
      reasonCode: 'CLAIMED_FROM_READY',
      summary: 's',
    });
  };

  it('creates a manual item with the project branch and a first audit row', async () => {
    const pkg = await add('Fix login');
    expect(pkg.state).toBe('READY');
    expect(pkg.target_branch).toBe('develop');
    expect(pkg.scope_hints_json).toEqual(['src/**']);
    expect((await packageWorkItems(pool, pkg.id)).map((w) => w.title)).toEqual(['Fix login']);
    const [first] = await listTransitions(pool, pkg.id);
    expect(first).toMatchObject({ from_state: null, to_state: 'READY', reason_code: 'CREATED' });
    // A second item reuses the manual ingest source.
    await add('Other');
    const { rows } = await pool.query('SELECT 1 FROM project_ingest_sources WHERE project_id = $1', [
      project.id,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('never hands one package to two concurrent claimers', async () => {
    await Promise.all([add('a'), add('b'), add('c')]);
    const claims = await Promise.all(Array.from({ length: 6 }, (_, i) => claimNext(pool, `w${i}`, 60)));
    const ids = claims.filter((c) => c !== null).map((c) => c.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('skips packages whose dependency is not completed, and leased or deferred ones', async () => {
    const base = await add('base');
    await add('child', base.id);
    const first = await claimNext(pool, 'w1', 60);
    expect(first?.id).toBe(base.id);
    expect(await claimNext(pool, 'w2', 60)).toBeNull();
    await defer(pool, first as PackageRow, 'w1', 300);
    expect(await claimNext(pool, 'w2', 60)).toBeNull();
  });

  it("claims only projects in the worker's execution targets", async () => {
    await add();
    await pool.query(`UPDATE projects SET execution_target = 'cloud' WHERE id = $1`, [project.id]);
    try {
      expect(await claimNext(pool, 'laptop', 60)).toBeNull();
      expect((await claimNext(pool, 'aws', 60, ['cloud']))?.project_id).toBe(project.id);
      await add();
      await pool.query(`UPDATE projects SET execution_target = 'macos' WHERE id = $1`, [project.id]);
      // The container worker (default local,hybrid) never takes a project that needs the macOS host.
      expect(await claimNext(pool, 'container', 60)).toBeNull();
      expect((await claimNext(pool, 'mac', 60, ['macos']))?.project_id).toBe(project.id);
    } finally {
      await pool.query(`UPDATE projects SET execution_target = 'local' WHERE id = $1`, [project.id]);
    }
  });

  it('lets another worker take over an expired lease', async () => {
    await add();
    const pkg = await claimNext(pool, 'w1', 60);
    await pool.query(`UPDATE execution_packages SET lease_expires_at = now() - interval '1 second'`);
    const taken = await claimNext(pool, 'w2', 60);
    expect(taken?.id).toBe(pkg?.id);
    expect(await heartbeat(pool, taken?.id as string, 'w1', 60)).toBe(false);
    expect(await heartbeat(pool, taken?.id as string, 'w2', 60)).toBe(true);
  });

  it('fences transitions on lease owner and expected state', async () => {
    await add();
    const pkg = await start('w1');
    const args = { to: 'VERIFYING_LOCAL', reasonCode: 'AGENT_DONE', summary: 's' } as const;
    await expect(transition(pool, { ...args, pkg, workerId: 'w2' })).rejects.toBeInstanceOf(LeaseLostError);
    const stale = { ...pkg, state: 'READY' } as PackageRow;
    await expect(
      transition(pool, {
        pkg: stale,
        to: 'IMPLEMENTING',
        workerId: 'w1',
        reasonCode: 'AGENT_DONE',
        summary: 's',
      }),
    ).rejects.toBeInstanceOf(LeaseLostError);
    const next = await transition(pool, { ...args, pkg, workerId: 'w1', context: { k: 1 } });
    expect(next.state).toBe('VERIFYING_LOCAL');
    expect(next.lease_owner).toBe('w1');
    const rows = await listTransitions(pool, pkg.id);
    expect(rows.at(-1)).toMatchObject({
      from_state: 'IMPLEMENTING',
      to_state: 'VERIFYING_LOCAL',
      actor: 'w1',
    });
    expect(rows.at(-1)?.context_payload_json).toEqual({ k: 1 });
  });

  it('rejects transitions the state machine forbids', async () => {
    await add();
    const pkg = await start();
    await expect(
      transition(pool, { pkg, to: 'COMPLETED', workerId: 'w1', reasonCode: 'MERGED', summary: 's' }),
    ).rejects.toThrow();
  });

  it('releases the lease when leaving worker hands or when deferring', async () => {
    await add();
    const pkg = await start();
    const escalated = await transition(pool, {
      pkg,
      to: 'ESCALATED',
      workerId: 'w1',
      reasonCode: 'BUDGET_EXHAUSTED',
      summary: 's',
      patch: { escalation_context_json: { reason: 'implement' } },
    });
    expect(escalated).toMatchObject({ lease_owner: null, lease_expires_at: null });
    expect(escalated.escalation_context_json).toEqual({ reason: 'implement' });

    await pool.query('DELETE FROM execution_packages');
    await add();
    const p2 = await start();
    const deferred = await transition(pool, {
      pkg: p2,
      to: 'IMPLEMENTING',
      workerId: 'w1',
      reasonCode: 'VERIFY_FAILED',
      summary: 's',
      deferSeconds: 120,
    });
    expect(deferred.lease_owner).toBeNull();
    expect(deferred.available_at.getTime()).toBeGreaterThan(Date.now() + 60_000);
  });

  it('serialises integration with a branch lock that is freed on leaving INTEGRATING', async () => {
    const [a, b] = [await add('a'), await add('b')];
    expect(await acquireBranchLock(pool, project.id, 'develop', a.id, 60)).toBe(true);
    expect(await acquireBranchLock(pool, project.id, 'develop', b.id, 60)).toBe(false);
    expect(await acquireBranchLock(pool, project.id, 'develop', a.id, 60)).toBe(true); // re-entry
    expect(await acquireBranchLock(pool, project.id, 'main', b.id, 60)).toBe(true); // other branch

    await pool.query(
      `UPDATE branch_locks SET expires_at = now() - interval '1 second' WHERE owner_package_id = $1`,
      [a.id],
    );
    expect(await acquireBranchLock(pool, project.id, 'develop', b.id, 60)).toBe(true); // expired → taken
    expect(await holdsBranchLock(pool, project.id, 'develop', a.id)).toBe(false);

    // Walk b to INTEGRATING, then leave it: the lock goes in the same transaction.
    await pool.query(`UPDATE execution_packages SET state = 'AWAITING_INTEGRATION' WHERE id = $1`, [b.id]);
    await pool.query(`UPDATE execution_packages SET state = 'COMPLETED' WHERE id = $1`, [a.id]);
    let pkg = (await claimNext(pool, 'w1', 60)) as PackageRow;
    expect(pkg.id).toBe(b.id);
    pkg = await transition(pool, {
      pkg,
      to: 'INTEGRATING',
      workerId: 'w1',
      reasonCode: 'LOCK_ACQUIRED',
      summary: 's',
    });
    expect(await holdsBranchLock(pool, project.id, 'develop', b.id)).toBe(true);
    await transition(pool, {
      pkg,
      to: 'IMPLEMENTING',
      workerId: 'w1',
      reasonCode: 'REBASE_CONFLICT',
      summary: 's',
    });
    const { rows } = await pool.query('SELECT 1 FROM branch_locks WHERE owner_package_id = $1', [b.id]);
    expect(rows).toHaveLength(0);
  });

  it('runs advisory-locked work one at a time and frees the lock after an error', async () => {
    const log: string[] = [];
    const job = (n: string) =>
      withAdvisoryLock(pool, 'test-key', async () => {
        log.push(`${n}+`);
        await new Promise((r) => setTimeout(r, 30));
        log.push(`${n}-`);
      });
    await Promise.all([job('a'), job('b')]);
    expect(log.join('')).toMatch(/^(a\+a-b\+b-|b\+b-a\+a-)$/);
    await expect(withAdvisoryLock(pool, 'test-key', () => Promise.reject(new Error('x')))).rejects.toThrow(
      'x',
    );
    expect(await withAdvisoryLock(pool, 'test-key', async () => 1)).toBe(1);
  });

  it('applies human actions from allowed states only, clearing the lease', async () => {
    await add();
    let pkg = await start();
    await expect(
      humanTransition(pool, {
        packageId: pkg.id,
        from: ['AWAITING_HUMAN_APPROVAL'],
        to: 'AWAITING_INTEGRATION',
        actor: 'cli',
        reasonCode: 'HUMAN_APPROVED',
        summary: 's',
      }),
    ).rejects.toBeInstanceOf(HumanActionError);
    pkg = await humanTransition(pool, {
      packageId: pkg.id,
      from: ['IMPLEMENTING'],
      to: 'CANCELLED',
      actor: 'cli',
      reasonCode: 'HUMAN_CANCELLED',
      summary: 'stop',
    });
    expect(pkg).toMatchObject({ state: 'CANCELLED', lease_owner: null });
    // The worker that still believes it holds the package loses its next write.
    const stale = { ...pkg, state: 'IMPLEMENTING' } as PackageRow;
    await expect(
      transition(pool, {
        pkg: stale,
        to: 'VERIFYING_LOCAL',
        workerId: 'w1',
        reasonCode: 'AGENT_DONE',
        summary: 's',
      }),
    ).rejects.toBeInstanceOf(LeaseLostError);
    expect((await getPackage(pool, pkg.id))?.state).toBe('CANCELLED');
  });
});
