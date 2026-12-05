import { z } from 'zod';
import type { OwnershipRules, Policy } from './policy.ts';

/** config_json of a github_issues / github_prs source; repo defaults to the project's repository. */
export const GithubSourceConfigSchema = z
  .object({
    repo: z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/, 'owner/name')
      .optional(),
  })
  .strict();
export type GithubSourceConfig = z.infer<typeof GithubSourceConfigSchema>;

/** config_json of a jira source. Credentials never live here: they come from the worker env. */
export const JiraSourceConfigSchema = z
  .object({
    project_key: z.string().regex(/^[A-Z][A-Z0-9_]+$/),
    jql: z.string().min(1).optional(),
  })
  .strict();
export type JiraSourceConfig = z.infer<typeof JiraSourceConfigSchema>;

/** Ownership filter (doc 01 §4.3): an empty assignee list means everyone. */
export function isOwned(
  rules: OwnershipRules,
  item: { labels: readonly string[]; assignees: readonly string[] },
): boolean {
  if (
    rules.allowed_assignees.length > 0 &&
    !item.assignees.some((a) => rules.allowed_assignees.includes(a))
  ) {
    return false;
  }
  if (!rules.required_labels.every((l) => item.labels.includes(l))) return false;
  return !item.labels.some((l) => rules.excluded_labels.includes(l));
}

/** Ecosystem from a Dependabot branch such as dependabot/npm_and_yarn/lodash-4.17.21. */
export function dependabotEcosystem(branch: string): string | null {
  return /^dependabot\/([^/]+)\//.exec(branch)?.[1] ?? null;
}

export type DependabotItem = { id: string; branch: string; labels: readonly string[]; createdAt: Date };

/**
 * Groups queued Dependabot PRs by ecosystem. A group is due once its oldest PR passed the
 * cool-down, at once in immediate mode, or at once when a PR carries a security label.
 * shortcut: bundle_by groups by ecosystem only, not by semver minor; refine when batches get too big.
 */
export function dependabotGroups(
  items: readonly DependabotItem[],
  deps: Policy['dependencies'],
  now: Date,
): { ecosystem: string; itemIds: string[]; due: boolean }[] {
  const groups = new Map<string, DependabotItem[]>();
  for (const item of items) {
    const eco = dependabotEcosystem(item.branch) ?? 'unknown';
    groups.set(eco, [...(groups.get(eco) ?? []), item]);
  }
  const cooldownMs = deps.cooldown_hours * 3_600_000;
  return [...groups].map(([ecosystem, group]) => {
    const oldest = Math.min(...group.map((i) => i.createdAt.getTime()));
    const security =
      deps.security_advisory_bypass_cooldown && group.some((i) => i.labels.includes('security'));
    const due = deps.mode === 'immediate' || security || now.getTime() - oldest >= cooldownMs;
    return { ecosystem, itemIds: group.map((i) => i.id), due };
  });
}

/** preserve mode: new items of one poll that share a label become one PENDING suggestion per label. */
export function groupingSuggestions(
  items: readonly { id: string; labels: readonly string[] }[],
): { label: string; itemIds: string[] }[] {
  const byLabel = new Map<string, string[]>();
  for (const item of items) for (const l of item.labels) byLabel.set(l, [...(byLabel.get(l) ?? []), item.id]);
  return [...byLabel].filter(([, ids]) => ids.length > 1).map(([label, itemIds]) => ({ label, itemIds }));
}

type AdfNode = { type?: string; text?: string; attrs?: { language?: string }; content?: unknown[] };

/** Jira's ADF description as plain markdown: blocks become paragraphs, code blocks stay fenced. */
export function adfToMarkdown(node: unknown): string {
  return blocks(node).join('\n\n');
}

function blocks(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (!node || typeof node !== 'object') return [];
  const n = node as AdfNode;
  const inline = () => (n.content ?? []).map(inlineText).join('');
  switch (n.type) {
    case 'paragraph':
    case 'heading':
      return [inline()];
    case 'codeBlock':
      return [`\`\`\`${n.attrs?.language ?? ''}\n${inline()}\n\`\`\``];
    case 'listItem':
      return [`- ${(n.content ?? []).flatMap(blocks).join('\n  ')}`];
    case 'bulletList':
    case 'orderedList':
      return [(n.content ?? []).flatMap(blocks).join('\n')];
    default:
      return (n.content ?? []).flatMap(blocks);
  }
}

function inlineText(node: unknown): string {
  const n = (node ?? {}) as AdfNode;
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  return (n.content ?? []).map(inlineText).join('');
}
