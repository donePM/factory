import { readSession, SESSION_COOKIE } from '@factory/app/api';
import type { Handle } from '@sveltejs/kit/hooks';
import { uiAuth } from '#lib/server/auth.ts';

/** With the UI login on, every page but /auth/* needs a session of an allowlisted GitHub user. */
export const handle: Handle = async ({ event, resolve }) => {
  event.locals.user = null;
  const auth = uiAuth();
  if (!auth || event.url.pathname.startsWith('/auth/')) return resolve(event);
  const login = readSession(auth, event.cookies.get(SESSION_COOKIE));
  if (!login) {
    const read = event.request.method === 'GET' || event.request.method === 'HEAD';
    return read
      ? new Response(null, { status: 303, headers: { location: '/auth/login' } })
      : new Response('login required', { status: 401 });
  }
  event.locals.user = login;
  return resolve(event);
};
