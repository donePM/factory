import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from './config.ts';

const base = { DATABASE_URL: 'postgres://x', FACTORY_DATA_DIR: '/data', FACTORY_RUNNER: 'fake' };

describe('worker config', () => {
  it('treats empty variables from compose as unset', () => {
    const cfg = loadWorkerConfig({ ...base, WORKER_ID: '', FACTORY_MODEL: '', POLL_INTERVAL_SECONDS: '' });
    expect(cfg.workerId).toMatch(/-\d+$/);
    expect(cfg.model).toBeUndefined();
    expect(cfg.pollSeconds).toBe(5);
  });

  it('requires agent auth for the claude-code runner', () => {
    expect(() => loadWorkerConfig({ ...base, FACTORY_RUNNER: 'claude-code', ANTHROPIC_API_KEY: '' })).toThrow(
      /CLAUDE_CODE_OAUTH_TOKEN/,
    );
    expect(loadWorkerConfig({ ...base, FACTORY_RUNNER: 'claude-code', ANTHROPIC_API_KEY: 'k' }).runner).toBe(
      'claude-code',
    );
  });

  it('reads ingest credentials only as a complete Jira set', () => {
    expect(() => loadWorkerConfig({ ...base, JIRA_BASE_URL: 'https://x.atlassian.net' })).toThrow(
      /JIRA_EMAIL/,
    );
    const cfg = loadWorkerConfig({
      ...base,
      GITHUB_TOKEN: 'g',
      JIRA_BASE_URL: 'https://x.atlassian.net/',
      JIRA_EMAIL: 'a@b',
      JIRA_API_TOKEN: 'j',
    });
    expect(cfg.githubToken).toBe('g');
    expect(cfg.jira).toEqual({ baseUrl: 'https://x.atlassian.net', email: 'a@b', apiToken: 'j' });
    expect(cfg.ingestSeconds).toBe(60);
    expect(loadWorkerConfig(base).jira).toBeUndefined();
  });

  it('reads the GitHub App as id plus absolute key path, both or neither', () => {
    expect(() => loadWorkerConfig({ ...base, GITHUB_APP_ID: '1' })).toThrow(/GITHUB_APP_PRIVATE_KEY_PATH/);
    expect(() =>
      loadWorkerConfig({ ...base, GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY_PATH: 'key.pem' }),
    ).toThrow(/absolute/);
    const cfg = loadWorkerConfig({ ...base, GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY_PATH: '/k/app.pem' });
    expect(cfg.githubApp).toEqual({ appId: '1', privateKeyPath: '/k/app.pem' });
    expect(loadWorkerConfig(base).githubApp).toBeUndefined();
  });

  it('claims local and hybrid projects unless WORKER_EXECUTION_TARGETS says otherwise', () => {
    expect(loadWorkerConfig(base).executionTargets).toEqual(['local', 'hybrid']);
    expect(loadWorkerConfig({ ...base, WORKER_EXECUTION_TARGETS: 'cloud' }).executionTargets).toEqual([
      'cloud',
    ]);
    expect(
      loadWorkerConfig({ ...base, WORKER_EXECUTION_TARGETS: 'macos', WORKER_SANDBOX: 'seatbelt' })
        .executionTargets,
    ).toEqual(['macos']);
    expect(() => loadWorkerConfig({ ...base, WORKER_EXECUTION_TARGETS: 'aws' })).toThrow();
  });

  it('runs macos projects only under seatbelt, which hides the host secrets and the key', () => {
    expect(loadWorkerConfig(base).sandbox).toBeUndefined();
    expect(() => loadWorkerConfig({ ...base, WORKER_EXECUTION_TARGETS: 'macos' })).toThrow(/WORKER_SANDBOX/);
    const cfg = loadWorkerConfig({
      ...base,
      HOME: '/Users/u',
      WORKER_EXECUTION_TARGETS: 'macos',
      WORKER_SANDBOX: 'seatbelt',
      GITHUB_APP_ID: '1',
      GITHUB_APP_PRIVATE_KEY_PATH: '/k/app.pem',
    });
    expect(cfg.sandbox?.home).toBe('/Users/u');
    expect(cfg.sandbox?.denyRead).toEqual(expect.arrayContaining(['/Users/u/.ssh', '/k/app.pem']));
  });
});
