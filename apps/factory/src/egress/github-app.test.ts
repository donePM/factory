import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { githubClient } from './github.ts';
import { appJwt, gitAuthEnv, installationTokens } from './github-app.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());

describe('github app auth', () => {
  it('signs a short-lived RS256 app JWT', () => {
    const now = 1_000_000_000_000;
    const [head, body, sig] = appJwt('123', privateKey, now).split('.') as [string, string, string];
    expect(decode(head)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(decode(body)).toEqual({ iss: '123', iat: now / 1000 - 60, exp: now / 1000 + 540 });
    const ok = createVerify('RSA-SHA256').update(`${head}.${body}`).verify(publicKey, sig, 'base64url');
    expect(ok).toBe(true);
  });

  it('issues one installation token per repo, scoped to it, and renews it before it expires', async () => {
    let now = Date.parse('2026-12-06T10:00:00Z');
    const calls: { url: string; auth: string; body?: string }[] = [];
    let n = 0;
    const tokenFor = installationTokens({
      appId: '123',
      privateKey: pem,
      now: () => now,
      fetch: async (url, init) => {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        calls.push({ url: String(url), auth, ...(init?.body ? { body: String(init.body) } : {}) });
        if (String(url).endsWith('/installation')) return json(200, { id: 42 });
        n++;
        return json(201, { token: `inst-${n}`, expires_at: new Date(now + 3600_000).toISOString() });
      },
    });

    const [a, b] = await Promise.all([tokenFor('o/r'), tokenFor('o/r')]);
    expect([a, b]).toEqual(['inst-1', 'inst-1']);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/repos/o/r/installation',
      'https://api.github.com/app/installations/42/access_tokens',
    ]);
    expect(calls[1]?.body).toBe(JSON.stringify({ repositories: ['r'] }));
    expect(calls.every((c) => /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(c.auth))).toBe(true);

    now += 50 * 60_000;
    expect(await tokenFor('o/r')).toBe('inst-1');
    now += 6 * 60_000;
    expect(await tokenFor('o/r')).toBe('inst-2');
  });

  it('retries after a failed issue instead of caching the error', async () => {
    let fail = true;
    const tokenFor = installationTokens({
      appId: '1',
      privateKey: pem,
      fetch: async (url) => {
        if (fail) return json(404, { message: 'Not Found' });
        if (String(url).endsWith('/installation')) return json(200, { id: 7 });
        return json(201, { token: 'ok', expires_at: new Date(Date.now() + 3600_000).toISOString() });
      },
    });
    await expect(tokenFor('o/r')).rejects.toThrow(/404/);
    fail = false;
    expect(await tokenFor('o/r')).toBe('ok');
  });

  it('rejects a broken private key at startup', () => {
    expect(() => installationTokens({ appId: '1', privateKey: 'not a key' })).toThrow();
  });

  it('lets the API client ask for the token of the repo in the path', async () => {
    const seen: string[] = [];
    const gh = githubClient({
      token: async (repo) => `tok-${repo}`,
      fetch: async (_url, init) => {
        seen.push(new Headers(init?.headers).get('authorization') ?? '');
        return json(200, { number: 1, html_url: 'https://github.com/o/r/pull/1', state: 'open' });
      },
    });
    await gh.getPr('o/r', 1);
    expect(seen).toEqual(['Bearer tok-o/r']);
  });

  it('puts the app token into the env of git over https only', async () => {
    const app = { token: async (repo: string) => `tok-${repo}` };
    const env = await gitAuthEnv(app, 'https://github.com/o/r.git');
    expect(env).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from('x-access-token:tok-o/r').toString('base64')}`,
    });
    expect(await gitAuthEnv(app, 'git@github.com:o/r.git')).toEqual({});
    expect(await gitAuthEnv({ token: 'pat' }, 'https://github.com/o/r.git')).toEqual({});
    expect(await gitAuthEnv(undefined, 'https://github.com/o/r.git')).toEqual({});
  });
});
