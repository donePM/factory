import { describe, expect, it } from 'vitest';
import { decideMerge } from './automerge.ts';
import { AttemptCountersSchema, bump, exhaustedBudget, isTimedOut, tokensExhausted } from './budgets.ts';
import { CoderOutputSchema } from './contracts.ts';
import { parseCommands, parsePolicy } from './policy.ts';
import { literalPrefix, packageScope, scopesOverlap } from './scope.ts';
import { securityVerdict } from './security.ts';

describe('policy', () => {
  it('fills every documented default from an empty object', () => {
    const p = parsePolicy({});
    expect(p.budgets.max_implement_attempts).toBe(3);
    expect(p.budgets.package_timeout_minutes).toBe(45);
    expect(p.pr_and_integration.auto_merge.enabled).toBe(true);
    expect(p.pr_and_integration.auto_merge.allowed_loop_types).toEqual(['SMALL_TASK', 'DEPENDABOT_BATCH']);
    expect(p.gates.ui_path_patterns).toContain('*.vue');
  });

  it('keeps partial overrides and defaults the rest', () => {
    const p = parsePolicy({ budgets: { max_rebase_attempts: 5 } });
    expect(p.budgets.max_rebase_attempts).toBe(5);
    expect(p.budgets.max_implement_attempts).toBe(3);
  });

  it('rejects invalid values', () => {
    expect(() => parsePolicy({ budgets: { max_implement_attempts: 0 } })).toThrow();
    expect(() =>
      parsePolicy({ pr_and_integration: { auto_merge: { allowed_loop_types: ['NOPE'] } } }),
    ).toThrow();
  });

  it('parses commands strictly with a default timeout', () => {
    expect(parseCommands({ test: 'php artisan test' })).toEqual({
      test: 'php artisan test',
      step_timeout_seconds: 600,
    });
    expect(() => parseCommands({ tset: 'typo' })).toThrow();
  });
});

describe('decideMerge', () => {
  const policy = parsePolicy({});

  it('auto-merges a small task without protected paths', () => {
    expect(
      decideMerge({
        policy,
        loopType: 'SMALL_TASK',
        changedFiles: ['app/Foo.php'],
        linesChanged: 1,
        approved: false,
      }),
    ).toEqual({ merge: true, reason: 'auto_merge' });
  });

  it('asks a human for protected paths', () => {
    const d = decideMerge({
      policy,
      loopType: 'SMALL_TASK',
      changedFiles: ['app/Foo.php', 'database/migrations/2026_01_01_create.php'],
      linesChanged: 1,
      approved: false,
    });
    expect(d).toEqual({
      merge: false,
      reason: 'protected_paths',
      paths: ['database/migrations/2026_01_01_create.php'],
    });
  });

  it('asks a human for a loop type outside the allow list or with auto-merge off', () => {
    expect(
      decideMerge({ policy, loopType: 'PRD_FEATURE', changedFiles: [], linesChanged: 1, approved: false })
        .merge,
    ).toBe(false);
    const off = parsePolicy({ pr_and_integration: { auto_merge: { enabled: false } } });
    expect(
      decideMerge({
        policy: off,
        loopType: 'SMALL_TASK',
        changedFiles: [],
        linesChanged: 1,
        approved: false,
      }),
    ).toMatchObject({
      reason: 'auto_merge_disabled',
    });
  });

  it('asks a human when the diff exceeds the size guardrails', () => {
    const files = Array.from({ length: 9 }, (_, i) => `app/F${i}.php`);
    expect(
      decideMerge({ policy, loopType: 'SMALL_TASK', changedFiles: files, linesChanged: 9, approved: false }),
    ).toEqual({ merge: false, reason: 'pr_too_large', paths: [] });
    expect(
      decideMerge({
        policy,
        loopType: 'SMALL_TASK',
        changedFiles: ['app/Foo.php'],
        linesChanged: 401,
        approved: false,
      }),
    ).toMatchObject({ reason: 'pr_too_large' });
    expect(
      decideMerge({
        policy,
        loopType: 'SMALL_TASK',
        changedFiles: files.slice(0, 8),
        linesChanged: 400,
        approved: false,
      }),
    ).toEqual({ merge: true, reason: 'auto_merge' });
    expect(
      decideMerge({ policy, loopType: 'SMALL_TASK', changedFiles: files, linesChanged: 401, approved: true }),
    ).toEqual({ merge: true, reason: 'human_approved' });
  });

  it('merges after human approval regardless of policy', () => {
    const off = parsePolicy({ pr_and_integration: { auto_merge: { enabled: false } } });
    expect(
      decideMerge({
        policy: off,
        loopType: 'SMALL_TASK',
        changedFiles: ['database/migrations/x.php'],
        linesChanged: 1,
        approved: true,
      }),
    ).toEqual({ merge: true, reason: 'human_approved' });
  });
});

