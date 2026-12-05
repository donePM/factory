import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClaudeCodeRunner, parseCliOutput } from './claude-code.ts';
import { sandboxEnv } from './env.ts';
import { FakeRunner, filesFromWorkItems } from './fake.ts';
import { coderPrompt } from './prompt.ts';
import type { CoderInput } from './types.ts';

const input = (over: Partial<CoderInput> = {}): CoderInput => ({
  packageId: 'p1',
  title: 'Fix login',
  workItems: [{ title: 'Login', body: 'Make it work.\n```file:src/a.txt\nhello\n```' }],
  diff: '',
  reloop: null,
  attempt: 1,
  ...over,
});
const good = { summary: 'done', changed_files: ['src/a.txt'], notes: '' };

describe('runner', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'factory-runner-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  const signal = new AbortController().signal;

  it('passes only the allowlisted env, agent auth only to the agent', () => {
    const src = { PATH: '/bin', DATABASE_URL: 'postgres://x', GITHUB_TOKEN: 't', ANTHROPIC_API_KEY: 'k' };
    expect(sandboxEnv({ agentAuth: true }, src)).toEqual({ CI: '1', PATH: '/bin', ANTHROPIC_API_KEY: 'k' });
    expect(sandboxEnv({ agentAuth: false }, src)).toEqual({ CI: '1', PATH: '/bin' });
  });

  it('parses structured output, falls back to the final text and reports contract errors', () => {
    expect(parseCliOutput(JSON.stringify({ session_id: 's', structured_output: good })).output).toEqual(good);
    const fenced = `Done.\n\`\`\`json\n${JSON.stringify(good)}\n\`\`\``;
    expect(parseCliOutput(JSON.stringify({ result: fenced })).output).toEqual(good);
    expect(parseCliOutput(JSON.stringify({ session_id: 's', result: 'no json' }))).toEqual({
      sessionId: 's',
      error: 'coder output does not match the contract',
    });
    expect(parseCliOutput(JSON.stringify({ is_error: true, result: 'rate limited' })).error).toBe(
      'rate limited',
    );
    expect(parseCliOutput('garbage').error).toMatch(/JSON/);
  });

  it('puts work items, diff and re-loop context into the prompt', () => {
    const p = coderPrompt(
      input({
        attempt: 2,
        diff: '+x',
        reloop: {
          reason_code: 'REBASE_CONFLICT',
          summary: 'conflict',
          conflicted_files: ['a.php'],
          conflict_diff: '<<<',
        },
      }),
    );
    for (const s of ['Fix login', 'attempt 2', 'Make it work.', '+x', 'REBASE_CONFLICT', 'a.php', '<<<']) {
      expect(p).toContain(s);
    }
  });

  it('fake runner writes the files from the work item blocks and stays inside the worktree', async () => {
    expect(filesFromWorkItems(input())).toEqual({ files: { 'src/a.txt': 'hello\n' } });
    const res = await new FakeRunner().runCoder(input(), { cwd: dir, signal, timeoutMs: 1000 });
    expect(res.ok && res.output.changed_files).toEqual(['src/a.txt']);
    expect(await readFile(join(dir, 'src/a.txt'), 'utf8')).toBe('hello\n');
    const evil = new FakeRunner(() => ({ files: { '../x': 'y' } }));
    await expect(evil.runCoder(input(), { cwd: dir, signal, timeoutMs: 1000 })).rejects.toThrow(/escapes/);
  });

  it('claude runner retries once in the same session and hides secrets from the CLI', async () => {
    const bin = join(dir, 'claude');
    const envDump = join(dir, 'env.txt');
    // First call: prose without JSON. With --resume: the contract object.
    await writeFile(
      bin,
      `#!/bin/sh
env > ${envDump}
case "$*" in
  *--resume*) echo '${JSON.stringify({ session_id: 's1', structured_output: good })}' ;;
  *) echo '${JSON.stringify({ session_id: 's1', result: 'I am done.' })}' ;;
esac
`,
    );
    await chmod(bin, 0o755);
    process.env.DATABASE_URL = 'postgres://secret';
    try {
      const res = await new ClaudeCodeRunner({ bin }).runCoder(input(), {
        cwd: dir,
        signal,
        timeoutMs: 5000,
      });
      expect(res).toMatchObject({ ok: true, output: good });
      expect(res.log).toContain('--- retry ---');
      expect(await readFile(envDump, 'utf8')).not.toContain('DATABASE_URL');
    } finally {
      delete process.env.DATABASE_URL;
    }
  });

  it('claude runner reports a timeout as a failed run', async () => {
    const bin = join(dir, 'slow');
    await writeFile(bin, '#!/bin/sh\nsleep 5\n');
    await chmod(bin, 0o755);
    const res = await new ClaudeCodeRunner({ bin }).runCoder(input(), { cwd: dir, signal, timeoutMs: 200 });
    expect(res).toMatchObject({ ok: false, error: 'timed out' });
  });
});
