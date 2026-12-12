import { setTimeout as sleep } from 'node:timers/promises';
import { isTimedOut, isWorkerState, tokensExhausted, type WorkerState } from '@factory/core';
import { pauseOf } from '../db/control.ts';
import { tryAdvisoryLock } from '../db/locks.ts';
import {
  claimNext,
  counters,
  LeaseLostError,
  listTransitions,
  type PackageRow,
  releaseLease,
  transition,
} from '../db/packages.ts';
import { findProject, hydrateProject, type Project } from '../db/projects.ts';
import { dispatchOnce } from '../egress/dispatch.ts';
import { bundleOnce } from '../ingest/bundle.ts';
import { mergedOutsideOnce } from '../ingest/merged.ts';
import { ingestOnce } from '../ingest/poll.ts';
import { checkAborted, type Step, type StepContext, type WorkerDeps } from './context.ts';
import { housekeepOnce } from './housekeeping.ts';
import { holdLease } from './lease.ts';
import { awaitingIntegration } from './steps/awaiting-integration.ts';
import { implementing } from './steps/implementing.ts';
import { integrating } from './steps/integrating.ts';
import { planning } from './steps/planning.ts';
import { ready } from './steps/ready.ts';
import { reviewing } from './steps/reviewing.ts';
import { security } from './steps/security.ts';
import { verifying } from './steps/verifying.ts';
import { trackStart } from './tracker.ts';

const STEPS: Record<WorkerState, Step> = {
  READY: ready,
  PLANNING: planning,
  IMPLEMENTING: implementing,
  VERIFYING_LOCAL: verifying,
  SECURITY_REVIEW: security,
  REVIEWING: reviewing,
  AWAITING_INTEGRATION: awaitingIntegration,
  INTEGRATING: integrating,
};

/** Unexpected errors (git, filesystem, network) are retried with backoff; the third in a row fails the package. */
const MAX_INFRA_RETRIES = 2;
const INFRA_BACKOFF_SECONDS = 30;

/**
 * Claims one package and runs its steps while it stays in our hands. Returns false when there was
 * nothing to claim or the factory is paused.
 */
export async function runOnce(deps: WorkerDeps, stop: AbortSignal): Promise<boolean> {
  const { pool, cfg, log } = deps;
  if (await pauseOf(pool)) return false;
  const claimed = await claimNext(pool, cfg.workerId, cfg.leaseSeconds, cfg.executionTargets);
  if (!claimed) return false;
  let pkg: PackageRow = claimed;

  let project: Project;
  try {
    const row = await findProject(pool, claimed.project_id);
    if (!row) throw new Error(`project ${claimed.project_id} not found`);
    project = hydrateProject(row);
  } catch (err) {
    await transition(pool, {
      pkg,
      to: 'FAILED',
      workerId: cfg.workerId,
      reasonCode: 'CONFIG_INVALID',
      summary: `project config invalid: ${(err as Error).message}`,
    });
    return true;
  }

  const lease = holdLease(pool, pkg.id, cfg.workerId, cfg);
  const ctx: StepContext = { ...deps, project, signal: AbortSignal.any([lease.signal, stop]) };
  try {
    await trackStart(ctx, pkg);
    while (isWorkerState(pkg.state) && pkg.lease_owner === cfg.workerId) {
      checkAborted(ctx.signal);
      // INTEGRATING may wait long on GitHub's runners and AWAITING_INTEGRATION on the branch lock or a
      // late approval; CI_TIMEOUT bounds those waits, not the package budget.
      if (
        pkg.state !== 'READY' &&
        pkg.state !== 'AWAITING_INTEGRATION' &&
        pkg.state !== 'INTEGRATING' &&
        isTimedOut(pkg.started_at, new Date(), project.policy.budgets)
      ) {
        await transition(pool, {
          pkg,
          to: 'ESCALATED',
          workerId: cfg.workerId,
          reasonCode: 'PACKAGE_TIMEOUT',
          summary: `package ran longer than ${project.policy.budgets.package_timeout_minutes} minutes`,
          patch: {
            escalation_context_json: { budget: 'timeout', counters: counters(pkg), state: pkg.state },
          },
        });
        break;
      }
      if (tokensExhausted(pkg.tokens_used, project.policy.budgets)) {
        await transition(pool, {
          pkg,
          to: 'ESCALATED',
          workerId: cfg.workerId,
          reasonCode: 'BUDGET_EXHAUSTED',
          summary: `tokens budget exhausted: ${pkg.tokens_used} >= max_tokens_per_package ${project.policy.budgets.max_tokens_per_package}`,
          patch: {
            escalation_context_json: {
              budget: 'tokens',
              tokens_used: pkg.tokens_used,
              cost_usd: pkg.cost_usd,
              counters: counters(pkg),
              state: pkg.state,
            },
          },
        });
        break;
      }
      // A pause lets the running step finish, then gives the package back for after the resume.
      if (await pauseOf(pool)) {
        await releaseLease(pool, pkg.id, cfg.workerId);
        log.info({ pkg: pkg.id, state: pkg.state }, 'paused');
        break;
      }
      log.info({ pkg: pkg.id, state: pkg.state }, 'step');
      const next: PackageRow | null = await STEPS[pkg.state](ctx, pkg);
      if (!next) break;
      pkg = next;
    }
  } catch (err) {
    if (ctx.signal.aborted) {
      // Shutdown: give the package back at once. Lost lease: someone else owns it now, write nothing.
      if (!lease.signal.aborted) await releaseLease(pool, pkg.id, cfg.workerId);
      log.warn({ pkg: pkg.id, state: pkg.state, lease: !lease.signal.aborted }, 'step aborted');
    } else if (err instanceof LeaseLostError) {
      log.warn({ pkg: pkg.id }, 'lease lost');
    } else {
      await recordInfraError(deps, pkg, err as Error);
    }
  } finally {
    lease.stop();
  }
  return true;
}

