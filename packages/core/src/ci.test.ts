import { describe, expect, it } from 'vitest';
import { ciState } from './ci.ts';

const run = (name: string, status: string, conclusion: string | null = null) => ({
  name,
  status,
  conclusion,
});

describe('ciState', () => {
  it('reads none, pending, passed and failed from the check runs', () => {
    expect(ciState([]).state).toBe('none');
    expect(ciState([run('test', 'in_progress'), run('lint', 'completed', 'success')]).state).toBe('pending');
    expect(ciState([run('test', 'completed', 'success'), run('auto', 'completed', 'skipped')]).state).toBe(
      'passed',
    );
    const ci = ciState([run('test', 'completed', 'failure'), run('lint', 'queued')]);
    expect(ci).toMatchObject({ state: 'failed', failed: [{ name: 'test' }] });
    expect(ciState([run('x', 'completed', 'timed_out')]).state).toBe('failed');
    expect(ciState([run('test', 'completed', 'cancelled')]).state).toBe('pending');
    expect(ciState([{ ...run('test', 'completed', 'cancelled'), noRunner: true }]).state).toBe('passed');
  });
});
