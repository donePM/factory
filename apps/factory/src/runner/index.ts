import { ClaudeCodeRunner } from './claude-code.ts';
import { FakeRunner } from './fake.ts';
import type { AgentRunner } from './types.ts';

export function createRunner(kind: 'claude-code' | 'fake', opts: { model?: string } = {}): AgentRunner {
  return kind === 'fake' ? new FakeRunner() : new ClaudeCodeRunner(opts.model ? { model: opts.model } : {});
}
