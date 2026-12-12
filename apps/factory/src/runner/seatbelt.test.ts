import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runGroup } from '../proc.ts';
import { claudeSandboxSettings, seatbeltProfile } from './seatbelt.ts';

const box = { home: '/Users/u', denyRead: ['/Users/u/.ssh', '/Users/u/fac"tory'] };

describe('seatbelt', () => {
  it('denies the secret paths, writes only in the worktree and caches, network only on request', () => {
    const p = seatbeltProfile(box, '/Users/u/data/wt', false);
    expect(p).toContain('(deny file-read-data (subpath "/Users/u/.ssh") (subpath "/Users/u/fac\\"tory"))');
    expect(p).toContain('(allow file-write* (subpath "/Users/u/data/wt")');
    expect(p).toContain('(deny network-outbound (remote ip))');
    expect(seatbeltProfile(box, '/w', true)).not.toContain('(remote ip)');
    expect(seatbeltProfile(box, '/w', true)).toContain('(deny network-outbound (remote ip "localhost:*"))');
    expect(seatbeltProfile(box, '/w', true)).toContain('(path-literal "/Users/u/.orbstack/run/docker.sock")');
    expect(p).toContain('(remote unix-socket (subpath "/Users/u/Library/Group Containers"))');
    expect(p).toContain('(regex #"^/private/var/run/com\\.apple\\.launchd\\.")');
    expect(p).toContain('(deny file-write* (subpath "/Users/u/data/wt/.git"))');
  });

  it('gives Claude Code the same read denials in its sandbox and its Read tool', () => {
    const s = JSON.parse(claudeSandboxSettings(box, '/Users/u/data/wt'));
    expect(s.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
    });
    expect(s.sandbox.filesystem.denyRead).toEqual(box.denyRead);
    expect(s.sandbox.filesystem.allowWrite).toContain('/private/var/folders');
    expect(s.permissions.deny).toContain('Read(//Users/u/.ssh/**)');
    expect(s.sandbox.filesystem.denyWrite).toEqual(['/Users/u/data/wt/.git']);
    expect(s.permissions.deny).toContain('Edit(//Users/u/data/wt/.git)');
    expect(s.permissions.blockWritesOutsideWorkingDirectories).toBe(true);
    expect(s.permissions.deny).toEqual(expect.arrayContaining(['WebFetch', 'WebSearch']));
  });

  describe.runIf(process.platform === 'darwin')('sandbox-exec', () => {
    let dir: string;
    beforeAll(async () => {
      // Seatbelt matches resolved paths: /var is a link to /private/var.
      dir = await realpath(await mkdtemp(join(tmpdir(), 'factory-sb-')));
      await mkdir(join(dir, 'wt'));
      await mkdir(join(dir, 'secret'));
      await writeFile(join(dir, 'secret', 'key'), 'k');
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    it('blocks reading the secret and still works in the worktree', async () => {
      const profile = seatbeltProfile({ home: dir, denyRead: [join(dir, 'secret')] }, join(dir, 'wt'), false);
      const sh = (cmd: string) =>
        runGroup('sandbox-exec', ['-p', profile, '/bin/sh', '-c', cmd], {
          cwd: join(dir, 'wt'),
          env: { PATH: '/usr/bin:/bin' },
          timeoutMs: 10_000,
        });
      expect((await sh('cat ../secret/key')).exitCode).not.toBe(0);
      expect((await sh('echo x > ok && pwd')).exitCode).toBe(0);
      await writeFile(join(dir, 'wt', '.git'), 'gitdir: /repo\n');
      expect((await sh('echo "gitdir: /evil" > .git')).exitCode).not.toBe(0);
      expect((await sh('rm .git')).exitCode).not.toBe(0);
      expect(await readFile(join(dir, 'wt', '.git'), 'utf8')).toBe('gitdir: /repo\n');
      expect(await readFile(join(dir, 'wt', 'ok'), 'utf8')).toBe('x\n');
    });

    it('blocks agent sockets below the secret paths', async () => {
      const sock = join(dir, 'secret', 'S.agent');
      const server = createServer((c) => c.destroy());
      await new Promise<void>((r) => server.listen(sock, r));
      const curl = `curl -s --max-time 5 --unix-socket ${sock} http://x/`;
      try {
        const profile = seatbeltProfile(
          { home: dir, denyRead: [join(dir, 'secret')] },
          join(dir, 'wt'),
          true,
        );
        const res = await runGroup('sandbox-exec', ['-p', profile, '/bin/sh', '-c', curl], {
          cwd: dir,
          env: { PATH: '/usr/bin:/bin' },
          timeoutMs: 10_000,
        });
        expect(res.exitCode).toBe(7);
      } finally {
        server.close();
      }
    });

    it('blocks the Docker socket behind its link, even with network on', async () => {
      const real = join(dir, 'd.sock');
      const server = createServer((c) => c.destroy());
      await new Promise<void>((r) => server.listen(real, r));
      await mkdir(join(dir, '.docker', 'run'), { recursive: true });
      await symlink(real, join(dir, '.docker', 'run', 'docker.sock'));
      const curl = `curl -s --max-time 5 --unix-socket ${real} http://x/`;
      const run = (args: string[]) =>
        runGroup(args[0] as string, args.slice(1), {
          cwd: dir,
          env: { PATH: '/usr/bin:/bin' },
          timeoutMs: 10_000,
        });
      try {
        expect((await run(['/bin/sh', '-c', curl])).exitCode).not.toBe(7);
        const profile = seatbeltProfile({ home: dir, denyRead: [] }, join(dir, 'wt'), true);
        expect((await run(['sandbox-exec', '-p', profile, '/bin/sh', '-c', curl])).exitCode).toBe(7);
      } finally {
        server.close();
      }
    });
  });
});
