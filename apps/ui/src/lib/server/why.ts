import { listTransitions, type PackageRow, type TransitionRow } from '@factory/app/api';
import { db } from './db.ts';

export type Finding = {
  file?: string;
  fix_hint?: string;
  reviewer?: string;
  description?: string;
  severity?: string;
  category?: string;
  line?: number;
};
export const findingsOf = (t: TransitionRow | undefined): Finding[] =>
  (t?.context_payload_json as { findings?: Finding[] } | null)?.findings ?? [];
export const rounds = (p: PackageRow) =>
  (p.attempt_counters_json as { implement?: number } | null)?.implement ?? 0;

/** Plain-language input for "why does this task need me"; the UI words it. */
export async function why(p: PackageRow, transitions?: TransitionRow[]) {
  const esc = (p.escalation_context_json ?? {}) as {
    last?: { summary?: string };
    budget?: string;
    counters?: Record<string, number>;
  };
  const last = (transitions ?? (await listTransitions(db(), p.id))).findLast((t) => t.to_state === p.state);
  const findings = findingsOf(last);
  return {
    code: last?.reason_code ?? '',
    rounds: rounds(p),
    // Which budget stopped it and its count at that moment (the package's own counters may be reset).
    budget: esc.budget ?? '',
    tries: esc.counters?.[esc.budget ?? ''] ?? rounds(p),
    detail: esc.last?.summary ?? last?.summary ?? '',
    findings: findings.length,
    reviewer: findings[0]?.reviewer ?? '',
  };
}