describe('budgets', () => {
  const budgets = parsePolicy({}).budgets;

  it('allows implement attempts up to the max', () => {
    let c = AttemptCountersSchema.parse({});
    expect(exhaustedBudget(c, budgets)).toBeNull();
    c = bump(bump(c, 'implement'), 'implement');
    expect(exhaustedBudget(c, budgets)).toBeNull();
    c = bump(c, 'implement');
    expect(exhaustedBudget(c, budgets)).toBe('implement');
  });

  it('escalates once rebase attempts exceed the max', () => {
    const c = AttemptCountersSchema.parse({ rebase: 3 });
    expect(exhaustedBudget(c, budgets)).toBe('rebase');
    expect(exhaustedBudget(AttemptCountersSchema.parse({ rebase: 2 }), budgets)).toBeNull();
  });

  it('escalates on the max_security_rejections-th security failure', () => {
    expect(exhaustedBudget(AttemptCountersSchema.parse({ security: 1 }), budgets)).toBeNull();
    expect(exhaustedBudget(AttemptCountersSchema.parse({ security: 2 }), budgets)).toBe('security');
    expect(exhaustedBudget(AttemptCountersSchema.parse({ review: 1 }), budgets)).toBeNull();
    expect(exhaustedBudget(AttemptCountersSchema.parse({ review: 2 }), budgets)).toBe('review');
  });

  it('limits tokens only when max_tokens_per_package is set', () => {
    expect(tokensExhausted(10_000_000, budgets)).toBe(false);
    const capped = parsePolicy({ budgets: { max_tokens_per_package: 1000 } }).budgets;
    expect(tokensExhausted(999, capped)).toBe(false);
    expect(tokensExhausted(1000, capped)).toBe(true);
  });

  it('times out after package_timeout_minutes', () => {
    const start = new Date('2026-01-01T10:00:00Z');
    expect(isTimedOut(start, new Date('2026-01-01T10:45:00Z'), budgets)).toBe(false);
    expect(isTimedOut(start, new Date('2026-01-01T10:45:01Z'), budgets)).toBe(true);
    expect(isTimedOut(null, new Date(), budgets)).toBe(false);
  });
});

describe('scope', () => {
  it('extracts the literal prefix', () => {
    expect(literalPrefix('app/Domain/Auth/**')).toBe('app/Domain/Auth');
    expect(literalPrefix('*.vue')).toBe('');
    expect(literalPrefix('./src/components/*.tsx')).toBe('src/components');
  });

  it('detects overlap by prefix and ignores empty hints', () => {
    expect(scopesOverlap(['app/Domain/**'], ['app/Domain/Auth/**'])).toBe(true);
    expect(scopesOverlap(['app/Domain/Auth/**'], ['app/Domain/Billing/**'])).toBe(false);
    expect(scopesOverlap(['app/Http/**'], ['app/HttpClient/**'])).toBe(false);
    expect(scopesOverlap([], ['app/**'])).toBe(false);
    expect(scopesOverlap(['*.css'], ['app/x.php'])).toBe(true);
  });

  it('adds the estimated files of a plan to the scope hints', () => {
    expect(packageScope({ scope_hints_json: ['app/**'], estimated_files_json: ['db/1.sql'] })).toEqual([
      'app/**',
      'db/1.sql',
    ]);
    expect(packageScope({ scope_hints_json: [], estimated_files_json: null })).toEqual([]);
  });
});

describe('contracts', () => {
  it('validates the coder output', () => {
    expect(CoderOutputSchema.parse({ summary: 'did it', changed_files: ['a'] }).notes).toBe('');
    expect(() => CoderOutputSchema.parse({ summary: '', changed_files: [] })).toThrow();
  });
});

describe('securityVerdict', () => {
  const medium = { severity: 'MEDIUM', file: 'a.php', line: 1, category: 'xss', fix_hint: 'escape' } as const;
  const high = { ...medium, severity: 'HIGH' } as const;

  it('strict fails on any finding or a FAIL decision', () => {
    expect(securityVerdict({ decision: 'PASS', findings: [] }, 'strict')).toEqual({
      fail: false,
      blocking: [],
    });
    expect(securityVerdict({ decision: 'PASS', findings: [medium] }, 'strict')).toEqual({
      fail: true,
      blocking: [medium],
    });
    expect(securityVerdict({ decision: 'FAIL', findings: [] }, 'strict').fail).toBe(true);
  });

  it('standard fails only on HIGH or CRITICAL findings', () => {
    expect(securityVerdict({ decision: 'FAIL', findings: [medium] }, 'standard')).toEqual({
      fail: false,
      blocking: [],
    });
    expect(securityVerdict({ decision: 'PASS', findings: [medium, high] }, 'standard')).toEqual({
      fail: true,
      blocking: [high],
    });
  });
});
