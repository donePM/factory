import { describe, expect, it } from 'vitest';
import {
  assertTransition,
  canMarkMerged,
  canReset,
  canTransition,
  IllegalTransitionError,
  PACKAGE_STATES,
} from './states.ts';

describe('state machine', () => {
  it('walks the Slice 3 happy path through the security and domain gates', () => {
    const path = [
      'READY',
      'IMPLEMENTING',
      'VERIFYING_LOCAL',
      'SECURITY_REVIEW',
      'REVIEWING',
      'AWAITING_INTEGRATION',
      'INTEGRATING',
      'COMPLETED',
    ] as const;
    for (const [i, to] of path.slice(1).entries()) {
      expect(canTransition(path[i] ?? 'READY', to)).toBe(true);
    }
  });

  it('allows the re-loops back to IMPLEMENTING', () => {
    expect(canTransition('VERIFYING_LOCAL', 'IMPLEMENTING')).toBe(true);
    expect(canTransition('INTEGRATING', 'IMPLEMENTING')).toBe(true);
    expect(canTransition('SECURITY_REVIEW', 'IMPLEMENTING')).toBe(true);
    expect(canTransition('REVIEWING', 'IMPLEMENTING')).toBe(true);
  });

  it('routes human approval back through the integrator', () => {
    expect(canTransition('INTEGRATING', 'AWAITING_HUMAN_APPROVAL')).toBe(true);
    expect(canTransition('AWAITING_HUMAN_APPROVAL', 'AWAITING_INTEGRATION')).toBe(true);
    expect(canTransition('AWAITING_HUMAN_APPROVAL', 'COMPLETED')).toBe(false);
  });

  it('can escalate, fail or cancel from every non-terminal state', () => {
    for (const from of PACKAGE_STATES) {
      const terminal = from === 'COMPLETED' || from === 'FAILED' || from === 'CANCELLED';
      for (const to of ['ESCALATED', 'FAILED', 'CANCELLED'] as const) {
        expect(canTransition(from, to)).toBe(!terminal && from !== to);
      }
    }
  });

  it('lets a human resume an escalation after a manual fix', () => {
    expect(canTransition('ESCALATED', 'VERIFYING_LOCAL')).toBe(true);
    expect(canTransition('ESCALATED', 'SECURITY_REVIEW')).toBe(false);
  });

  it('lets a human merge an escalation or mark a cancelled package as merged', () => {
    expect(canTransition('ESCALATED', 'AWAITING_INTEGRATION')).toBe(true);
    expect(canMarkMerged('CANCELLED', 'COMPLETED')).toBe(true);
    expect(canMarkMerged('ESCALATED', 'COMPLETED')).toBe(true);
    expect(canMarkMerged('FAILED', 'COMPLETED')).toBe(false);
    expect(canMarkMerged('CANCELLED', 'READY')).toBe(false);
  });

  it('never leaves a terminal state', () => {
    for (const to of PACKAGE_STATES) {
      expect(canTransition('COMPLETED', to)).toBe(false);
      expect(canTransition('FAILED', to)).toBe(false);
      expect(canTransition('CANCELLED', to)).toBe(false);
    }
  });

  it('forbids skipping verification or the security gate', () => {
    expect(canTransition('IMPLEMENTING', 'AWAITING_INTEGRATION')).toBe(false);
    expect(canTransition('READY', 'INTEGRATING')).toBe(false);
    expect(canTransition('VERIFYING_LOCAL', 'AWAITING_INTEGRATION')).toBe(false);
    expect(canTransition('SECURITY_REVIEW', 'AWAITING_INTEGRATION')).toBe(false);
    expect(() => assertTransition('IMPLEMENTING', 'COMPLETED')).toThrow(IllegalTransitionError);
  });

  it('resets any open package to READY or IMPLEMENTING, never a terminal one', () => {
    expect(canReset('INTEGRATING', 'READY')).toBe(true);
    expect(canReset('AWAITING_HUMAN_APPROVAL', 'IMPLEMENTING')).toBe(true);
    expect(canReset('IMPLEMENTING', 'IMPLEMENTING')).toBe(true);
    expect(canReset('ESCALATED', 'VERIFYING_LOCAL')).toBe(false);
    expect(canReset('COMPLETED', 'READY')).toBe(false);
  });
});
