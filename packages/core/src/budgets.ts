import { z } from 'zod';
import type { Policy } from './policy.ts';

export const AttemptCountersSchema = z.object({
  implement: z.number().int().nonnegative().default(0),
  verify: z.number().int().nonnegative().default(0),
  security: z.number().int().nonnegative().default(0),
  review: z.number().int().nonnegative().default(0),
  rebase: z.number().int().nonnegative().default(0),
});
export type AttemptCounters = z.infer<typeof AttemptCountersSchema>;
export type CounterKey = keyof AttemptCounters;

export function bump(counters: AttemptCounters, key: CounterKey): AttemptCounters {
  return { ...counters, [key]: counters[key] + 1 };
}

/**
 * Returns the exhausted budget, or null.
 * `implement` counts entries into IMPLEMENTING: the next entry is allowed while implement < max.
 * VERIFY failures re-enter IMPLEMENTING and are therefore limited by the implement budget.
 * `security` and `review` count rejections: the max-th rejection escalates.
 */
export function exhaustedBudget(
  counters: AttemptCounters,
  budgets: Policy['budgets'],
): 'implement' | 'security' | 'review' | 'rebase' | null {
  if (counters.implement >= budgets.max_implement_attempts) return 'implement';
  if (counters.security >= budgets.max_security_rejections) return 'security';
  if (counters.review >= budgets.max_review_rejections) return 'review';
  if (counters.rebase > budgets.max_rebase_attempts) return 'rebase';
  return null;
}

/** Agent tokens of all runs of the package, without cache reads (doc 10 §2). */
export function tokensExhausted(tokensUsed: number, budgets: Policy['budgets']): boolean {
  return budgets.max_tokens_per_package !== undefined && tokensUsed >= budgets.max_tokens_per_package;
}

/** Package timeout counts from the moment the package left READY. */
export function isTimedOut(startedAt: Date | null, now: Date, budgets: Policy['budgets']): boolean {
  if (!startedAt) return false;
  return now.getTime() - startedAt.getTime() > budgets.package_timeout_minutes * 60_000;
}
