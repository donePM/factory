import { existsSync } from 'node:fs';
import {
  AttemptCountersSchema,
  canMarkMerged,
  canReset,
  PACKAGE_STATES,
  type PackageState,
  type ResetTarget,
  TERMINAL_STATES,
} from '@factory/core';
import type pg from 'pg';
import { findPackage, HumanActionError, humanTransition, type PackageRow } from '../db/packages.ts';
import { insertSubSlices } from '../db/work-items.ts';

async function resolve(pool: pg.Pool, idOrPrefix: string): Promise<PackageRow> {
  const pkg = await findPackage(pool, idOrPrefix);
  if (!pkg) throw new HumanActionError(`package ${idOrPrefix} not found`);
  return pkg;
}

/** AWAITING_HUMAN_APPROVAL → AWAITING_INTEGRATION; the integrator then merges despite the policy. */
export async function approvePackage(pool: pg.Pool, idOrPrefix: string, actor: string): Promise<PackageRow> {
  const pkg = await resolve(pool, idOrPrefix);
  return humanTransition(pool, {
    packageId: pkg.id,
    from: ['AWAITING_HUMAN_APPROVAL'],
    to: 'AWAITING_INTEGRATION',
    actor,
    reasonCode: 'HUMAN_APPROVED',
    summary: `approved by ${actor}`,
    patch: { approved_at: new Date(), approved_by: actor },
  });
}

/** "Einfach mergen": ESCALATED → AWAITING_INTEGRATION; the integrator rebases, checks, waits for CI and merges. */
export async function mergePackage(pool: pg.Pool, idOrPrefix: string, actor: string): Promise<PackageRow> {
  const pkg = await resolve(pool, idOrPrefix);
  if (pkg.branch_name === null) throw new HumanActionError('package has no branch to merge');
  return humanTransition(pool, {
    packageId: pkg.id,
    from: ['ESCALATED'],
    to: 'AWAITING_INTEGRATION',
    actor,
    reasonCode: 'HUMAN_MERGE',
    summary: `merge requested by ${actor}`,
    patch: { approved_at: new Date(), approved_by: actor },
  });
}

/** ESCALATED or CANCELLED → COMPLETED: a human merged it outside the factory, its dependents may start. */
export async function markMerged(pool: pg.Pool, idOrPrefix: string, actor: string): Promise<PackageRow> {
  const pkg = await resolve(pool, idOrPrefix);
  return humanTransition(pool, {
    packageId: pkg.id,
    from: ['ESCALATED', 'CANCELLED'],
    to: 'COMPLETED',
    actor,
    reasonCode: 'HUMAN_MERGED_OUTSIDE',
    summary: `merged outside the factory, marked done by ${actor}`,
    edge: canMarkMerged,
  });
}

/**
 * ESCALATED → IMPLEMENTING with fresh budgets when the worktree still exists (the coder continues
 * on the branch with the last failure as context), else back to READY.
 */
export async function retryPackage(
  pool: pg.Pool,
  idOrPrefix: string,
  actor: string,
  note?: string,
): Promise<PackageRow> {
  const pkg = await resolve(pool, idOrPrefix);
  const escalation = (pkg.escalation_context_json ?? {}) as { last?: { summary?: string } };
  const last = escalation.last ?? {};
  const summary = note ?? `retry after: ${last.summary ?? 'escalation'}`;
  const keep = pkg.worktree_path !== null && existsSync(pkg.worktree_path);
  return humanTransition(pool, {
    packageId: pkg.id,
    from: ['ESCALATED'],
    to: keep ? 'IMPLEMENTING' : 'READY',
    actor,
    reasonCode: 'HUMAN_RETRY',
    summary,
    context: { ...last, reason_code: 'HUMAN_RETRY', summary },
    patch: keep
      ? {
          attempt_counters_json: AttemptCountersSchema.parse({ implement: 1 }),
          started_at: new Date(),
          approved_at: null,
          approved_by: null,
        }
      : { attempt_counters_json: AttemptCountersSchema.parse({}), approved_at: null, approved_by: null },
  });
}

/**
 * Any open state → READY (fresh start: the ready step resets the branch to the target, counters cleared)
 * or IMPLEMENTING (keeps the branch, fresh budgets, the note goes to the next coder run).
 */
export async function resetPackage(
  pool: pg.Pool,
  idOrPrefix: string,
  actor: string,
  to: ResetTarget,
  note?: string,
): Promise<PackageRow> {
  const pkg = await resolve(pool, idOrPrefix);
  if (to === 'IMPLEMENTING' && pkg.branch_name === null) {
    throw new HumanActionError('package has no branch yet, reset it to READY');
  }
  const summary = note ?? `reset to ${to} by ${actor}`;
  const open = PACKAGE_STATES.filter((s: PackageState) => !TERMINAL_STATES.includes(s));
  return humanTransition(pool, {
    packageId: pkg.id,
    from: open,
    to,
    actor,
    reasonCode: 'HUMAN_RESET',
    summary,
    context: { reason_code: 'HUMAN_RESET', summary },
    edge: canReset,
    patch: {
      attempt_counters_json: AttemptCountersSchema.parse(to === 'IMPLEMENTING' ? { implement: 1 } : {}),
      ...(to === 'IMPLEMENTING' ? { started_at: new Date() } : {}),
      approved_at: null,
      approved_by: null,
      escalation_context_json: null,
    },
  });
}

