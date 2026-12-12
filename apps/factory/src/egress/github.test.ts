import { describe, expect, it } from 'vitest';
import { githubClient, HttpError, parseGithubRepo, retryDelay, transient } from './github.ts';

const res = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });

describe('github egress', () => {
  it('recognises GitHub remotes and nothing else', () => {
    expect(parseGithubRepo('https://github.com/donepm/factory.git')).toBe('donepm/factory');
    expect(parseGithubRepo('https://x-access-token@github.com/donepm/factory')).toBe('donepm/factory');
    expect(parseGithubRepo('git@github.com:donepm/factory.git')).toBe('donepm/factory');
    expect(parseGithubRepo('ssh://git@github.com/donepm/factory')).toBe('donepm/factory');
    expect(parseGithubRepo('file:///tmp/remote.git')).toBeNull();
    expect(parseGithubRepo('https://gitlab.com/donepm/factory.git')).toBeNull();
  });

  it('waits for the rate limit window, else backs off exponentially up to an hour', () => {
    const now = 1_000_000_000_000;
    expect(retryDelay({ status: 429, headers: new Headers({ 'retry-after': '7' }) }, 0, now)).toBe(7);
    const reset = String(now / 1000 + 120);
    const limited = new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset });
    expect(retryDelay({ status: 403, headers: limited }, 0, now)).toBe(120);
    expect(retryDelay({ status: 403, headers: new Headers() }, 2, now)).toBe(120);
    expect(retryDelay({ status: 403, headers: new Headers({ 'retry-after': '60' }) }, 0, now)).toBe(60);
    expect(retryDelay({ status: 500, headers: new Headers() }, 0, now)).toBe(30);
    expect(retryDelay({ status: 500, headers: new Headers() }, 20, now)).toBe(3600);
  });

  it('tells a rate limit or outage from a call that will never work', () => {
    const err = (status: number, h: Record<string, string> = {}) =>
      new HttpError('GET', '/x', status, new Headers(h), '');
    expect(transient(new Error('fetch failed'))).toBe(true);
    expect(transient(err(502))).toBe(true);
    expect(transient(err(429))).toBe(true);
    expect(transient(err(403, { 'x-ratelimit-remaining': '0' }))).toBe(true);
    expect(transient(err(403, { 'retry-after': '60' }))).toBe(true);
    expect(transient(err(403))).toBe(false);
    expect(transient(err(401))).toBe(false);
    expect(transient(err(404))).toBe(false);
  });

  it('opens a PR, finds an existing one and sends the token only to the API', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const replies = [
      res(422, {
        message: 'Validation Failed',
        errors: [{ message: 'A pull request already exists for o:b.' }],
      }),
      res(200, [{ number: 5, html_url: 'https://github.com/o/r/pull/5', state: 'open' }]),
      res(500, 'boom', { 'retry-after': '3' }),
    ];
    const gh = githubClient({
      token: 'tkn',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return replies.shift() as Response;
      },
    });
    const pr = await gh.createPr({ repo: 'o/r', head: 'factory/p', base: 'main', title: 't', body: 'b' });
    expect(pr).toMatchObject({ number: 5, html_url: 'https://github.com/o/r/pull/5' });
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      'POST https://api.github.com/repos/o/r/pulls',
      'GET https://api.github.com/repos/o/r/pulls?head=o%3Afactory%2Fp&state=all',
    ]);
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer tkn');
    const err = await gh.getPr('o/r', 5).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(500);
  });
});
