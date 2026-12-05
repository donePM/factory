import { describe, expect, it } from 'vitest';
import { reviewVerdict, uxReviewRequired } from './gates.ts';
import {
  adfToMarkdown,
  dependabotEcosystem,
  dependabotGroups,
  GithubSourceConfigSchema,
  groupingSuggestions,
  isOwned,
  JiraSourceConfigSchema,
} from './ingest.ts';
import { OwnershipRulesSchema, parsePolicy } from './policy.ts';

describe('domain gates', () => {
  const gates = parsePolicy({}).gates;

  it('requires the UX reviewer for UI paths in any folder or a UX label', () => {
    expect(uxReviewRequired(gates, [], ['app/Http/Foo.php'])).toBe(false);
    expect(uxReviewRequired(gates, [], ['pages/deep/Login.vue'])).toBe(true);
    expect(uxReviewRequired(gates, [], ['resources/js/app.ts'])).toBe(true);
    expect(uxReviewRequired(gates, ['A11y'], ['README.md'])).toBe(true);
  });

  it('lets the policy force or switch off the UX reviewer', () => {
    expect(uxReviewRequired({ ...gates, ux_review: 'always' }, [], ['a.php'])).toBe(true);
    expect(uxReviewRequired({ ...gates, ux_review: 'never' }, ['ui'], ['a.vue'])).toBe(false);
  });

  it('passes only when every reviewer passed and tags findings with the reviewer', () => {
    const finding = { file: 'a.vue', description: 'no label', fix_hint: 'add aria-label' };
    const v = reviewVerdict([
      { kind: 'CODE_ARCH', output: { decision: 'PASSED', findings: [] } },
      { kind: 'UX_A11Y', output: { decision: 'CHANGES_REQUESTED', findings: [finding] } },
    ]);
    expect(v).toEqual({ passed: false, findings: [{ reviewer: 'UX_A11Y', ...finding }] });
    expect(reviewVerdict([{ kind: 'CODE_ARCH', output: { decision: 'PASSED', findings: [] } }]).passed).toBe(
      true,
    );
  });
});

describe('ingest rules', () => {
  it('filters by assignee, required and excluded labels', () => {
    const rules = OwnershipRulesSchema.parse({ allowed_assignees: ['bot'], required_labels: ['factory'] });
    expect(isOwned(rules, { assignees: ['bot'], labels: ['factory'] })).toBe(true);
    expect(isOwned(rules, { assignees: ['alice'], labels: ['factory'] })).toBe(false);
    expect(isOwned(rules, { assignees: ['bot'], labels: [] })).toBe(false);
    expect(isOwned(rules, { assignees: ['bot'], labels: ['factory', 'wontfix'] })).toBe(false);
    expect(isOwned(OwnershipRulesSchema.parse({}), { assignees: [], labels: [] })).toBe(true);
  });

  it('batches Dependabot PRs per ecosystem after the cool-down, at once for security or immediate', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    const deps = parsePolicy({}).dependencies;
    const items = [
      { id: 'a', branch: 'dependabot/npm_and_yarn/lodash-4.17.21', labels: [], createdAt: hoursAgo(50) },
      { id: 'b', branch: 'dependabot/npm_and_yarn/vite-7.1.0', labels: [], createdAt: hoursAgo(1) },
      { id: 'c', branch: 'dependabot/composer/laravel-12.1', labels: [], createdAt: hoursAgo(1) },
    ];
    expect(dependabotEcosystem(items[0]?.branch ?? '')).toBe('npm_and_yarn');
    expect(dependabotGroups(items, deps, now)).toEqual([
      { ecosystem: 'npm_and_yarn', itemIds: ['a', 'b'], due: true },
      { ecosystem: 'composer', itemIds: ['c'], due: false },
    ]);
    const sec = [{ ...items[2], id: 'c', labels: ['security'] }] as typeof items;
    expect(dependabotGroups(sec, deps, now)[0]?.due).toBe(true);
    expect(dependabotGroups(sec, { ...deps, security_advisory_bypass_cooldown: false }, now)[0]?.due).toBe(
      false,
    );
    expect(dependabotGroups(items.slice(2), { ...deps, mode: 'immediate' }, now)[0]?.due).toBe(true);
  });

  it('suggests groupings for items that share a label', () => {
    expect(
      groupingSuggestions([
        { id: '1', labels: ['auth', 'bug'] },
        { id: '2', labels: ['auth'] },
        { id: '3', labels: ['bug', 'auth'] },
        { id: '4', labels: ['docs'] },
      ]),
    ).toEqual([
      { label: 'auth', itemIds: ['1', '2', '3'] },
      { label: 'bug', itemIds: ['1', '3'] },
    ]);
  });

  it('validates source configs and never accepts credentials in them', () => {
    expect(GithubSourceConfigSchema.parse({ repo: 'acme/shop' })).toEqual({ repo: 'acme/shop' });
    expect(() => GithubSourceConfigSchema.parse({ repo: 'acme' })).toThrow();
    expect(() => GithubSourceConfigSchema.parse({ token: 'x' })).toThrow();
    expect(JiraSourceConfigSchema.parse({ project_key: 'SHOP' })).toEqual({ project_key: 'SHOP' });
    expect(() => JiraSourceConfigSchema.parse({ project_key: 'SHOP', api_token: 'x' })).toThrow();
  });

  it('turns a Jira ADF description into markdown text', () => {
    const adf = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Login' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Fails on' },
            { type: 'hardBreak' },
            { type: 'text', text: 'Safari.' },
          ],
        },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] },
          ],
        },
        { type: 'codeBlock', attrs: { language: 'file:src/a.txt' }, content: [{ type: 'text', text: 'hi' }] },
      ],
    };
    expect(adfToMarkdown(adf)).toBe('Login\n\nFails on\nSafari.\n\n- a\n\n```file:src/a.txt\nhi\n```');
    expect(adfToMarkdown(null)).toBe('');
    expect(adfToMarkdown('plain')).toBe('plain');
  });
});
