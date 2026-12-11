import { describe, expect, it } from 'vitest';
import { agentActivity, FLOW, stageOf } from './activity.ts';
import { PACKAGE_STATES } from './states.ts';

const line = (o: unknown) => JSON.stringify(o);
const use = (name: string, input: unknown) =>
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

describe('agentActivity', () => {
  it('turns stream-json events into steps, newest last', () => {
    const log = [
      line({ type: 'system', subtype: 'init' }),
      line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Ich lese zuerst das PRD.' }] } }),
      use('Read', { file_path: '/w/pkg-1/docs/prd-v0.md' }),
      use('Grep', { pattern: 'FolioCore' }),
      use('Edit', { file_path: '/w/pkg-1/Sources/FolioCore/Library.swift' }),
      use('Bash', { command: 'scripts/test.sh', description: 'Tests ausführen' }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
      'kaputte Zeile',
      line({ type: 'result', is_error: false }),
    ].join('\n');
    expect(agentActivity(log)).toEqual([
      { do: 'note', what: 'Ich lese zuerst das PRD.' },
      { do: 'read', what: 'docs/prd-v0.md' },
      { do: 'search', what: 'FolioCore' },
      { do: 'edit', what: 'FolioCore/Library.swift' },
      { do: 'run', what: 'Tests ausführen' },
      { do: 'done' },
    ]);
  });

  it('keeps only the last n lines', () => {
    const log = [1, 2, 3].map((i) => use('Read', { file_path: `/a/f${i}` })).join('\n');
    expect(agentActivity(log, 2)).toEqual([
      { do: 'read', what: 'a/f2' },
      { do: 'read', what: 'a/f3' },
    ]);
  });
});

describe('FLOW', () => {
  it('puts every state in exactly one stage', () => {
    for (const s of PACKAGE_STATES) expect(FLOW.filter((f) => f.states.includes(s))).toHaveLength(1);
    expect(stageOf('INTEGRATING').key).toBe('integrate');
    expect(stageOf('CANCELLED').key).toBe('stopped');
    expect(stageOf('CANCELLED', true)).toMatchObject({ key: 'split', kind: 'end' });
  });
});
