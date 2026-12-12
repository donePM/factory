import { describe, expect, it } from 'vitest';
import { PlannerOutputSchema } from './contracts.ts';
import { replan, subSlices } from './planning.ts';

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

  const size = { max_files: 8, max_lines_changed: 400 };
  const est = (files: number, lines?: number) => ({
    estimated_files: Array.from({ length: files }, (_, i) => `f${i}`),
    estimated_lines: lines,
  });

  it('splits only when the plan exceeds max_files or max_lines_changed and names at least two slices', () => {
    expect(subSlices(plan(8, 2), size)).toBeNull();
    expect(subSlices(plan(9, 1), size)).toBeNull();
    expect(subSlices(plan(9, 2), size)?.map((s) => s.title)).toEqual(['Part 1', 'Part 2']);
    expect(subSlices({ ...plan(3, 2), estimated_lines: 400 }, size)).toBeNull();
    expect(subSlices({ ...plan(3, 2), estimated_lines: 830 }, size)).toHaveLength(2);
  });

  it('plans a slice again only while it is too big and smaller than its parent', () => {
    expect(replan(est(9, 100), est(12, 100), size)).toBe(true);
    expect(replan(est(3, 600), est(9, 830), size)).toBe(true);
    expect(replan(est(3, 300), est(9, 830), size)).toBe(false);
    // Fewer files but more lines does not count as smaller: no endless loop.
    expect(replan(est(8, 900), est(9, 830), size)).toBe(false);
    expect(replan(est(9, 830), est(9, 830), size)).toBe(false);
  });

  it('rejects a slice that builds on itself or a later one', () => {
    const slice = (after?: number | number[]) => ({
      title: 't',
      plan_markdown: 'p',
      estimated_files: [],
      after,
    });
    const parse = (...after: (number | number[] | undefined)[]) =>
      PlannerOutputSchema.safeParse({
        plan_markdown: 'p',
        estimated_files: [],
        ux_relevant: false,
        split_recommendations: after.map(slice),
      }).success;
    expect(parse(undefined, 0, [0, 1])).toBe(true);
    expect(parse(undefined, 1)).toBe(false);
    expect(parse(0)).toBe(false);
    expect(parse(undefined, [0, 5])).toBe(false);
  });
});
