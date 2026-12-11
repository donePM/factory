import { jsonField } from './act.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const text = (f: FormData, name: string) => String(f.get(name) ?? '').trim();
/** "a, b ,c" → ['a','b','c']. */
export const list = (f: FormData, name: string) =>
  text(f, name)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Builds a source's config and ownership rules from the plain form fields; fields the form does not
 * show (recheck_ownership_before_implement) keep their current value. Zod checks the result later.
 */
export function sourceFields(f: FormData, type: string, cur: { config?: unknown; ownership?: unknown } = {}) {
  const repo = text(f, 'repo');
  const jql = text(f, 'jql');
  const config =
    type === 'jira'
      ? { project_key: text(f, 'project_key').toUpperCase(), ...(jql ? { jql } : {}) }
      : repo
        ? { repo }
        : {};
  const ownership: Obj = {
    ...obj(cur.ownership),
    required_labels: list(f, 'required_labels'),
    excluded_labels: list(f, 'excluded_labels'),
    allowed_assignees: list(f, 'allowed_assignees'),
  };
  return { config, ownership };
}

/** The policy JSON from the developer field, with the plain fields of the form laid over it. */
export function policyFields(f: FormData): Obj {
  const policy = obj(jsonField(f, 'policy'));
  const pr = obj(policy.pr_and_integration);
  const budgets = obj(policy.budgets);
  const prs = text(f, 'max_open_factory_prs');
  // Number fields left empty keep the JSON value.
  const nums = Object.fromEntries(
    ['max_implement_attempts', 'max_security_rejections', 'max_review_rejections']
      .map((k) => [k, text(f, k)])
      .filter(([, v]) => v)
      .map(([k, v]) => [k, Number(v)]),
  );
  return {
    ...policy,
    pr_and_integration: {
      ...pr,
      ...(prs ? { max_open_factory_prs: Number(prs) } : {}),
      auto_merge: { ...obj(pr.auto_merge), enabled: f.get('auto_merge') === 'on' },
    },
    budgets: { ...budgets, ...nums },
    tracker: {
      ...obj(policy.tracker),
      assignee: text(f, 'assignee'),
      on_done: f.get('close_done') === 'on' ? 'close' : 'comment',
    },
  };
}