async function recordInfraError(deps: WorkerDeps, pkg: PackageRow, err: Error): Promise<void> {
  const { pool, cfg, log } = deps;
  log.error({ pkg: pkg.id, state: pkg.state, err }, 'step failed');
  let streak = 0;
  for (const t of (await listTransitions(pool, pkg.id)).toReversed()) {
    if (t.reason_code !== 'INFRA_ERROR') break;
    streak++;
  }
  const failed = streak >= MAX_INFRA_RETRIES;
  await transition(pool, {
    pkg,
    to: failed ? 'FAILED' : pkg.state,
    workerId: cfg.workerId,
    reasonCode: 'INFRA_ERROR',
    summary: err.message.slice(0, 2000),
    context: { error: err.message, stack: err.stack?.slice(0, 4000) },
    ...(failed ? {} : { deferSeconds: INFRA_BACKOFF_SECONDS * 2 ** streak }),
  }).catch((e: unknown) => log.error({ pkg: pkg.id, err: e }, 'could not record infra error'));
}

/** Polls until stop aborts; a running step is aborted and its lease given back. */
export async function runWorker(deps: WorkerDeps, stop: AbortSignal): Promise<void> {
  deps.log.info({ worker: deps.cfg.workerId, runner: deps.runner.name }, 'worker started');
  let nextIngest = 0;
  while (!stop.aborted) {
    const ingest = Date.now() >= nextIngest;
    if (ingest) nextIngest = Date.now() + deps.cfg.ingestSeconds * 1000;
    if (!(await pauseOf(deps.pool).catch(() => null))) await backgroundTick(deps, ingest);
    const worked = await runOnce(deps, stop).catch((err: unknown) => {
      deps.log.error({ err }, 'worker loop error');
      return false;
    });
    if (!worked) await sleep(deps.cfg.pollSeconds * 1000, undefined, { signal: stop }).catch(() => {});
  }
  deps.log.info('worker stopped');
}

/**
 * Egress and ingest run in the worker; advisory locks keep each to one worker at a time.
 * Housekeeping runs at the ingest interval.
 */
export async function backgroundTick(deps: WorkerDeps, ingest = false): Promise<void> {
  await tryAdvisoryLock(deps.pool, 'factory:egress', () => dispatchOnce(deps)).catch((err: unknown) =>
    deps.log.error({ err }, 'egress dispatch error'),
  );
  if (!ingest) return;
  await tryAdvisoryLock(deps.pool, 'factory:ingest', async () => {
    await ingestOnce(deps);
    await bundleOnce(deps);
    await mergedOutsideOnce(deps);
  }).catch((err: unknown) => deps.log.error({ err }, 'ingest error'));
  // Every worker, not one: worktrees live on each worker's own disk.
  await housekeepOnce(deps).catch((err: unknown) => deps.log.error({ err }, 'housekeeping error'));
}
