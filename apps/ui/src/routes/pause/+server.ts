import { setPause } from '@factory/app/api';
import { redirect } from '@sveltejs/kit';
import { actor, db } from '#lib/server/db.ts';
import type { RequestHandler } from './$types';

// POST only, like logout: SvelteKit's origin check keeps other sites from pausing the factory.
export const POST: RequestHandler = async ({ request, locals }) => {
  const f = await request.formData();
  await setPause(db(), f.get('pause') === '1' ? actor(locals) : null);
  // Back to the page the button was on; only its path, never another host.
  const back = String(f.get('back') ?? '/');
  redirect(303, back.startsWith('/') && !back.startsWith('//') ? back : '/');
};
