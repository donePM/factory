import { SESSION_COOKIE } from '@factory/app/api';
import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// POST only: SvelteKit's origin check covers it, a link on another site cannot log you out.
export const POST: RequestHandler = ({ cookies }) => {
  cookies.delete(SESSION_COOKIE, { path: '/' });
  redirect(303, '/');
};
