import { createPrivateKey, createSign, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { type GithubDeps, githubClient, parseGithubRepo } from './github.ts';

/** GitHub App of the worker: the private key comes from the worker env only (doc 08). */
export type GithubAppDeps = {
  appId: string;
  privateKey: string;
  fetch?: typeof fetch;
  apiUrl?: string;
  now?: () => number;
};

const b64url = (s: string) => Buffer.from(s).toString('base64url');

/** App JWT (RS256), only for the installation endpoints; iat 60 s back against clock drift, 9 min valid. */
export function appJwt(appId: string, key: KeyObject, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60;
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iat, exp: iat + 600, iss: appId }))}`;
  return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')}`;
}

const RENEW_BEFORE_MS = 5 * 60_000;
const InstallationSchema = z.object({ id: z.number().int().positive() });
const TokenSchema = z.object({ token: z.string().min(1), expires_at: z.string() });

/**
 * Installation token per repo (1 h, scoped to that repo), cached until 5 min before it expires.
 * Concurrent callers share one request; a failed request is not cached.
 */
export function installationTokens(deps: GithubAppDeps): (repo: string) => Promise<string> {
  const key = createPrivateKey(deps.privateKey);
  const now = deps.now ?? Date.now;
  const cache = new Map<string, Promise<{ token: string; expiresAt: number }>>();

  const issue = async (repo: string) => {
    const gh = githubClient({
      token: appJwt(deps.appId, key, now()),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.apiUrl ? { apiUrl: deps.apiUrl } : {}),
    });
    const inst = InstallationSchema.parse(await gh.call('GET', `/repos/${repo}/installation`));
    const t = TokenSchema.parse(
      await gh.call('POST', `/app/installations/${inst.id}/access_tokens`, {
        repositories: [repo.split('/')[1]],
      }),
    );
    return { token: t.token, expiresAt: Date.parse(t.expires_at) };
  };

  return async (repo) => {
    // No await without an entry, so concurrent first calls find the pending one.
    const pending = cache.get(repo);
    const cached = pending ? await pending.catch(() => undefined) : undefined;
    if (cached && cached.expiresAt - now() > RENEW_BEFORE_MS) return cached.token;
    const next = issue(repo);
    cache.set(repo, next);
    next.catch(() => {
      if (cache.get(repo) === next) cache.delete(repo);
    });
    return (await next).token;
  };
}

/**
 * Env for the worker's own git calls (clone, fetch, push) of a github.com https remote: the App token
 * as an http header. Never part of sandboxEnv. A PAT setup keeps the system credential helper.
 */
export async function gitAuthEnv(
  github: Pick<GithubDeps, 'token'> | undefined,
  repoUrl: string,
): Promise<Record<string, string>> {
  const repo = repoUrl.startsWith('https://github.com/') ? parseGithubRepo(repoUrl) : null;
  if (!github || typeof github.token === 'string' || !repo) return {};
  const basic = Buffer.from(`x-access-token:${await github.token(repo)}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
}
