import { parsePolicy, type ReviewerKind } from '@factory/core';
import type { CoderInput, PlannerInput, ReviewerInput, SecurityInput } from './types.ts';

const MAX_DIFF = 30_000;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n… (truncated)` : s);

// Reviewers without memory find a new side issue every round; one full pass plus the history converges.
const ONE_PASS =
  'Report every problem you find in this one pass, not just the first few: each extra round costs the coder an attempt.';
const history = (earlier: unknown[] | undefined) =>
  earlier?.length
    ? [
        '## Earlier rounds',
        'You reviewed this package before. These findings were sent back and the coder has worked on them since:',
        '```json',
        clip(JSON.stringify(earlier, null, 2), MAX_DIFF / 3),
        '```',
        'Check first that each of them is fixed. Report a new problem only when it is real and you would block a release for it.',
      ]
    : [];

/** Coder prompt per doc 03 §2.4: work items, current diff, last re-loop context. */
export function coderPrompt(input: CoderInput): string {
  const parts = [
    `You are the coding agent of a software factory. Work package: "${input.title}" (attempt ${input.attempt}).`,
    'Make the change in the current working directory. Do not commit, do not push, do not switch branches: the factory commits for you.',
    'Keep the change minimal and run the project checks you can find before you finish.',
    '## Work items',
    ...input.workItems.map((w) => `### ${w.title}\n\n${w.body}`),
  ];
  if (input.plan) parts.push('## Plan', input.plan);
  if (input.remediation) {
    parts.push(
      '## Existing pull request',
      "This branch is an open pull request by someone else. Make its failing checks pass with the smallest change; keep the author's changes and intent.",
    );
  }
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

/** Planner prompt per doc 03 §3 (PLANNING): read the repo, plan the PRD, split it when it is too big. */
export function plannerPrompt(input: PlannerInput): string {
  const parts = [
    `You are the planning agent of a software factory. Feature: "${input.title}".`,
    'Do not change any file. First read the repository in the current working directory: the code and every Markdown file (*.md) you can find. Open the images the Markdown files link to (mockups, screenshots); they are context for the work items.',
    'The work items below set the scope. Plan only what they ask for, including the documents they name; other Markdown files (for example later versions of a PRD) are background, never extra requirements.',
    '## Work items',
    ...input.workItems.map((w) => `### ${w.title}\n\n${w.body}`),
  ];
  if (input.brief) {
    parts.push(
      '## Your part',
      'This package is one slice of a bigger split. Plan only this part of the work items; the other slices cover the rest:',
      input.brief,
    );
  }
  parts.push(
    '## Task',
    'Compare every requirement of the work items with what the repository already has and plan only what is missing. Write an execution plan for a coding agent and list every file you expect to change. Set ux_relevant when the change touches the user interface.',
    'Estimate the lines the plan changes (added plus removed, tests included) as estimated_lines.',
    `If the plan touches more than ${input.maxFiles} files or changes more than ${input.maxLines} lines, split it into as many split_recommendations as it needs: small sub-slices with their own plan, files and estimated_lines, each mergeable on its own, in merge order. Aim for at most ${input.maxFiles} files and ${input.maxLines} lines per slice. Put security-sensitive code (sanitizing, CSP, link or URL handling, auth, file access) into a slice of its own, so its review stays small. Slices run in parallel unless one needs another: set "after" to the 0-based indexes of only the earlier slices it really needs to build on, and prefer a slice early in the list (a small slice that only needs the app skeleton, such as an icon, waits for the skeleton, not for later features). Keep chains short so a finished slice can start several others. Otherwise leave split_recommendations empty.`,
    'End plan_markdown with two lists so no requirement gets lost: "## Requirement -> slice" (every open requirement and the slice title that implements it) and "## Requirement -> already done" (every requirement the repository already meets, with the file that shows it).',
    '## Answer',
    'Finish with a JSON object: {"plan_markdown": string, "estimated_files": string[], "estimated_lines": number, "ux_relevant": boolean, "split_recommendations": [{"title": string, "plan_markdown": string, "estimated_files": string[], "estimated_lines": number, "after"?: number[]}]}.',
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
    ONE_PASS,
    ...history(input.earlier),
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

const REVIEWER_ANSWER =
  'Finish with a JSON object: {"decision": "PASSED"|"CHANGES_REQUESTED", "findings": [{"file": string, "wcag_criterion"?: string, "description": string, "fix_hint": string}]}. Request changes only for real problems, not for taste.';

/** CODE_ARCH reviewer prompt (doc 03 §3, REVIEWING). */
export function codeArchPrompt(input: ReviewerInput): string {
  return [
    `You are the code and architecture reviewer of a software factory. Work package: "${input.title}".`,
    'Review the change below for correctness, fit with the existing architecture and conventions, readability, missing or weak tests, and error handling.',
    'You may read files in the current working directory for context. Do not change anything.',
    ONE_PASS,
    ...history(input.earlier),
    '## Diff',
    '```diff',
    clip(input.diff, MAX_DIFF),
    '```',
    '## Answer',
    REVIEWER_ANSWER,
  ].join('\n\n');
}

/** UX_A11Y reviewer prompt (doc 03 §3): WCAG 2.1/2.2 AA, the runtime report first. */
export function uxA11yPrompt(input: ReviewerInput): string {
  const parts = [
    `You are the UX and accessibility reviewer of a software factory. Work package: "${input.title}".`,
    'Review the change below against WCAG 2.1 and 2.2 level AA and for clear, consistent user flows: labels, focus order, keyboard use, contrast, error messages, states.',
    'You may read files in the current working directory for context. Do not change anything. Name the WCAG criterion of each accessibility finding.',
    ONE_PASS,
    ...history(input.earlier),
  ];
  if (input.a11yReport) {
    parts.push(
      '## Accessibility runtime report (read this first)',
      '```',
      clip(input.a11yReport, MAX_DIFF),
      '```',
    );
  }
  parts.push('## Diff', '```diff', clip(input.diff, MAX_DIFF), '```', '## Answer', REVIEWER_ANSWER);
  return parts.join('\n\n');
}

/** Every agent prompt with ‹placeholders› for its inputs, as the UI's prompts page shows them. */
export function promptCatalog(): {
  agent: 'CODER' | 'PLANNER' | 'SECURITY' | ReviewerKind;
  prompt: string;
}[] {
  const base = { packageId: '', title: '‹title›', diff: '‹diff of the branch against its target›' };
  const workItems = [{ title: '‹work item title›', body: '‹work item text›' }];
  const size = parsePolicy({}).pr_and_integration.pr_size_guardrails;
  const earlier = ['‹findings of earlier rounds, only from round 2 on›'];
  return [
    {
      agent: 'PLANNER',
      // The size limits come from the project rules; the defaults stand in for them.
      prompt: plannerPrompt({
        ...base,
        workItems,
        maxFiles: size.max_files,
        maxLines: size.max_lines_changed,
        brief: '‹the part of a split›',
      }),
    },
    {
      agent: 'CODER',
      prompt: coderPrompt({
        ...base,
        workItems,
        attempt: 2,
        plan: '‹plan of the planner›',
        reloop: {
          reason_code: 'VERIFY_FAILED',
          summary: '‹why the last attempt came back›',
          log_tail: '‹log tail›',
        },
      }),
    },
    {
      agent: 'SECURITY',
      prompt: securityPrompt({ ...base, dependencyFiles: ['‹changed lock file›'], earlier }),
    },
    { agent: 'CODE_ARCH', prompt: codeArchPrompt({ ...base, earlier }) },
    {
      agent: 'UX_A11Y',
      prompt: uxA11yPrompt({ ...base, earlier, a11yReport: '‹report of the a11y runtime command›' }),
    },
  ];
}
