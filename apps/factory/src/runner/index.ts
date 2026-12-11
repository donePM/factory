import { ClaudeCodeRunner } from './claude-code.ts';
import { FakeRunner } from './fake.ts';
import type { Seatbelt } from './seatbelt.ts';
import type { AgentRunner } from './types.ts';

export function createRunner(
  kind: 'claude-code' | 'fake',
  opts: { model?: string | undefined; sandbox?: Seatbelt | undefined } = {},
): AgentRunner {
  return kind === 'fake' ? new FakeRunner() : new ClaudeCodeRunner(opts);
}
