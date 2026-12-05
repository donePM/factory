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
});
