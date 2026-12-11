import type { PlannerOutput } from './contracts.ts';

type Size = { max_files: number; max_lines_changed: number };
type Estimate = { estimated_files: string[]; estimated_lines?: number | undefined };

const lines = (e: Estimate) => e.estimated_lines ?? 0;

/** A plan above pr_size_guardrails: more files or more estimated lines than allowed. */
export const tooBig = (e: Estimate, size: Size) =>
  e.estimated_files.length > size.max_files || lines(e) > size.max_lines_changed;

/** The sub-slices to split into: only when the plan is too big and names at least two. */
export function subSlices(out: PlannerOutput, size: Size): PlannerOutput['split_recommendations'] | null {
  return tooBig(out, size) && out.split_recommendations.length >= 2 ? out.split_recommendations : null;
}

/**
 * A slice still too big plans again, but only while it is smaller than its parent: neither files nor
 * lines grow and one of them shrinks, so the replanning ends.
 */
export function replan(slice: Estimate, parent: Estimate, size: Size): boolean {
  const [f, pf, l, pl] = [
    slice.estimated_files.length,
    parent.estimated_files.length,
    lines(slice),
    lines(parent),
  ];
  return tooBig(slice, size) && f <= pf && l <= pl && (f < pf || l < pl);
}
