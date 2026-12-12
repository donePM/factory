import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  approvePackage,
  cancelPackage,
  causeLine,
  diffPatch,
  diffStat,
  FLOW,
  findPackage,
  findProject,
  isFailure,
  listPackages,
  listReviews,
  listTransitions,
  liveActivity,
  markMerged,
  mergePackage,
  parsePolicy,
  RESET_TARGETS,
  rescopePackage,
  resetPackage,
  resumeAfterFix,
  retryPackage,
  roundGroups,
  splitPackage,
  stageOf,
} from '@factory/app/api';
import { error, fail } from '@sveltejs/kit';
import { act } from '#lib/server/act.ts';
import { actor, db } from '#lib/server/db.ts';
import { findingsOf, rounds, why } from '#lib/server/why.ts';
import type { Actions, PageServerLoad } from './$types';

const pick = ({ key, kind }: { key: string; kind: string }) => ({ stage: key, kind });

export const load: PageServerLoad = async ({ params }) => {
  const pkg = await findPackage(db(), params.id);
  if (!pkg) error(404, 'package not found');
  const hasWorktree = pkg.worktree_path !== null && existsSync(pkg.worktree_path);
  const dataDir = process.env.FACTORY_DATA_DIR;
  const transitions = await listTransitions(db(), pkg.id);
  const stage = stageOf(pkg.state, transitions.at(-1)?.reason_code === 'SPLIT');
  const open = (s: typeof pkg.state) => stageOf(s).kind !== 'end';
  const project = await findProject(db(), pkg.project_id);
  const siblings = await listPackages(db(), pkg.project_id);
  return {
    pkg,
    tokenBudget: parsePolicy(project?.policy_json).budgets.max_tokens_per_package ?? null,
    roundBudget: parsePolicy(project?.policy_json).budgets.max_implement_attempts,
    stage: { key: stage.key, kind: stage.kind },
    main: FLOW.filter((f) => f.kind === 'main').map((f) => f.key),
    // READY is held only briefly to check whether it may start.
    active: pkg.state !== 'READY' && !!pkg.lease_expires_at && pkg.lease_expires_at.getTime() > Date.now(),
    live: dataDir ? await liveActivity(dataDir, pkg.id) : null,
    why: await why(pkg, transitions),
    round: rounds(pkg),
    findings: findingsOf(transitions.findLast((t) => findingsOf(t).length > 0)),
    dependents: siblings
      .filter((d) => d.depends_on_package_ids.includes(pkg.id) && open(d.state))
      .map((d) => d.title),
    dependsOn: siblings
      .filter((d) => pkg.depends_on_package_ids.includes(d.id))
      .map((d) => ({ id: d.id, title: d.title, ...pick(stageOf(d.state)) })),
    // Grouped by round, newest first; each step knows which stage ended (`ended`) and which it led to (`stage`).
    groups: roundGroups(
      transitions.map((t) => ({
        ...t,
        ended: t.from_state ? stageOf(t.from_state).key : 'ready',
        stage: stageOf(t.to_state, t.reason_code === 'SPLIT').key,
        failed: isFailure(t.reason_code),
        // A retry repeats the findings it answers; they show once, at the review that raised them.
        findings: t.reason_code === 'HUMAN_RETRY' ? [] : findingsOf(t),
      })),
    ),
    cause: causeLine(
      (pkg.escalation_context_json as { last?: { log_tail?: string } } | null)?.last?.log_tail ?? '',
    ),
    // Every log the runs left, newest first; agent logs open as a readable transcript.
    logs: dataDir
      ? (await readdir(join(dataDir, 'artifacts', `pkg-${pkg.id}`)).catch(() => []))
          .filter((f) => f.endsWith('.log'))
          .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      : [],
    reviews: await listReviews(db(), pkg.id),
    // The diff is read from the shared worktree; it may be mid-rebase, so a failure only hides it.
    diff: hasWorktree
      ? await diffStat(pkg.worktree_path as string, pkg.target_branch).catch(() => null)
      : null,
    patch: hasWorktree
      ? await diffPatch(pkg.worktree_path as string, pkg.target_branch).catch(() => null)
      : null,
  };
};

const note = (f: FormData) => String(f.get('note') ?? '').trim() || undefined;

export const actions: Actions = {
  approve: ({ params, locals }) => act(() => approvePackage(db(), params.id, actor(locals))),
  retry: async ({ params, request, locals }) => {
    const f = await request.formData();
    return act(() => retryPackage(db(), params.id, actor(locals), note(f)));
  },
  reset: async ({ params, request, locals }) => {
    const f = await request.formData();
    const to = RESET_TARGETS.find((t) => t === f.get('to'));
    if (!to) return fail(400, { error: 'choose READY or IMPLEMENTING' });
    return act(() => resetPackage(db(), params.id, actor(locals), to, note(f)));
  },
  abort: ({ params, locals }) => act(() => cancelPackage(db(), params.id, actor(locals))),
  merge: ({ params, locals }) => act(() => mergePackage(db(), params.id, actor(locals))),
  merged: ({ params, locals }) => act(() => markMerged(db(), params.id, actor(locals))),
  rescope: async ({ params, request, locals }) => {
    const f = await request.formData();
    return act(() => rescopePackage(db(), params.id, actor(locals), String(f.get('plan') ?? '')));
  },
  split: async ({ params, request, locals }) => {
    const f = await request.formData();
    return act(() => splitPackage(db(), params.id, actor(locals), String(f.get('slices') ?? '')));
  },
  resume: ({ params, locals }) => act(() => resumeAfterFix(db(), params.id, actor(locals))),
};