export async function cancelPackage(pool: pg.Pool, idOrPrefix: string, actor: string): Promise<PackageRow> {
  const pkg = await resolve(pool, idOrPrefix);
  const open = PACKAGE_STATES.filter((s: PackageState) => !TERMINAL_STATES.includes(s));
  return humanTransition(pool, {
    packageId: pkg.id,
    from: open,
    to: 'CANCELLED',
    actor,
    reasonCode: 'HUMAN_CANCELLED',
    summary: `cancelled by ${actor}`,
  });
}

/** "Scope verkleinern": ESCALATED → READY with a new plan; READY restarts from the target branch. */
export async function rescopePackage(
  pool: pg.Pool,
  idOrPrefix: string,
  actor: string,
  plan: string,
): Promise<PackageRow> {
  if (!plan.trim()) throw new HumanActionError('the new plan is empty');
  const pkg = await resolve(pool, idOrPrefix);
  return humanTransition(pool, {
    packageId: pkg.id,
    from: ['ESCALATED'],
    to: 'READY',
    actor,
    reasonCode: 'HUMAN_RESCOPED',
    summary: `rescoped by ${actor}`,
    context: { reason_code: 'HUMAN_RESCOPED', plan },
    patch: {
      execution_plan_markdown: plan.trim(),
      attempt_counters_json: AttemptCountersSchema.parse({}),
      escalation_context_json: null,
    },
  });
}

export type SliceDraft = { title: string; plan_markdown: string; estimated_files: string[] };

/**
 * Slices typed by a human: blocks separated by a line `---`, the first line of a block is its title,
 * the rest its plan. An optional line `files: a, b` sets the estimated files (and so the scope).
 */
export function parseSlices(text: string): SliceDraft[] {
  const slices = text
    .split(/^\s*---\s*$/m)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const [first = '', ...rest] = block.split('\n');
      const files = rest.find((l) => /^files:/i.test(l.trim()));
      return {
        title: first.replace(/^#+\s*/, '').trim(),
        plan_markdown: rest
          .filter((l) => l !== files)
          .join('\n')
          .trim(),
        estimated_files: (files?.trim().slice(6) ?? '')
          .split(',')
          .map((f) => f.trim())
          .filter(Boolean),
      };
    });
  if (slices.length < 2) throw new HumanActionError('a split needs at least two slices separated by ---');
  return slices;
}

/** "Split": ESCALATED → CANCELLED (SPLIT) plus one package per slice, in one transaction. */
export async function splitPackage(
  pool: pg.Pool,
  idOrPrefix: string,
  actor: string,
  text: string,
): Promise<PackageRow> {
  const slices = parseSlices(text);
  const pkg = await resolve(pool, idOrPrefix);
  return humanTransition(pool, {
    packageId: pkg.id,
    from: ['ESCALATED'],
    to: 'CANCELLED',
    actor,
    reasonCode: 'SPLIT',
    summary: `split by ${actor} into ${slices.length} slices`,
    context: { slices: slices.map((s) => s.title) },
    // shortcut: the parent's worktree stays on disk until a cleanup; harmless, it is never claimed again.
    also: async (client, parent) => {
      // A human split stays a chain: each slice builds on the one before.
      const chain = slices.map((s, i) => (i ? { ...s, after: i - 1 } : s));
      await insertSubSlices(client, parent, chain, parent.ux_relevant, actor);
    },
  });
}

/**
 * "Manuellen Fix übernehmen & fortsetzen": ESCALATED → VERIFYING_LOCAL. The verify step takes the
 * branch as pushed to origin by the human (doc 09 §2) and runs the checks on it.
 */
export async function resumeAfterFix(pool: pg.Pool, idOrPrefix: string, actor: string): Promise<PackageRow> {
  const pkg = await resolve(pool, idOrPrefix);
  if (pkg.branch_name === null) throw new HumanActionError('package has no branch yet, reset it to READY');
  return humanTransition(pool, {
    packageId: pkg.id,
    from: ['ESCALATED'],
    to: 'VERIFYING_LOCAL',
    actor,
    reasonCode: 'HUMAN_FIX',
    summary: `manual fix on ${pkg.branch_name} by ${actor}`,
    context: { reason_code: 'HUMAN_FIX' },
    patch: {
      attempt_counters_json: AttemptCountersSchema.parse({ implement: 1 }),
      started_at: new Date(),
      approved_at: null,
      approved_by: null,
    },
  });
}
