import { bump, type CounterKey, exhaustedBudget, type ReloopContext } from '@factory/core';
import { counters, type PackagePatch, type PackageRow, transition } from '../db/packages.ts';
import type { StepContext } from './context.ts';

/**
 * Every entry into IMPLEMENTING goes through here: bumps the counters (implement always, plus the
 * failing gate's counter), escalates when a budget is exhausted (decision 8), and records the
 * re-loop context the next coder run reads.
 */
export async function enterImplementing(
  ctx: StepContext,
  pkg: PackageRow,
  reloop: ReloopContext,
  opts: { failed?: CounterKey; patch?: PackagePatch } = {},
): Promise<PackageRow | null> {
  const c = opts.failed ? bump(counters(pkg), opts.failed) : counters(pkg);
  const exhausted = exhaustedBudget(c, ctx.project.policy.budgets);
  const patch: PackagePatch = {
    ...opts.patch,
    // An approval covers the code a human saw; a new round writes new code.
    approved_at: null,
    approved_by: null,
    // After INTEGRATING the time went to waiting (lock, CI), not to the coder: the new round gets the full budget.
    ...(pkg.state === 'INTEGRATING' ? { started_at: new Date() } : {}),
  };
  if (exhausted) {
    await transition(ctx.pool, {
      pkg,
      to: 'ESCALATED',
      workerId: ctx.cfg.workerId,
      reasonCode: 'BUDGET_EXHAUSTED',
      summary: `${exhausted} budget exhausted: ${reloop.summary}`,
      context: reloop,
      patch: {
        ...patch,
        attempt_counters_json: c,
        escalation_context_json: { budget: exhausted, counters: c, last: reloop },
      },
    });
    return null;
  }
  return transition(ctx.pool, {
    pkg,
    to: 'IMPLEMENTING',
    workerId: ctx.cfg.workerId,
    reasonCode: reloop.reason_code,
    summary: reloop.summary,
    context: reloop,
    patch: { ...patch, attempt_counters_json: bump(c, 'implement') },
  });
}
