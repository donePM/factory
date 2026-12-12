import type { CheckRun, OpenPrPayload } from '@factory/core';
import { z } from 'zod';

/**
 * GitHub access of the worker; credentials come from the worker env only and never reach a subprocess.
 * token: a PAT, or the GitHub App's installation token for the repo of each call (doc 08).
 */
export type GithubDeps = {
  token: string | ((repo: string) => Promise<string>);
  fetch?: typeof fetch;
  apiUrl?: string;
  /** Maps a project's repo_url to owner/name; tests map file:// remotes. Default: parseGithubRepo. */
  repoOf?: (repoUrl: string) => string | null;
};

/** owner/name of a github.com remote (https or ssh), else null: no PRs for other hosts. */
export function parseGithubRepo(url: string): string | null {
  const m =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
      url,
    );
  return m?.[1] ?? null;
}

export class HttpError extends Error {
  readonly status: number;
  readonly headers: Headers;

  constructor(method: string, path: string, status: number, headers: Headers, body: string) {
    super(`${method} ${path} -> ${status}: ${body.slice(0, 300)}`);
    this.name = 'HttpError';
    this.status = status;
    this.headers = headers;
  }
}

const MAX_DELAY_SECONDS = 3600;

/**
 * Seconds until the next attempt: retry-after on 429/403, the rate limit window on 429 or an
 * exhausted 403 (x-ratelimit-reset), else 30 s · 2^attempt, at most an hour.
 */
/** A call that may work later: no answer, a 5xx, or a rate limit (429, or 403 as GitHub sends it). */
export const transient = (err: unknown): boolean =>
  !(err instanceof HttpError) ||
  err.status >= 500 ||
  err.status === 429 ||
  (err.status === 403 &&
    (!!err.headers.get('retry-after') || err.headers.get('x-ratelimit-remaining') === '0'));

export function retryDelay(
  res: { status: number; headers: Headers },
  attempt: number,
  now = Date.now(),
): number {
  if (res.status === 429 || res.status === 403) {
    // Secondary rate limits come as 403 with retry-after, the primary one with remaining 0.
    const after = Number(res.headers.get('retry-after'));
    if (after > 0) return Math.min(after, MAX_DELAY_SECONDS);
  }
  if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    if (reset > 0) return Math.min(Math.max(1, Math.ceil(reset - now / 1000)), MAX_DELAY_SECONDS);
  }
  return Math.min(30 * 2 ** attempt, MAX_DELAY_SECONDS);
}

const PrSchema = z.object({
  number: z.number().int().positive(),
  html_url: z.string().url(),
  state: z.string(),
  merged: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() }).optional(),
});
export type Pr = z.infer<typeof PrSchema>;

const AnnotationsSchema = z.array(z.object({ message: z.string() }));
const NO_RUNNER = 'was not acquired by Runner';

const CheckRunsSchema = z.object({
  check_runs: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      output: z
        .object({ title: z.string().nullable().optional(), annotations_count: z.number().int().optional() })
        .optional(),
      app: z.object({ slug: z.string() }).nullable().optional(),
    }),
  ),
});

export function githubClient(deps: GithubDeps) {
  const api = deps.apiUrl ?? 'https://api.github.com';
  const doFetch = deps.fetch ?? fetch;

  const tokenFor = async (path: string): Promise<string> => {
    if (typeof deps.token === 'string') return deps.token;
    const repo = /^\/repos\/([\w.-]+\/[\w.-]+)\//.exec(path)?.[1];
    if (!repo) throw new Error(`no repo in ${path} for an installation token`);
    return deps.token(repo);
  };

  const request = async (method: string, path: string, body?: unknown): Promise<string> => {
    const res = await doFetch(`${api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await tokenFor(path)}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'donepm-factory',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new HttpError(method, path, res.status, res.headers, text);
    return text;
  };
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const text = await request(method, path, body);
    return text === '' ? null : JSON.parse(text);
  };

  return {
    call,
    /** Opens the PR; when one exists for the branch already (a retried event), returns that one. */
    async createPr(p: OpenPrPayload): Promise<Pr> {
      try {
        return PrSchema.parse(
          await call('POST', `/repos/${p.repo}/pulls`, {
            title: p.title,
            head: p.head,
            base: p.base,
            body: p.body,
          }),
        );
      } catch (err) {
        if (!(err instanceof HttpError && err.status === 422 && /already exists/.test(err.message)))
          throw err;
        const owner = p.repo.split('/')[0];
        const query = new URLSearchParams({ head: `${owner}:${p.head}`, state: 'all' });
        const found = z.array(PrSchema).parse(await call('GET', `/repos/${p.repo}/pulls?${query}`))[0];
        if (!found) throw err;
        return found;
      }
    },
    async getPr(repo: string, n: number): Promise<Pr> {
      return PrSchema.parse(await call('GET', `/repos/${repo}/pulls/${n}`));
    },
    async comment(repo: string, n: number, body: string): Promise<void> {
      await call('POST', `/repos/${repo}/issues/${n}/comments`, { body });
    },
    /** The latest check run per name on a commit; Actions runs carry their job id for the log. */
    async checkRuns(repo: string, sha: string): Promise<CheckRun[]> {
      const res = CheckRunsSchema.parse(
        await call('GET', `/repos/${repo}/commits/${sha}/check-runs?per_page=100`),
      );
      // Only a cancelled run with annotations can be a job without a runner: one extra call for those.
      const noRunner = async (c: (typeof res.check_runs)[number]) =>
        c.conclusion === 'cancelled' &&
        (c.output?.annotations_count ?? 0) > 0 &&
        AnnotationsSchema.parse(await call('GET', `/repos/${repo}/check-runs/${c.id}/annotations`)).some(
          (a) => a.message.includes(NO_RUNNER),
        );
      return Promise.all(
        res.check_runs.map(async (c) => ({
          name: c.name,
          status: c.status,
          conclusion: c.conclusion,
          title: c.output?.title,
          job: c.app?.slug === 'github-actions' ? c.id : undefined,
          noRunner: await noRunner(c),
        })),
      );
    },
    /** Plain-text log of an Actions job (GitHub redirects to a signed URL; fetch drops the token there). */
    async jobLog(repo: string, job: number): Promise<string> {
      return request('GET', `/repos/${repo}/actions/jobs/${job}/logs`);
    },
    /** Closing a closed PR is a no-op on GitHub, so a retried event is harmless. */
    async closePr(repo: string, n: number): Promise<void> {
      await call('PATCH', `/repos/${repo}/pulls/${n}`, { state: 'closed' });
    },
  };
}
export type GithubClient = ReturnType<typeof githubClient>;
