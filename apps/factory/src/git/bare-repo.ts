import { randomUUID } from 'node:crypto';
import { access, mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type GitOptions, git } from './exec.ts';

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

/**
 * Bare mirror per project. Remote branches live under refs/remotes/origin/* so that fetching never
 * collides with the package branches (refs/heads/*) that the worktrees check out.
 * Cloned into a temp dir and renamed, so two workers racing on the first clone cannot leave a half repo.
 */
export async function ensureBareRepo(
  repoUrl: string,
  barePath: string,
  opts: GitOptions = {},
): Promise<void> {
  if (await exists(barePath)) {
    // The project's repo_url changed: fetch from the new remote, not the old one.
    const url = await git(barePath, ['config', '--get', 'remote.origin.url']);
    if (url.stdout.trim() !== repoUrl) await git(barePath, ['remote', 'set-url', 'origin', repoUrl]);
    return;
  }
  await mkdir(dirname(barePath), { recursive: true });
  const tmp = `${barePath}.tmp-${randomUUID()}`;
  try {
    await git(dirname(barePath), ['clone', '--bare', '--no-tags', repoUrl, tmp], opts);
    await git(tmp, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*']);
    await git(tmp, ['fetch', '--prune', 'origin'], opts);
    // Drop the branch heads the bare clone created: refs/heads/* belongs to package branches only.
    const heads = await git(tmp, ['for-each-ref', '--format=%(refname)', 'refs/heads/']);
    for (const ref of heads.stdout.split('\n').filter(Boolean)) await git(tmp, ['update-ref', '-d', ref]);
    await rename(tmp, barePath).catch(async (err: NodeJS.ErrnoException) => {
      // Another worker won the race; its clone is as good as ours.
      if (!(await exists(barePath))) throw err;
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Two workers fetching the same mirror can collide on ref locks; one retry covers that. */
export async function fetchOrigin(barePath: string, opts: GitOptions = {}): Promise<void> {
  try {
    await git(barePath, ['fetch', '--prune', 'origin'], opts);
  } catch {
    await new Promise((r) => setTimeout(r, 500));
    await git(barePath, ['fetch', '--prune', 'origin'], opts);
  }
}

/** Commit sha of a ref, or null when it does not exist. */
export async function revParse(cwd: string, ref: string): Promise<string | null> {
  const res = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true });
  return res.exitCode === 0 ? res.stdout : null;
}
