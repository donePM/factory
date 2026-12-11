import { describe, expect, it } from 'vitest';
import { PlannerOutputSchema } from './contracts.ts';
import { subSlices } from './planning.ts';

describe('PRD planning', () => {
  const slice = (n: number) => ({ title: `Part ${n}`, plan_markdown: `do ${n}`, estimated_files: [`f${n}`] });
  const plan = (files: number, splits: number) =>
    PlannerOutputSchema.parse({
      plan_markdown: 'plan',
      estimated_files: Array.from({ length: files }, (_, i) => `src/${i}.ts`),
      ux_relevant: false,
      split_recommendations: Array.from({ length: splits }, (_, i) => slice(i + 1)),
    });

  it('defaults split_recommendations to none and caps them at 1000', () => {
    expect(
      PlannerOutputSchema.parse({ plan_markdown: 'p', estimated_files: [], ux_relevant: true })
        .split_recommendations,
    ).toEqual([]);
    expect(plan(20, 7).split_recommendations).toHaveLength(7);
    expect(() => plan(20, 1001)).toThrow();
  });

  it('splits only when the plan exceeds max_files and names at least two slices', () => {
    expect(subSlices(plan(8, 2), 8)).toBeNull();
    expect(subSlices(plan(9, 1), 8)).toBeNull();
    expect(subSlices(plan(9, 2), 8)?.map((s) => s.title)).toEqual(['Part 1', 'Part 2']);
  });
});
