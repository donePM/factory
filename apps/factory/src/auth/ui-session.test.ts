import { describe, expect, it } from 'vitest';
import {
  authorizeUrl,
  loadUiAuth,
  loginFromCode,
  readSession,
  sameSecret,
  signSession,
} from './ui-session.ts';

const env = {
  GITHUB_APP_CLIENT_ID: 'Iv1.abc',
  GITHUB_APP_CLIENT_SECRET: 'cs',
  FACTORY_SESSION_SECRET: 'x'.repeat(32),
  FACTORY_UI_ALLOWED_USERS: 'Alice, bob',
};

describe('ui login', () => {
  it('is off without a client id and refuses a half setup', () => {
    expect(loadUiAuth({})).toBeUndefined();
    expect(() => loadUiAuth({ ...env, FACTORY_UI_ALLOWED_USERS: ' , ' })).toThrow(/FACTORY_UI_ALLOWED_USERS/);
    expect(() => loadUiAuth({ ...env, FACTORY_SESSION_SECRET: 'short' })).toThrow(/32/);
    expect(() => loadUiAuth({ ...env, GITHUB_APP_CLIENT_SECRET: undefined })).toThrow(/CLIENT_SECRET/);
    expect(loadUiAuth(env)?.allowedUsers).toEqual(new Set(['alice', 'bob']));
  });

  it('accepts only a signed, unexpired session of a user still on the allowlist', () => {
    const auth = loadUiAuth(env);
    if (!auth) throw new Error('auth');
    const now = Date.parse('2026-12-06T10:00:00Z');
    const v = signSession(auth, 'alice', now);
    expect(readSession(auth, v, now + 1000)).toBe('alice');
    expect(readSession(auth, v, now + 13 * 3600_000)).toBeNull();
    const [body] = v.split('.');
    const forged = `${Buffer.from(JSON.stringify({ login: 'bob', exp: now * 2 })).toString('base64url')}.${v.split('.')[1]}`;
    expect(readSession(auth, forged, now)).toBeNull();
    expect(readSession(auth, `${body}.`, now)).toBeNull();
    expect(readSession(auth, undefined, now)).toBeNull();
    expect(readSession({ ...auth, sessionSecret: 'y'.repeat(32) }, v, now)).toBeNull();
    expect(readSession({ ...auth, allowedUsers: new Set(['bob']) }, v, now)).toBeNull();
  });

  it('builds the authorize url and trades the code for the login only', async () => {
    const auth = loadUiAuth(env);
    if (!auth) throw new Error('auth');
    const url = new URL(authorizeUrl(auth, 'http://127.0.0.1:8080/auth/callback', 'st'));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'Iv1.abc',
      redirect_uri: 'http://127.0.0.1:8080/auth/callback',
      state: 'st',
      allow_signup: 'false',
    });
    const seen: string[] = [];
    const http: typeof fetch = async (u, init) => {
      seen.push(`${init?.method ?? 'GET'} ${u} ${new Headers(init?.headers).get('authorization') ?? ''}`);
      if (String(u).endsWith('/access_token'))
        return Response.json({ access_token: 'ut', token_type: 'bearer' });
      return Response.json({ login: 'Alice', id: 1 });
    };
    expect(await loginFromCode(auth, 'c', 'http://127.0.0.1:8080/auth/callback', http)).toBe('Alice');
    expect(seen).toEqual([
      'POST https://github.com/login/oauth/access_token ',
      'GET https://api.github.com/user Bearer ut',
    ]);
    const denied: typeof fetch = async () => Response.json({ error: 'bad_verification_code' });
    await expect(loginFromCode(auth, 'c', 'r', denied)).rejects.toThrow(/login failed/);
  });

  it('compares secrets in constant time and rejects empty ones', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'ab')).toBe(false);
    expect(sameSecret(undefined, undefined)).toBe(false);
  });
});
