import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { runGroup } from './proc.ts';

const env = { PATH: process.env.PATH ?? '/usr/bin:/bin' };

describe('runGroup', () => {
  it('returns when the command exits, even if a child in its own process group still holds stdout', async () => {
    const t0 = Date.now();
    // perl's setpgrp leaves the process group like SwiftPM's helpers do, but stays in the session.
    const res = await runGroup('perl -e "setpgrp(0,0); sleep 30" & echo done', [], {
      cwd: tmpdir(),
      env,
      timeoutMs: 20_000,
      shell: true,
    });
    expect(res.stdout).toBe('done');
    expect(res.exitCode).toBe(0);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});
