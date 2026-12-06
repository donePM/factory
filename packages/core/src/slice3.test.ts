import { describe, expect, it } from 'vitest';
import { reviewVerdict, uxReviewRequired } from './gates.ts';
import {
  adfToMarkdown,
  dependabotBump,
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

  it('bundles Dependabot PRs that passed their own cool-down, majors alone', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    const deps = parsePolicy({}).dependencies;
    const pr = (id: string, branch: string, title: string, h: number, labels: string[] = []) => ({
      id,
      branch: `dependabot/${branch}`,
      title,
      labels,
      createdAt: hoursAgo(h),
    });
    const items = [
      pr('a', 'npm_and_yarn/lodash-4.17.21', 'Bump lodash from 4.17.20 to 4.17.21', 50),
      pr('b', 'npm_and_yarn/vite-7.1.0', 'Bump vite from 7.0.1 to 7.1.0', 49),
      pr('c', 'npm_and_yarn/react-19.0.0', 'Bump react from 18.3.1 to 19.0.0', 60),
      pr('d', 'npm_and_yarn/zod-4.1.0', 'Bump zod from 4.0.0 to 4.1.0', 1),
      pr('e', 'composer/laravel-12.1', 'Bump laravel/framework from 12.0 to 12.1', 1),
    ];
    expect(dependabotEcosystem(items[0]?.branch ?? '')).toBe('npm_and_yarn');
    expect(dependabotBump('Bump the npm group with 3 updates')).toBeNull();
    expect(dependabotGroups(items, deps, now)).toEqual([
      { ecosystem: 'npm_and_yarn', itemIds: ['a', 'b'] },
      { ecosystem: 'npm_and_yarn', itemIds: ['c'] },
    ]);
    expect(dependabotGroups(items, { ...deps, bundle_by: 'ecosystem' }, now)).toEqual([
      { ecosystem: 'npm_and_yarn', itemIds: ['a', 'b', 'c'] },
    ]);
    const sec = [{ ...items[4], labels: ['security'] }] as typeof items;
    expect(dependabotGroups(sec, deps, now)).toEqual([{ ecosystem: 'composer', itemIds: ['e'] }]);
    expect(dependabotGroups(sec, { ...deps, security_advisory_bypass_cooldown: false }, now)).toEqual([]);
    expect(dependabotGroups(items.slice(3), { ...deps, mode: 'immediate' }, now)).toHaveLength(2);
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
