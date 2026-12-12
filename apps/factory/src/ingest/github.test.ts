import { describe, expect, it } from 'vitest';
import { fetchGithubIssues } from './github.ts';

const issue = (n: number, updated = '2026-12-01T10:00:00Z') => ({
  number: n,
  html_url: `https://github.com/o/r/issues/${n}`,
  title: `#${n}`,
  state: 'open',
  created_at: '2026-12-01T10:00:00Z',
  updated_at: updated, // default: one bulk edit, every issue shares the timestamp
  author_association: 'OWNER',
});

describe('fetchGithubIssues', () => {
  it('follows full pages, or a shared timestamp would pin the cursor to page one', async () => {
    const urls: string[] = [];
    const fetch: typeof globalThis.fetch = async (url) => {
      urls.push(String(url));
      const page = Number(new URL(String(url)).searchParams.get('page') ?? 1);
      const ids = page === 1 ? Array.from({ length: 100 }, (_, i) => i + 1) : page === 2 ? [101] : [];
      return Response.json(ids.map((n) => issue(n)));
    };
    const res = await fetchGithubIssues({ token: 't', fetch }, 'o/r', '2026-12-01T10:00:00.000Z');
    expect(res.items.map((i) => i.externalId).at(-1)).toBe('101');
    expect(res.items).toHaveLength(101);
    expect(urls).toHaveLength(2);
  });

  it('stops after a page with several timestamps: the next poll goes on from the cursor', async () => {
    const urls: string[] = [];
    const fetch: typeof globalThis.fetch = async (url) => {
      urls.push(String(url));
      return Response.json(
        Array.from({ length: 100 }, (_, i) =>
          issue(i + 1, `2026-12-01T10:${String(i % 60).padStart(2, '0')}:00Z`),
        ),
      );
    };
    const res = await fetchGithubIssues({ token: 't', fetch }, 'o/r', null);
    expect(urls).toHaveLength(1);
    expect(res.cursor).toBe('2026-12-01T10:59:00.000Z');
  });
});
