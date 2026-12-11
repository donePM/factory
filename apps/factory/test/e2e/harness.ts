import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import pino from 'pino';
import type { WorkerConfig } from '../../src/config.ts';
import { getPackage, listTransitions, type PackageRow } from '../../src/db/packages.ts';
import { insertProject, type ProjectRow } from '../../src/db/projects.ts';
import { createManualItem } from '../../src/db/work-items.ts';
import {
  type FakePlannerScript,
  type FakeReviewerScript,
  FakeRunner,
  type FakeScript,
  type FakeSecurityScript,
} from '../../src/runner/fake.ts';
import type { WorkerDeps } from '../../src/worker/context.ts';
import { runOnce } from '../../src/worker/run.ts';
import { createRemote } from '../helpers/git.ts';

export type Remote = Awaited<ReturnType<typeof createRemote>>;

/** One project on a fresh file:// remote with its own data dir. */
export async function setupProject(
  pool: pg.Pool,
  opts: { commands?: unknown; policy?: unknown; files?: Record<string, string> } = {},
) {
  const remote = await createRemote(opts.files ?? { 'README.md': '# demo\n', 'src/app.txt': 'one\n' });
  const dataDir = await mkdtemp(join(tmpdir(), 'factory-data-'));
  const project = await insertProject(pool, {
    slug: `demo-${Math.random().toString(36).slice(2, 8)}`,
    name: 'Demo',
    repoUrl: remote.url,
    defaultBranch: 'main',
    commands: opts.commands ?? {},
    policy: opts.policy ?? {},
  });
  return {
    remote,
    dataDir,
    project,
    cleanup: async () => {
      await remote.cleanup();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

export function workerDeps(
  pool: pg.Pool,
  dataDir: string,
  script?: FakeScript,
  over: Partial<WorkerConfig> = {},
  security?: FakeSecurityScript,
  reviewer?: FakeReviewerScript,
  planner?: FakePlannerScript,
): WorkerDeps & { runner: FakeRunner } {
  return {
    pool,
    log: pino({ level: process.env.TEST_LOG ?? 'silent' }),
    runner: new FakeRunner(script, security, reviewer, planner),
    cfg: {
      databaseUrl: '',
      dataDir,
      workerId: 'w1',
      runner: 'fake',
      model: undefined,
      sandbox: undefined,
      pollSeconds: 0.05,
      leaseSeconds: 60,
      heartbeatSeconds: 0.2,
      agentTimeoutSeconds: 30,
      waitSeconds: 0.1,
      githubToken: undefined,
      githubApp: undefined,
      jira: undefined,
      ingestSeconds: 60,
      executionTargets: ['local', 'hybrid'],
      ...over,
    },
  };
}

export const addItem = async (
  pool: pg.Pool,
  project: ProjectRow,
  title: string,
  body = '',
  scopeHints: string[] = [],
  kind: 'task' | 'prd' = 'task',
): Promise<PackageRow> => (await createManualItem(pool, project, { title, body, scopeHints, kind })).pkg;

export const fileBlock = (path: string, content: string) => `\`\`\`file:${path}\n${content}\`\`\``;

/** Runs the worker until nothing is claimable. */
export async function drain(deps: WorkerDeps, max = 30): Promise<void> {
  const stop = new AbortController().signal;
  for (let i = 0; i < max; i++) if (!(await runOnce(deps, stop))) return;
  throw new Error('worker did not settle');
}

/** Runs the worker until done; a timeout reports each package's state, lease and history. */
export async function runUntil(
  deps: WorkerDeps,
  done: () => Promise<boolean>,
  ids: string[] = [],
  timeoutMs = 20_000,
) {
  const stop = new AbortController().signal;
  const end = Date.now() + timeoutMs;
  while (!(await done())) {
    if (Date.now() > end) {
      const report = await Promise.all(
        ids.map(async (id) => {
          const p = await getPackage(deps.pool, id);
          const history = (await listTransitions(deps.pool, id)).map(
            (t) => `${t.from_state ?? '-'}>${t.to_state} ${t.reason_code} ${t.summary ?? ''}`,
          );
          return {
            id,
            state: p?.state,
            lease: p?.lease_owner,
            expires: p?.lease_expires_at,
            available: p?.available_at,
            history,
          };
        }),
      );
      throw new Error(`timed out waiting for packages: ${JSON.stringify(report, null, 1)}`);
    }
    if (!(await runOnce(deps, stop))) await sleep(50);
  }
}

export const stateOf = async (pool: pg.Pool, id: string) => (await getPackage(pool, id))?.state;
export const reasons = async (pool: pg.Pool, id: string) =>
  (await listTransitions(pool, id)).map((t) => t.reason_code);
