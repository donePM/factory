import { existsSync } from 'node:fs';
import {
  approvePackage,
  cancelPackage,
  diffStat,
  findPackage,
  listReviews,
  listTransitions,
  liveActivity,
  RESET_TARGETS,
  rescopePackage,
  resetPackage,
  resumeAfterFix,
  retryPackage,
  splitPackage,
  stageOf,
} from '@factory/app/api';
import { error, fail } from '@sveltejs/kit';
import { act } from '#lib/server/act.ts';
import { actor, db } from '#lib/server/db.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
  const pkg = await findPackage(db(), params.id);
  if (!pkg) error(404, 'package not found');
  const hasWorktree = pkg.worktree_path !== null && existsSync(pkg.worktree_path);
  const stage = stageOf(pkg.state);
  const dataDir = process.env.FACTORY_DATA_DIR;
  return {
    pkg,
    stage: { label: stage.label, hint: stage.hint, kind: stage.kind },
    active: !!pkg.lease_expires_at && pkg.lease_expires_at.getTime() > Date.now(),
    live: dataDir ? await liveActivity(dataDir, pkg.id) : null,
    transitions: await listTransitions(db(), pkg.id),
    reviews: await listReviews(db(), pkg.id),
    // The diff is read from the shared worktree; it may be mid-rebase, so a failure only hides it.
    diff: hasWorktree
      ? await diffStat(pkg.worktree_path as string, pkg.target_branch).catch(() => null)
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
