import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/** Login of the UI through the OAuth of the GitHub App (doc 08). Off without GITHUB_APP_CLIENT_ID. */
export type UiAuth = {
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  /** Lower-case logins; checked on every request, so removing a name ends a running session. */
  allowedUsers: ReadonlySet<string>;
};

export const SESSION_COOKIE = 'factory_session';
export const STATE_COOKIE = 'factory_oauth_state';
export const SESSION_SECONDS = 12 * 3600;

const UiAuthEnvSchema = z.object({
  GITHUB_APP_CLIENT_ID: z.string().min(1),
  GITHUB_APP_CLIENT_SECRET: z
    .string()
    .min(1, 'GITHUB_APP_CLIENT_SECRET is required with GITHUB_APP_CLIENT_ID'),
  FACTORY_SESSION_SECRET: z.string().min(32, 'FACTORY_SESSION_SECRET needs at least 32 characters'),
  FACTORY_UI_ALLOWED_USERS: z
    .string()
    .transform((s) =>
      s
        .split(',')
        .map((u) => u.trim().toLowerCase())
        .filter(Boolean),
    )
    .pipe(z.array(z.string()).min(1, 'FACTORY_UI_ALLOWED_USERS lists the GitHub logins that may use the UI')),
});

/** Throws on a half setup, so the UI refuses to start instead of running open. */
export function loadUiAuth(env: Record<string, string | undefined> = process.env): UiAuth | undefined {
  if (!env.GITHUB_APP_CLIENT_ID) return undefined;
  const e = UiAuthEnvSchema.parse({
    GITHUB_APP_CLIENT_ID: env.GITHUB_APP_CLIENT_ID,
    GITHUB_APP_CLIENT_SECRET: env.GITHUB_APP_CLIENT_SECRET ?? '',
    FACTORY_SESSION_SECRET: env.FACTORY_SESSION_SECRET ?? '',
    FACTORY_UI_ALLOWED_USERS: env.FACTORY_UI_ALLOWED_USERS ?? '',
  });
  return {
    clientId: e.GITHUB_APP_CLIENT_ID,
    clientSecret: e.GITHUB_APP_CLIENT_SECRET,
    sessionSecret: e.FACTORY_SESSION_SECRET,
    allowedUsers: new Set(e.FACTORY_UI_ALLOWED_USERS),
  };
}

const mac = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('base64url');

/** Constant-time compare of two strings (state, signature). */
export function sameSecret(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Session cookie value: the login and its expiry, signed with HMAC. Holds no GitHub token. */
export function signSession(auth: UiAuth, login: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ login, exp: now + SESSION_SECONDS * 1000 })).toString(
    'base64url',
  );
  return `${body}.${mac(auth.sessionSecret, body)}`;
}

const SessionSchema = z.object({ login: z.string().min(1), exp: z.number() });

/** The login of a valid, unexpired session whose user is still on the allowlist; else null. */
export function readSession(auth: UiAuth, value: string | undefined, now = Date.now()): string | null {
  const [body, sig] = value?.split('.') ?? [];
  if (!body || !sameSecret(sig, mac(auth.sessionSecret, body))) return null;
  const s = SessionSchema.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString()));
  if (!s.success || s.data.exp <= now || !auth.allowedUsers.has(s.data.login.toLowerCase())) return null;
  return s.data.login;
}

export const newOAuthState = () => randomBytes(24).toString('base64url');

export function authorizeUrl(auth: UiAuth, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: auth.clientId,
    redirect_uri: redirectUri,
    state,
    allow_signup: 'false',
  });
  return `https://github.com/login/oauth/authorize?${q}`;
}

/**
 * Trades the OAuth code for the user's login. The user token is used for GET /user once and then
 * dropped: the UI never acts on GitHub as the user.
 */
export async function loginFromCode(
  auth: UiAuth,
  code: string,
  redirectUri: string,
  http: typeof fetch = fetch,
): Promise<string> {
  const res = await http('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: auth.clientId,
      client_secret: auth.clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });
  const tok = z.object({ access_token: z.string().min(1) }).safeParse(await res.json().catch(() => null));
  if (!res.ok || !tok.success) throw new Error(`GitHub login failed (${res.status})`);
  const user = await http('https://api.github.com/user', {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${tok.data.access_token}` },
  });
  if (!user.ok) throw new Error(`GitHub /user failed (${user.status})`);
  return z.object({ login: z.string().min(1) }).parse(await user.json()).login;
}

export const isAllowed = (auth: UiAuth, login: string) => auth.allowedUsers.has(login.toLowerCase());
