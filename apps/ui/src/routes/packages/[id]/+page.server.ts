import { existsSync } from 'node:fs';
import {
  approvePackage,
  cancelPackage,
  diffStat,
  findPackage,
  HumanActionError,
  IllegalTransitionError,
  listReviews,
  listTransitions,
  RESET_TARGETS,
  resetPackage,
  retryPackage,
} from '@factory/app/api';
import { error, fail } from '@sveltejs/kit';
import { actor, db } from '#lib/server/db.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
  const pkg = await findPackage(db(), params.id);
  if (!pkg) error(404, 'package not found');
  const hasWorktree = pkg.worktree_path !== null && existsSync(pkg.worktree_path);
  return {
    pkg,
    transitions: await listTransitions(db(), pkg.id),
    reviews: await listReviews(db(), pkg.id),
    // The diff is read from the shared worktree; it may be mid-rebase, so a failure only hides it.
    diff: hasWorktree
      ? await diffStat(pkg.worktree_path as string, pkg.target_branch).catch(() => null)
      : null,
  };
};

/** Runs a human action and turns refusals into a form error instead of a 500. */
async function act(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof HumanActionError || e instanceof IllegalTransitionError)
      return fail(400, { error: e.message });
    throw e;
  }
}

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
};
