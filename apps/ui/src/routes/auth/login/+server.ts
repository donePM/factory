import { authorizeUrl, newOAuthState, STATE_COOKIE } from '@factory/app/api';
import { redirect } from '@sveltejs/kit';
import { secureCookie, uiAuth } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url, cookies }) => {
  const auth = uiAuth();
  if (!auth) redirect(303, '/');
  const state = newOAuthState();
  cookies.set(STATE_COOKIE, state, {
    path: '/auth',
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(url),
    maxAge: 600,
  });
  // SvelteKit's redirect() refuses external targets; GitHub is the one we mean.
  const location = authorizeUrl(auth, `${url.origin}/auth/callback`, state);
  return new Response(null, { status: 303, headers: { location } });
};
