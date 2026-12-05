import { setTimeout as sleep } from 'node:timers/promises';
import { isTimedOut, isWorkerState, type WorkerState } from '@factory/core';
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
import { checkAborted, type Step, type StepContext, type WorkerDeps } from './context.ts';
import { holdLease } from './lease.ts';
import { awaitingIntegration } from './steps/awaiting-integration.ts';
import { implementing } from './steps/implementing.ts';
import { integrating } from './steps/integrating.ts';
import { ready } from './steps/ready.ts';
import { security } from './steps/security.ts';
import { verifying } from './steps/verifying.ts';

const STEPS: Record<WorkerState, Step> = {
  READY: ready,
  IMPLEMENTING: implementing,
  VERIFYING_LOCAL: verifying,
  SECURITY_REVIEW: security,
  AWAITING_INTEGRATION: awaitingIntegration,
  INTEGRATING: integrating,
};

/** Unexpected errors (git, filesystem, network) are retried with backoff; the third in a row fails the package. */
const MAX_INFRA_RETRIES = 2;
const INFRA_BACKOFF_SECONDS = 30;

/**
 * Claims one package and runs its steps while it stays in our hands. Returns false when there was
 * nothing to claim.
 */
export async function runOnce(deps: WorkerDeps, stop: AbortSignal): Promise<boolean> {
  const { pool, cfg, log } = deps;
  const claimed = await claimNext(pool, cfg.workerId, cfg.leaseSeconds);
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
    while (isWorkerState(pkg.state) && pkg.lease_owner === cfg.workerId) {
      checkAborted(ctx.signal);
      if (pkg.state !== 'READY' && isTimedOut(pkg.started_at, new Date(), project.policy.budgets)) {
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
  while (!stop.aborted) {
    const worked = await runOnce(deps, stop).catch((err: unknown) => {
      deps.log.error({ err }, 'worker loop error');
      return false;
    });
    if (!worked) await sleep(deps.cfg.pollSeconds * 1000, undefined, { signal: stop }).catch(() => {});
  }
  deps.log.info('worker stopped');
}
