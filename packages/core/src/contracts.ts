import { z } from 'zod';

/** Coder output (doc 03 §3, IMPLEMENTING). */
export const CoderOutputSchema = z.object({
  summary: z.string().min(1),
  changed_files: z.array(z.string()),
  notes: z.string().default(''),
});
export type CoderOutput = z.infer<typeof CoderOutputSchema>;

/** Planner output (doc 03 §3, PLANNING) – Slice 2+. */
export const PlannerOutputSchema = z.object({
  plan_markdown: z.string().min(1),
  estimated_files: z.array(z.string()),
  /** The planner's guess of the changed lines, checked against max_lines_changed. */
  estimated_lines: z.number().int().nonnegative().optional(),
  ux_relevant: z.boolean(),
  /** Sub-slices, each mergeable on its own in this order (doc 03 §3, PLANNING). */
  split_recommendations: z
    .array(
      z.object({
        title: z.string().min(1),
        plan_markdown: z.string().min(1),
        estimated_files: z.array(z.string()),
        estimated_lines: z.number().int().nonnegative().optional(),
        /** Indexes of earlier slices this one builds on; without it the slice can run in parallel. */
        after: z.union([z.number().int().min(0), z.array(z.number().int().min(0))]).optional(),
      }),
    )
    // shortcut: a safety cap only; raise it if a PRD ever needs more slices.
    .max(1000)
    // A later or unknown index would silently drop the dependency and run the slice in parallel.
    .superRefine((slices, ctx) =>
      slices.forEach((s, i) => {
        if (s.after !== undefined && [s.after].flat().some((a) => a >= i))
          ctx.addIssue({
            code: 'custom',
            path: [i, 'after'],
            message: `slice ${i} may only build on earlier slices`,
          });
      }),
    )
    .default([]),
});
export type PlannerOutput = z.infer<typeof PlannerOutputSchema>;

/** Security gate output (doc 03 §3, SECURITY_REVIEW) – Slice 2. */
export const SecurityOutputSchema = z.object({
  decision: z.enum(['PASS', 'FAIL']),
  findings: z.array(
    z.object({
      severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM']),
      file: z.string(),
      line: z.number().int().nonnegative(),
      category: z.string(),
      fix_hint: z.string(),
    }),
  ),
});
export type SecurityOutput = z.infer<typeof SecurityOutputSchema>;

/** Domain reviewer output (doc 03 §3, REVIEWING) – Slice 3. */
export const ReviewerOutputSchema = z.object({
  decision: z.enum(['PASSED', 'CHANGES_REQUESTED']),
  findings: z.array(
    z.object({
      file: z.string(),
      wcag_criterion: z.string().optional(),
      description: z.string(),
      fix_hint: z.string(),
    }),
  ),
});
export type ReviewerOutput = z.infer<typeof ReviewerOutputSchema>;

/** Why a package went back to IMPLEMENTING or stopped – stored as state_transitions.reason_code. */
export const REASON_CODES = [
  'CREATED',
  'CLAIMED_FROM_READY',
  'PLANNED',
  'SCOPE_WAIT',
  'SPLIT',
  'OWNERSHIP_CHANGED',
  'WORKTREE_READY',
  'AGENT_DONE',
  'AGENT_FAILED',
  'NO_CHANGES',
  'VERIFY_PASSED',
  'VERIFY_FAILED',
  'VERIFY_FAILED_UNCHANGED',
  'SECURITY_PASSED',
  'SECURITY_FAILED',
  'REVIEW_PASSED',
  'REVIEW_CHANGES_REQUESTED',
  'LOCK_ACQUIRED',
  'REBASE_CONFLICT',
  'POST_REBASE_CHECK_FAILED',
  'TARGET_MOVED',
  'CI_PENDING',
  'CI_FAILED',
  'CI_TIMEOUT',
  'PR_LIMIT_REACHED',
  'MERGED',
  'PR_UPDATED',
  'PR_HEAD_MOVED',
  'NEEDS_APPROVAL',
  'HUMAN_APPROVED',
  'HUMAN_RETRY',
  'HUMAN_RESET',
  'HUMAN_CANCELLED',
  'HUMAN_RESCOPED',
  'HUMAN_FIX',
  'HUMAN_MERGE',
  'HUMAN_MERGED_OUTSIDE',
  'FIX_NOT_FOUND',
  'BUDGET_EXHAUSTED',
  'PACKAGE_TIMEOUT',
  'CONFIG_INVALID',
  'INFRA_ERROR',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** The re-loop context a coder reads on its next attempt (doc 03 §2.4). */
export const ReloopContextSchema = z.object({
  reason_code: z.enum(REASON_CODES),
  summary: z.string(),
  log_tail: z.string().optional(),
  log_path: z.string().optional(),
  conflicted_files: z.array(z.string()).optional(),
  conflict_diff: z.string().optional(),
  /** Package branch head at the conflict: the next attempt re-applies it on top of the new target. */
  branch_head: z.string().optional(),
  findings: z.array(z.unknown()).optional(),
});
export type ReloopContext = z.infer<typeof ReloopContextSchema>;

/** egress_outbox.payload_json of OPEN_PR: the dispatcher opens (or finds) the PR for the pushed branch. */
export const OpenPrPayloadSchema = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  head: z.string().min(1),
  base: z.string().min(1),
  title: z.string().min(1),
  body: z.string(),
});
export type OpenPrPayload = z.infer<typeof OpenPrPayloadSchema>;

/** egress_outbox.payload_json of MERGE_PR: the target was fast-forwarded; GitHub marks the PR merged. */
export const MergePrPayloadSchema = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  pr_number: z.number().int().positive(),
  sha: z.string().min(7),
});
export type MergePrPayload = z.infer<typeof MergePrPayloadSchema>;

/** egress_outbox.payload_json of CLOSE_PR: a bundled Dependabot PR whose update the factory merged. */
export const ClosePrPayloadSchema = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  pr_number: z.number().int().positive(),
  comment: z.string().min(1),
});
export type ClosePrPayload = z.infer<typeof ClosePrPayloadSchema>;

/** egress_outbox.payload_json of UPDATE_PR: the factory pushed a fix onto an existing PR (PR_REMEDIATION). */
export const UpdatePrPayloadSchema = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  pr_number: z.number().int().positive(),
  comment: z.string().min(1),
});
export type UpdatePrPayload = z.infer<typeof UpdatePrPayloadSchema>;

/** Assign, label, comment on and maybe close a GitHub issue or PR (through the issues API). */
export const TrackIssuePayloadSchema = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  number: z.number().int().positive(),
  assignees: z.array(z.string().min(1)).default([]),
  add_label: z.string().min(1).optional(),
  remove_label: z.string().min(1).optional(),
  comment: z.string().min(1).optional(),
  close: z.boolean().default(false),
});
export type TrackIssuePayload = z.infer<typeof TrackIssuePayloadSchema>;
