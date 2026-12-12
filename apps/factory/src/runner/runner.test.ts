import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoderOutputSchema, SecurityOutputSchema } from '@factory/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClaudeCodeRunner, parseCliOutput } from './claude-code.ts';
import { sandboxEnv } from './env.ts';
import { FakeRunner, filesFromWorkItems } from './fake.ts';
import {
  codeArchPrompt,
  coderPrompt,
  plannerPrompt,
  promptCatalog,
  securityPrompt,
  uxA11yPrompt,
} from './prompt.ts';
import type { CoderInput } from './types.ts';

const input = (over: Partial<CoderInput> = {}): CoderInput => ({
  packageId: 'p1',
  title: 'Fix login',
  workItems: [{ title: 'Login', body: 'Make it work.\n```file:src/a.txt\nhello\n```' }],
  diff: '',
  reloop: null,
  attempt: 1,
  plan: null,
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
    const src = {
      PATH: '/bin',
      DATABASE_URL: 'postgres://x',
      GITHUB_TOKEN: 't',
      GITHUB_APP_ID: '1',
      GITHUB_APP_PRIVATE_KEY_PATH: '/k/app.pem',
      GIT_CONFIG_VALUE_0: 'Authorization: Basic x',
      GITHUB_APP_CLIENT_ID: 'Iv1.x',
      GITHUB_APP_CLIENT_SECRET: 'c',
      FACTORY_SESSION_SECRET: 's',
      FACTORY_UI_ALLOWED_USERS: 'alice',
      JIRA_BASE_URL: 'https://x.atlassian.net',
      JIRA_EMAIL: 'a@b',
      JIRA_API_TOKEN: 'j',
      ANTHROPIC_API_KEY: 'k',
    };
    expect(sandboxEnv({ agentAuth: true }, src)).toEqual({
      CI: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      PATH: '/bin',
      ANTHROPIC_API_KEY: 'k',
    });
    expect(sandboxEnv({ agentAuth: false }, src)).toEqual({
      CI: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      PATH: '/bin',
    });
  });

  it('parses structured output, falls back to the final text and reports contract errors', () => {
    expect(
      parseCliOutput(JSON.stringify({ session_id: 's', structured_output: good }), CoderOutputSchema).output,
    ).toEqual(good);
    const fenced = `Done.\n\`\`\`json\n${JSON.stringify(good)}\n\`\`\``;
    expect(parseCliOutput(JSON.stringify({ result: fenced }), CoderOutputSchema).output).toEqual(good);
    expect(parseCliOutput(JSON.stringify({ session_id: 's', result: 'no json' }), CoderOutputSchema)).toEqual(
      {
        sessionId: 's',
        error: 'agent output does not match the contract',
      },
    );
    expect(
      parseCliOutput(JSON.stringify({ is_error: true, result: 'rate limited' }), CoderOutputSchema).error,
    ).toBe('rate limited');
    expect(parseCliOutput('garbage', CoderOutputSchema).error).toMatch(/JSON/);
  });

  it('reads tokens without cache reads and the cost, also from failed runs', () => {
    const usage = {
      input_tokens: 10,
      output_tokens: 200,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 50_000,
    };
    expect(
      parseCliOutput(
        JSON.stringify({ structured_output: good, usage, total_cost_usd: 0.25 }),
        CoderOutputSchema,
      ).usage,
    ).toEqual({ tokens: 1210, costUsd: 0.25 });
    expect(
      parseCliOutput(JSON.stringify({ is_error: true, usage, total_cost_usd: 0.1 }), CoderOutputSchema).usage,
    ).toEqual({ tokens: 1210, costUsd: 0.1 });
    expect(
      parseCliOutput(JSON.stringify({ structured_output: good }), CoderOutputSchema).usage,
    ).toBeUndefined();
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
    const argsDump = join(dir, 'args.txt');
    // First call: prose without JSON. With --resume: the contract object.
    await writeFile(
      bin,
      `#!/bin/sh
env > ${envDump}
printf '%s\\n' "$@" > ${argsDump}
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
      // The CLI validates --json-schema against draft-07 and rejects the 2020-12 meta-schema.
      const args = (await readFile(argsDump, 'utf8')).split('\n');
      const schema = JSON.parse(args[args.indexOf('--json-schema') + 1] ?? '');
      expect(schema.$schema).toBe('http://json-schema.org/draft-07/schema#');
    } finally {
      delete process.env.DATABASE_URL;
    }
  });

  it('claude runner streams events into the live log and reads the result line', async () => {
    const bin = join(dir, 'claude-stream');
    const argsDump = join(dir, 'args.txt');
    const liveLog = join(dir, 'live', 'agent-live.log');
    const step = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } });
    const result = JSON.stringify({ type: 'result', session_id: 's1', structured_output: good });
    await writeFile(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsDump}\necho '${step}'\necho '${result}'\n`);
    await chmod(bin, 0o755);
    const res = await new ClaudeCodeRunner({ bin }).runCoder(input(), {
      cwd: dir,
      signal,
      timeoutMs: 5000,
      liveLog,
    });
    expect(res).toMatchObject({ ok: true, output: good });
    expect(await readFile(liveLog, 'utf8')).toBe(`${step}\n${result}\n`);
    const args = (await readFile(argsDump, 'utf8')).split('\n');
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
    expect(args).toContain('--verbose');
  });

  it('parses the security contract and rejects an unknown severity', () => {
    const verdict = {
      decision: 'FAIL',
      findings: [{ severity: 'HIGH', file: 'a.php', line: 3, category: 'sqli', fix_hint: 'bind' }],
    };
    expect(
      parseCliOutput(JSON.stringify({ structured_output: verdict }), SecurityOutputSchema).output,
    ).toEqual(verdict);
    const low = { decision: 'PASS', findings: [{ ...verdict.findings[0], severity: 'LOW' }] };
    expect(parseCliOutput(JSON.stringify({ structured_output: low }), SecurityOutputSchema).error).toMatch(
      /contract/,
    );
    const p = securityPrompt({
      packageId: 'p1',
      title: 'Fix login',
      diff: '+x',
      dependencyFiles: ['composer.lock'],
    });
    for (const s of ['Fix login', '+x', 'composer.lock', 'CRITICAL']) expect(p).toContain(s);
    expect(p).not.toContain('Earlier rounds');
    const again = securityPrompt({
      packageId: 'p1',
      title: 't',
      diff: '+x',
      dependencyFiles: [],
      earlier: [{ category: 'XSS' }],
    });
    for (const s of ['Earlier rounds', '"XSS"', 'one pass']) expect(again).toContain(s);
  });

  it('claude runner gives the security reviewer only read-only tools', async () => {
    const bin = join(dir, 'claude-sec');
    const argsDump = join(dir, 'args.txt');
    const verdict = { decision: 'PASS', findings: [] };
    await writeFile(
      bin,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsDump}\necho '${JSON.stringify({ structured_output: verdict })}'\n`,
    );
    await chmod(bin, 0o755);
    const sandbox = { home: '/Users/u', denyRead: ['/Users/u/.ssh'] };
    const res = await new ClaudeCodeRunner({ bin, sandbox }).runSecurity(
      { packageId: 'p1', title: 't', diff: '+x', dependencyFiles: [] },
      { cwd: dir, signal, timeoutMs: 5000 },
    );
    expect(res).toMatchObject({ ok: true, output: verdict });
    const args = (await readFile(argsDump, 'utf8')).split('\n');
    expect(args).toContain('Read,Grep,Glob');
    expect(args).toContain('dontAsk');
    expect(args).not.toContain('bypassPermissions');
    expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '').sandbox.enabled).toBe(true);
  });

  it('puts the diff and the a11y runtime report into the reviewer prompts', () => {
    const base = { packageId: 'p1', title: 'Login form', diff: '+<input>' };
    for (const str of ['Login form', '+<input>', 'architecture']) expect(codeArchPrompt(base)).toContain(str);
    const ux = uxA11yPrompt({ ...base, a11yReport: 'exit 1\nmissing label' });
    for (const str of ['WCAG', 'missing label', '+<input>']) expect(ux).toContain(str);
    expect(uxA11yPrompt(base)).not.toContain('runtime report');
  });

  it('claude runner gives the domain reviewers only read-only tools', async () => {
    const bin = join(dir, 'claude-rev');
    const argsDump = join(dir, 'args.txt');
    const verdict = {
      decision: 'CHANGES_REQUESTED',
      findings: [{ file: 'a.vue', description: 'd', fix_hint: 'f' }],
    };
    await writeFile(
      bin,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsDump}\necho '${JSON.stringify({ structured_output: verdict })}'\n`,
    );
    await chmod(bin, 0o755);
    const res = await new ClaudeCodeRunner({ bin }).runReviewer(
      'UX_A11Y',
      { packageId: 'p1', title: 't', diff: '+x', a11yReport: 'report' },
      { cwd: dir, signal, timeoutMs: 5000 },
    );
    expect(res).toMatchObject({ ok: true, output: verdict });
    const args = (await readFile(argsDump, 'utf8')).split('\n');
    expect(args).toContain('Read,Grep,Glob');
    expect(args).toContain('dontAsk');
    expect(args.join('\n')).toContain('WCAG');
  });

  it('puts the plan into the coder prompt and the split rule into the planner prompt', () => {
    expect(coderPrompt(input({ plan: 'step one' }))).toContain('## Plan\n\nstep one');
    expect(coderPrompt(input())).not.toContain('## Plan');
    const p = plannerPrompt({
      packageId: 'p1',
      title: 'Profile',
      workItems: input().workItems,
      maxFiles: 8,
      maxLines: 400,
    });
    for (const s of [
      'Profile',
      'Make it work.',
      'more than 8 files or changes more than 400 lines',
      'security-sensitive code',
      'split_recommendations',
      'work items below set the scope',
    ]) {
      expect(p).toContain(s);
    }
  });

  it('claude runner gives the planner only read-only tools', async () => {
    const bin = join(dir, 'claude-plan');
    const argsDump = join(dir, 'args.txt');
    const plan = { plan_markdown: 'p', estimated_files: ['a'], ux_relevant: false };
    await writeFile(
      bin,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${argsDump}\necho '${JSON.stringify({ structured_output: plan })}'\n`,
    );
    await chmod(bin, 0o755);
    const res = await new ClaudeCodeRunner({ bin }).runPlanner(
      { packageId: 'p1', title: 't', workItems: [], maxFiles: 8, maxLines: 400 },
      { cwd: dir, signal, timeoutMs: 5000 },
    );
    expect(res).toMatchObject({ ok: true, output: { ...plan, split_recommendations: [] } });
    const args = (await readFile(argsDump, 'utf8')).split('\n');
    expect(args).toContain('Read,Grep,Glob');
    expect(args).toContain('dontAsk');
  });

  it('claude runner reports a timeout as a failed run', async () => {
    const bin = join(dir, 'slow');
    await writeFile(bin, '#!/bin/sh\nsleep 5\n');
    await chmod(bin, 0o755);
    const res = await new ClaudeCodeRunner({ bin }).runCoder(input(), { cwd: dir, signal, timeoutMs: 200 });
    expect(res).toMatchObject({ ok: false, error: 'timed out' });
  });
});

describe('promptCatalog', () => {
  it('shows every agent prompt with placeholders instead of package data', () => {
    const c = promptCatalog();
    expect(c.map((p) => p.agent)).toEqual(['PLANNER', 'CODER', 'SECURITY', 'CODE_ARCH', 'UX_A11Y']);
    for (const p of c) expect(p.prompt).toContain('‹title›');
    expect(c[0]?.prompt).toContain('more than 8 files');
  });
});
