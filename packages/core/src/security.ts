import type { SecurityOutput } from './contracts.ts';
import type { Policy } from './policy.ts';

type Finding = SecurityOutput['findings'][number];

/**
 * Applies gates.security_strictness to the agent's output (doc 03 §3):
 * strict fails on a FAIL decision or any finding, standard only on HIGH/CRITICAL findings.
 * `blocking` lists the findings the coder must fix.
 */
export function securityVerdict(
  output: SecurityOutput,
  strictness: Policy['gates']['security_strictness'],
): { fail: boolean; blocking: Finding[] } {
  if (strictness === 'strict') {
    return { fail: output.decision === 'FAIL' || output.findings.length > 0, blocking: output.findings };
  }
  const blocking = output.findings.filter((f) => f.severity !== 'MEDIUM');
  return { fail: blocking.length > 0, blocking };
}
