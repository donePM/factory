import picomatch from 'picomatch';
import type { ReviewerOutput } from './contracts.ts';
import type { Policy } from './policy.ts';

export const REVIEWER_KINDS = ['CODE_ARCH', 'UX_A11Y'] as const;
export type ReviewerKind = (typeof REVIEWER_KINDS)[number];

/** Work-item labels that always ask for the UX/A11y reviewer (doc 03 §5a). */
const UX_LABELS = ['ux', 'a11y', 'ui'];

/** Whether REVIEWING runs UX_A11Y next to CODE_ARCH: forced by policy, or triggered by labels or UI paths. */
export function uxReviewRequired(
  gates: Policy['gates'],
  labels: readonly string[],
  files: readonly string[],
): boolean {
  if (gates.ux_review !== 'auto') return gates.ux_review === 'always';
  if (labels.some((l) => UX_LABELS.includes(l.toLowerCase()))) return true;
  // A slash-free pattern such as *.vue matches in every folder; picomatch's basename option breaks the others.
  const pats = gates.ui_path_patterns;
  const byPath = picomatch(
    pats.filter((p) => p.includes('/')),
    { dot: true },
  );
  const byName = picomatch(
    pats.filter((p) => !p.includes('/')),
    { dot: true, basename: true },
  );
  return files.some((f) => byPath(f) || byName(f));
}

export type ReviewFinding = ReviewerOutput['findings'][number] & { reviewer: ReviewerKind };

/** REVIEWING passes only when every reviewer passed; findings carry their reviewer for the re-loop. */
export function reviewVerdict(results: readonly { kind: ReviewerKind; output: ReviewerOutput }[]): {
  passed: boolean;
  findings: ReviewFinding[];
} {
  return {
    passed: results.every((r) => r.output.decision === 'PASSED'),
    findings: results.flatMap((r) => r.output.findings.map((f) => ({ reviewer: r.kind, ...f }))),
  };
}
