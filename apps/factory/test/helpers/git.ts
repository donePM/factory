import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FACTORY_IDENTITY, git } from '../../src/git/exec.ts';

/**
 * A file:// remote with one commit on `main`, plus a scratch clone to push "human" commits with.
 * Stands in for GitHub in git and e2e tests.
 */
export async function createRemote(files: Record<string, string> = { 'README.md': '# demo\n' }) {
  const root = await mkdtemp(join(tmpdir(), 'factory-git-'));
  const remote = join(root, 'remote.git');
  const human = join(root, 'human');
  await git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  await git(root, ['clone', '-q', remote, human]);
  await git(human, ['checkout', '-q', '-b', 'main']);

  /** Commits files as a human on `branch` and pushes them, e.g. to move main under a running package. */
  const pushCommit = async (changes: Record<string, string>, message: string, branch = 'main') => {
    await git(human, ['fetch', '-q', 'origin']);
    await git(human, ['checkout', '-q', '-B', branch, `origin/${branch}`], { allowFail: true });
    for (const [path, content] of Object.entries(changes)) {
      await mkdir(dirname(join(human, path)), { recursive: true });
      await writeFile(join(human, path), content);
    }
    await git(human, ['add', '-A']);
    await git(human, [...FACTORY_IDENTITY, 'commit', '-q', '-m', message]);
    await git(human, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    return (await git(human, ['rev-parse', 'HEAD'])).stdout;
  };

  await pushCommit(files, 'initial');
  return {
    root,
    url: `file://${remote}`,
    remote,
    pushCommit,
    /** Sha of a branch on the remote, or null. */
    head: async (branch: string) => {
      const res = await git(remote, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], {
        allowFail: true,
      });
      return res.exitCode === 0 ? res.stdout : null;
    },
    /** Content of a file on a remote branch. */
    show: async (branch: string, path: string) => (await git(remote, ['show', `${branch}:${path}`])).stdout,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
