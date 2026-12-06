import { describe, expect, it } from 'vitest';
import { parseSlices } from './actions.ts';

describe('parseSlices', () => {
  it('reads title, plan and files per block', () => {
    expect(parseSlices('# One\nfiles: a.ts, b.ts\nstep 1\n\n---\nTwo\n')).toEqual([
      { title: 'One', plan_markdown: 'step 1', estimated_files: ['a.ts', 'b.ts'] },
      { title: 'Two', plan_markdown: '', estimated_files: [] },
    ]);
  });

  it('needs two slices', () => {
    expect(() => parseSlices('only\n---\n')).toThrow(/two slices/);
  });
});
