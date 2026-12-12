import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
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
    expect(seatbeltProfile(box, '/w', true)).not.toContain('network');
  });

  it('gives Claude Code the same read denials in its sandbox and its Read tool', () => {
    const s = JSON.parse(claudeSandboxSettings(box));
    expect(s.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
    });
    expect(s.sandbox.filesystem.denyRead).toEqual(box.denyRead);
    expect(s.sandbox.filesystem.allowWrite).toContain('/private/var/folders');
    expect(s.permissions.deny).toContain('Read(//Users/u/.ssh/**)');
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
      expect(await readFile(join(dir, 'wt', 'ok'), 'utf8')).toBe('x\n');
    });
  });
});
