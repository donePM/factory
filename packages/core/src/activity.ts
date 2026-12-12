import type { PackageState } from './states.ts';

/** One station of the process view in the UI, in words a non-developer understands. */
export type Stage = {
  key: string;
  label: string;
  hint: string;
  states: readonly PackageState[];
  /** main: the normal path; human: waits for a person; end: finished or stopped. */
  kind: 'main' | 'human' | 'end';
};

export const FLOW: readonly Stage[] = [
  {
    key: 'ready',
    label: 'Bereit',
    hint: 'Die Aufgabe ist angelegt und wartet, bis die KI frei ist.',
    states: ['READY'],
    kind: 'main',
  },
  {
    key: 'plan',
    label: 'Planen',
    hint: 'Die KI liest das Projekt und plant, was zu tun ist.',
    states: ['PLANNING'],
    kind: 'main',
  },
  {
    key: 'build',
    label: 'Umsetzen',
    hint: 'Die KI schreibt Code und Tests.',
    states: ['IMPLEMENTING'],
    kind: 'main',
  },
  {
    key: 'check',
    label: 'Testen',
    hint: 'Build und automatische Tests laufen.',
    states: ['VERIFYING_LOCAL'],
    kind: 'main',
  },
  {
    key: 'security',
    label: 'Sicherheit',
    hint: 'Eine zweite KI sucht nach Sicherheitslücken.',
    states: ['SECURITY_REVIEW'],
    kind: 'main',
  },
  {
    key: 'review',
    label: 'Begutachten',
    hint: 'KI-Gutachter prüfen Qualität und Bedienbarkeit.',
    states: ['REVIEWING'],
    kind: 'main',
  },
  {
    key: 'integrate',
    label: 'Zusammenführen',
    hint: 'Die Änderung wird als Pull Request in das Projekt übernommen.',
    states: ['AWAITING_INTEGRATION', 'INTEGRATING'],
    kind: 'main',
  },
  { key: 'done', label: 'Fertig', hint: 'Die Änderung ist im Projekt.', states: ['COMPLETED'], kind: 'end' },
  /** A planned PRD that went CANCELLED (SPLIT) into slices; no state of its own, see stageOf. */
  {
    key: 'split',
    label: 'Aufgeteilt',
    hint: 'Die Planung ist fertig; die Teilaufgaben laufen einzeln weiter.',
    states: [],
    kind: 'end',
  },
  {
    key: 'approve',
    label: 'Wartet auf Freigabe',
    hint: 'Ein Mensch muss die Änderung freigeben.',
    states: ['AWAITING_HUMAN_APPROVAL'],
    kind: 'human',
  },
  {
    key: 'escalated',
    label: 'Braucht Hilfe',
    hint: 'Die KI kommt nicht weiter; ein Mensch muss entscheiden.',
    states: ['ESCALATED'],
    kind: 'human',
  },
  {
    key: 'stopped',
    label: 'Abgebrochen',
    hint: 'Gescheitert oder bewusst abgebrochen.',
    states: ['FAILED', 'CANCELLED'],
    kind: 'end',
  },
];

/** split: the package was split into slices (reason SPLIT), which ends it well, not as a stop. */
export const stageOf = (state: PackageState, split = false): Stage =>
  FLOW.find((s) => (split && state === 'CANCELLED' ? s.key === 'split' : s.states.includes(state))) ??
  (FLOW[0] as Stage);

const short = (path: unknown) =>
  String(path ?? '')
    .split('/')
    .filter(Boolean)
    .slice(-2)
    .join('/');
const clip = (text: string, n = 120) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export type TranscriptEntry = {
  kind: 'say' | 'think' | 'call' | 'output' | 'end';
  text: string;
  error?: boolean;
};

/** Everything an agent run did, in order, from its stream-json log: its words, tool calls and their output. */
export function agentTranscript(streamJson: string): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (const raw of streamJson.split('\n')) {
    let ev: {
      type?: string;
      is_error?: boolean;
      result?: string;
      total_cost_usd?: number;
      message?: { content?: unknown };
    };
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    if (ev.type === 'result') {
      const cost = ev.total_cost_usd ? ` · $${ev.total_cost_usd.toFixed(2)}` : '';
      out.push({ kind: 'end', text: `${ev.result ?? ''}${cost}`.trim(), error: !!ev.is_error });
    }
    if (!Array.isArray(ev.message?.content)) continue;
    for (const c of ev.message.content as {
      type?: string;
      text?: string;
      thinking?: string;
      name?: string;
      input?: Record<string, unknown>;
      content?: unknown;
      is_error?: boolean;
    }[]) {
      if (c.type === 'text' && c.text?.trim()) out.push({ kind: 'say', text: c.text.trim() });
      if (c.type === 'thinking' && c.thinking?.trim()) out.push({ kind: 'think', text: c.thinking.trim() });
      if (c.type === 'tool_use' && c.name) {
        const cmd = typeof c.input?.command === 'string' ? c.input.command : null;
        out.push({
          kind: 'call',
          text: cmd ? `${c.name}: ${cmd}` : `${c.name} ${JSON.stringify(c.input ?? {}, null, 2)}`,
        });
      }
      if (c.type === 'tool_result') {
        const text = Array.isArray(c.content)
          ? (c.content as { text?: string }[]).map((p) => p.text ?? '').join('\n')
          : String(c.content ?? '');
        out.push({ kind: 'output', text: clip(text, 8000), error: !!c.is_error });
      }
    }
  }
  return out;
}

/** One readable step of the agent; the UI words it in the chosen language. */
export type AgentStep = {
  do: 'note' | 'read' | 'search' | 'edit' | 'write' | 'run' | 'todo' | 'tool' | 'done' | 'error';
  what?: string;
};

function toolStep(name: string, input: Record<string, unknown>): AgentStep {
  switch (name) {
    case 'Read':
      return { do: 'read', what: short(input.file_path) };
    case 'Grep':
    case 'Glob':
      return { do: 'search', what: clip(String(input.pattern ?? ''), 60) };
    case 'Edit':
    case 'MultiEdit':
      return { do: 'edit', what: short(input.file_path) };
    case 'Write':
      return { do: 'write', what: short(input.file_path) };
    case 'Bash':
      return { do: 'run', what: clip(String(input.description || input.command || ''), 80) };
    case 'TodoWrite':
      return { do: 'todo' };
    default:
      return { do: 'tool', what: name };
  }
}

/** Last n steps of a `claude -p --output-format stream-json` log, newest last; unknown lines are skipped. */
export function agentActivity(streamJson: string, n = 30): AgentStep[] {
  const out: AgentStep[] = [];
  for (const raw of streamJson.split('\n')) {
    let ev: { type?: string; is_error?: boolean; message?: { content?: unknown } };
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    if (ev.type === 'result') out.push({ do: ev.is_error ? 'error' : 'done' });
    if (ev.type !== 'assistant' || !Array.isArray(ev.message?.content)) continue;
    for (const c of ev.message.content as {
      type?: string;
      text?: string;
      name?: string;
      input?: unknown;
    }[]) {
      if (c.type === 'text' && c.text?.trim())
        out.push({ do: 'note', what: clip(c.text.trim().split('\n')[0] ?? '') });
      if (c.type === 'tool_use' && c.name)
        out.push(toolStep(c.name, (c.input ?? {}) as Record<string, unknown>));
    }
  }
  return out.slice(-n);
}
