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
  if (exhausted) {
    await transition(ctx.pool, {
      pkg,
      to: 'ESCALATED',
      workerId: ctx.cfg.workerId,
      reasonCode: 'BUDGET_EXHAUSTED',
      summary: `${exhausted} budget exhausted: ${reloop.summary}`,
      context: reloop,
      patch: {
        ...opts.patch,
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
    patch: { ...opts.patch, attempt_counters_json: bump(c, 'implement') },
  });
}
