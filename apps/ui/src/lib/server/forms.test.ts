import { describe, expect, it } from 'vitest';
import { policyFields, sourceFields } from './forms.ts';

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe('sourceFields', () => {
  it('needs nothing for GitHub and splits label lists', () => {
    expect(sourceFields(form({ excluded_labels: 'wontfix, blocked ,' }), 'github_issues')).toEqual({
      config: {},
      ownership: { required_labels: [], excluded_labels: ['wontfix', 'blocked'], allowed_assignees: [] },
    });
  });

  it('builds the Jira config and keeps hidden ownership rules', () => {
    const r = sourceFields(form({ project_key: 'fol', jql: '' }), 'jira', {
      ownership: { recheck_ownership_before_implement: false },
    });
    expect(r.config).toEqual({ project_key: 'FOL' });
    expect(r.ownership.recheck_ownership_before_implement).toBe(false);
  });

  it('takes another repo only when given', () => {
    expect(sourceFields(form({ repo: 'acme/x' }), 'github_prs').config).toEqual({ repo: 'acme/x' });
  });
});

describe('policyFields', () => {
  it('lays the plain fields over the JSON and keeps the rest', () => {
    const p = policyFields(
      form({
        policy:
          '{"pr_and_integration":{"max_open_factory_prs":2,"auto_merge":{"enabled":true,"allowed_loop_types":[]}},"gates":{"ux_review":"never"}}',
        max_open_factory_prs: '5',
        max_implement_attempts: '',
        max_security_rejections: '4',
        assignee: ' rokde ',
        close_done: 'on',
      }),
    );
    expect(p).toEqual({
      pr_and_integration: { max_open_factory_prs: 5, auto_merge: { enabled: false, allowed_loop_types: [] } },
      gates: { ux_review: 'never' },
      budgets: { max_security_rejections: 4 },
      tracker: { assignee: 'rokde', on_done: 'close' },
    });
  });
});
