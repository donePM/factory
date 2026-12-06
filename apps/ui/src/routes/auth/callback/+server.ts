import {
  isAllowed,
  loginFromCode,
  SESSION_COOKIE,
  SESSION_SECONDS,
  STATE_COOKIE,
  sameSecret,
  signSession,
} from '@factory/app/api';
import { error, redirect } from '@sveltejs/kit';
import { secureCookie, uiAuth } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, cookies }) => {
  const auth = uiAuth();
  if (!auth) redirect(303, '/');
  const expected = cookies.get(STATE_COOKIE);
  cookies.delete(STATE_COOKIE, { path: '/auth' });
  const code = url.searchParams.get('code');
  if (!code || !sameSecret(url.searchParams.get('state') ?? undefined, expected)) {
    error(400, 'login expired or not started here, try again');
  }
  const login = await loginFromCode(auth, code, `${url.origin}/auth/callback`).catch(() => null);
  if (!login) error(502, 'GitHub did not confirm the login, try again');
  if (!isAllowed(auth, login)) error(403, `${login} is not on FACTORY_UI_ALLOWED_USERS`);
  cookies.set(SESSION_COOKIE, signSession(auth, login), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(url),
    maxAge: SESSION_SECONDS,
  });
  redirect(303, '/');
};
