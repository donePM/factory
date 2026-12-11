import { z } from 'zod';
import { LOOP_TYPES } from './states.ts';

/** projects.commands_json (doc 01 §4.1). Missing keys are skipped by the verifier. */
export const CommandsSchema = z
  .object({
    setup: z.string().min(1).optional(),
    lint: z.string().min(1).optional(),
    typecheck: z.string().min(1).optional(),
    test: z.string().min(1).optional(),
    a11y_runtime: z.string().min(1).optional(),
    step_timeout_seconds: z.number().int().positive().default(600),
  })
  .strict();
export type Commands = z.infer<typeof CommandsSchema>;

/** Order in which VERIFYING_LOCAL (and the post-rebase check) runs the commands. */
export const VERIFY_STEPS = ['setup', 'lint', 'typecheck', 'test'] as const;
export type VerifyStep = (typeof VERIFY_STEPS)[number];

const loopType = z.enum(LOOP_TYPES);

/** projects.policy_json (doc 01 §4.2). Every field has the documented default. */
export const PolicySchema = z.object({
  bundling: z
    .object({
      mode: z.enum(['preserve', 'auto']).default('preserve'),
      debounce_seconds: z.number().int().nonnegative().default(180),
      suggest_groupings: z.boolean().default(true),
    })
    .prefault({}),
  pr_and_integration: z
    .object({
      max_open_factory_prs: z.number().int().positive().default(4),
      pr_size_guardrails: z
        .object({
          max_files: z.number().int().positive().default(8),
          max_lines_changed: z.number().int().positive().default(400),
        })
        .prefault({}),
      auto_merge: z
        .object({
          enabled: z.boolean().default(true),
          allowed_loop_types: z.array(loopType).default(['SMALL_TASK', 'DEPENDABOT_BATCH']),
          require_human_approval_on_paths: z
            .array(z.string().min(1))
            .default(['database/migrations/**', 'app/Domain/Auth/**', 'app/Domain/Billing/**']),
        })
        .prefault({}),
    })
    .prefault({}),
  dependencies: z
    .object({
      mode: z.enum(['batched_after_cooldown', 'immediate']).default('batched_after_cooldown'),
      cooldown_hours: z.number().int().nonnegative().default(48),
      security_advisory_bypass_cooldown: z.boolean().default(true),
      bundle_by: z.enum(['ecosystem', 'ecosystem_and_semver_minor']).default('ecosystem_and_semver_minor'),
    })
    .prefault({}),
  gates: z
    .object({
      security_strictness: z.enum(['strict', 'standard']).default('strict'),
      ux_review: z.enum(['auto', 'always', 'never']).default('auto'),
      ui_path_patterns: z
        .array(z.string().min(1))
        .default(['resources/js/**', 'src/components/**', '*.vue', '*.tsx', '*.css']),
    })
    .prefault({}),
  budgets: z
    .object({
      max_implement_attempts: z.number().int().positive().default(3),
      max_security_rejections: z.number().int().positive().default(2),
      max_review_rejections: z.number().int().positive().default(2),
      max_rebase_attempts: z.number().int().positive().default(2),
      package_timeout_minutes: z.number().int().positive().default(45),
      /** Hard limit over the package's lifetime (doc 10 §2); unset means no limit. */
      max_tokens_per_package: z.number().int().positive().optional(),
    })
    .prefault({}),
  /** Feedback on the GitHub issues and PRs a package works on. */
  tracker: z
    .object({
      assign: z.boolean().default(true),
      /** GitHub login to assign; empty assigns nobody (a GitHub App cannot be an assignee). */
      assignee: z.string().default(''),
      in_progress_label: z.string().default('factory:in-progress'),
      /** Issues only; PRs are never closed. */
      on_done: z.enum(['comment', 'close']).default('comment'),
    })
    .prefault({}),
});
export type Policy = z.infer<typeof PolicySchema>;

/** project_ingest_sources.ownership_rules_json (doc 01 §4.3). */
export const OwnershipRulesSchema = z.object({
  allowed_assignees: z.array(z.string()).default([]),
  required_labels: z.array(z.string()).default([]),
  excluded_labels: z.array(z.string()).default(['wontfix', 'human-only', 'blocked']),
  recheck_ownership_before_implement: z.boolean().default(true),
});
export type OwnershipRules = z.infer<typeof OwnershipRulesSchema>;

export function parsePolicy(raw: unknown): Policy {
  return PolicySchema.parse(raw ?? {});
}

export function parseCommands(raw: unknown): Commands {
  return CommandsSchema.parse(raw ?? {});
}
