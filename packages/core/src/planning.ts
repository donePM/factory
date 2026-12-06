import type { PlannerOutput } from './contracts.ts';

/** The sub-slices to split into: only when the plan exceeds max_files and names at least two. */
export function subSlices(
  out: PlannerOutput,
  maxFiles: number,
): PlannerOutput['split_recommendations'] | null {
  return out.estimated_files.length > maxFiles && out.split_recommendations.length >= 2
    ? out.split_recommendations
    : null;
}
