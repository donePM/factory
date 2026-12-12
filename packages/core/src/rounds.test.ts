import { describe, expect, it } from 'vitest';
import { causeLine, roundGroups } from './rounds.ts';

const t = (to_state: string, reason_code: string, summary: string | null = null) => ({
  to_state,
  reason_code,
  summary,
});

describe('roundGroups', () => {
  it('splits by round, merges repeated failures, newest first', () => {
    const h = [
      t('READY', 'BUNDLED'),
      t('IMPLEMENTING', 'STARTED'),
      t('VERIFYING_LOCAL', 'AGENT_DONE'),
      t('IMPLEMENTING', 'VERIFY_FAILED', 'typecheck failed'),
      t('VERIFYING_LOCAL', 'AGENT_DONE'),
      t('IMPLEMENTING', 'VERIFY_FAILED', 'typecheck failed'),
      t('VERIFYING_LOCAL', 'AGENT_DONE'),
      t('ESCALATED', 'BUDGET_EXHAUSTED'),
    ];
    const g = roundGroups(h);
    expect(g.map((x) => [x.from, x.to, x.steps.length])).toEqual([
      [3, 3, 2],
      [1, 2, 4],
      [0, 0, 2],
    ]);
    expect(g[1]?.failure?.summary).toBe('typecheck failed');
    expect(g[2]?.failure).toBeNull();
  });

  it('keeps rounds apart across an escalation', () => {
    const fail = () => [
      t('VERIFYING_LOCAL', 'AGENT_DONE'),
      t('ESCALATED', 'BUDGET_EXHAUSTED'),
      t('IMPLEMENTING', 'HUMAN_RETRY'),
    ];
    const g = roundGroups([t('IMPLEMENTING', 'STARTED'), ...fail(), ...fail()]);
    expect(g.map((x) => [x.from, x.to])).toEqual([
      [2, 2],
      [1, 1],
      [0, 0],
    ]);
  });
});

describe('causeLine', () => {
  it('picks the last error line', () => {
    expect(
      causeLine('$ make app\nerror: could not fetch\n  fatal: no route\nmake: *** Error 1\n[exit 2]'),
    ).toBe('fatal: no route');
    expect(causeLine('x\nmake: *** [app] Error 1')).toBe('make: *** [app] Error 1');
    expect(causeLine('all good\n')).toBe('all good');
  });
});
