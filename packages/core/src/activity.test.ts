import { describe, expect, it } from 'vitest';
import { agentActivity, FLOW, stageOf } from './activity.ts';
import { PACKAGE_STATES } from './states.ts';

const line = (o: unknown) => JSON.stringify(o);
const use = (name: string, input: unknown) =>
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

describe('agentActivity', () => {
  it('turns stream-json events into plain sentences, newest last', () => {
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
      'notiert: Ich lese zuerst das PRD.',
      'liest docs/prd-v0.md',
      'sucht nach „FolioCore“',
      'ändert FolioCore/Library.swift',
      'führt aus: Tests ausführen',
      'ist fertig',
    ]);
  });

  it('keeps only the last n lines', () => {
    const log = [1, 2, 3].map((i) => use('Read', { file_path: `/a/f${i}` })).join('\n');
    expect(agentActivity(log, 2)).toEqual(['liest a/f2', 'liest a/f3']);
  });
});

describe('FLOW', () => {
  it('puts every state in exactly one stage', () => {
    for (const s of PACKAGE_STATES) expect(FLOW.filter((f) => f.states.includes(s))).toHaveLength(1);
    expect(stageOf('INTEGRATING').key).toBe('integrate');
  });
});
