import type { CoderInput } from './types.ts';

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
