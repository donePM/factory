import type { CoderInput, SecurityInput } from './types.ts';

const MAX_DIFF = 30_000;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n… (truncated)` : s);

/** Coder prompt per doc 03 §2.4: work items, current diff, last re-loop context. */
export function coderPrompt(input: CoderInput): string {
  const parts = [
    `You are the coding agent of a software factory. Work package: "${input.title}" (attempt ${input.attempt}).`,
    'Make the change in the current working directory. Do not commit, do not push, do not switch branches: the factory commits for you.',
    'Keep the change minimal and run the project checks you can find before you finish.',
    '## Work items',
    ...input.workItems.map((w) => `### ${w.title}\n\n${w.body}`),
  ];
  if (input.diff.trim()) {
    parts.push('## Changes already made on this branch', '```diff', clip(input.diff, MAX_DIFF), '```');
  }
  const r = input.reloop;
  if (r) {
    parts.push(`## Why the previous attempt came back (${r.reason_code})`, r.summary);
    if (r.log_tail) parts.push('Log tail:', '```', r.log_tail, '```');
    if (r.conflicted_files?.length) {
      parts.push(
        `Rebasing onto the target branch conflicted in: ${r.conflicted_files.join(', ')}.`,
        'Your previous change has been re-applied on top of the new target code as uncommitted changes; the conflicting files contain conflict markers. Resolve every marker so the change fits the new code. The conflict as the rebase saw it:',
        '```diff',
        clip(r.conflict_diff ?? '', MAX_DIFF),
        '```',
      );
    }
    if (r.findings?.length) parts.push('Findings:', '```json', JSON.stringify(r.findings, null, 2), '```');
  }
  parts.push(
    '## Answer',
    'Finish with a JSON object: {"summary": string, "changed_files": string[], "notes": string}.',
  );
  return parts.join('\n\n');
}

/** Security gate prompt per doc 03 §3: the diff and dependency changes; strictness is applied by the factory. */
export function securityPrompt(input: SecurityInput): string {
  const parts = [
    `You are the security reviewer of a software factory. Work package: "${input.title}".`,
    'Review the change below for security problems it introduces: injection, XSS, broken authentication or authorization, secrets in code, unsafe deserialization, path traversal, SSRF, insecure crypto, and risky dependency changes.',
    'You may read files in the current working directory for context. Do not change anything.',
    'Report every real problem as a finding with severity CRITICAL, HIGH or MEDIUM, the file, the line (0 if unknown), a short category and a concrete fix hint. Do not report style issues or problems the change does not touch.',
    '## Diff',
    '```diff',
    clip(input.diff, MAX_DIFF),
    '```',
  ];
  if (input.dependencyFiles.length) {
    parts.push(
      `Dependency files changed: ${input.dependencyFiles.join(', ')}. Check the added or upgraded packages.`,
    );
  }
  parts.push(
    '## Answer',
    'Finish with a JSON object: {"decision": "PASS"|"FAIL", "findings": [{"severity": "CRITICAL"|"HIGH"|"MEDIUM", "file": string, "line": number, "category": string, "fix_hint": string}]}.',
  );
  return parts.join('\n\n');
}
