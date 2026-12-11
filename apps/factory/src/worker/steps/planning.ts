import { PlannerOutputSchema, packageScope, replan, subSlices } from '@factory/core';
import { recordUsage, transition } from '../../db/packages.ts';
import { insertSubSlices, packageWorkItems } from '../../db/work-items.ts';
import { git } from '../../git/exec.ts';
import { removeWorktree } from '../../git/worktree.ts';
import { writeArtifact } from '../artifacts.ts';
import { checkAborted, type Step } from '../context.ts';
import { liveLog } from '../paths.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace, withWorktreeLock } from '../workspace.ts';
import { startInScope } from './ready.ts';

/**
 * PLANNING → IMPLEMENTING with the execution plan (→ READY with SCOPE_WAIT on a scope overlap), or → CANCELLED (SPLIT) with one PRD_FEATURE
 * package per sub-slice when the plan exceeds pr_size_guardrails (files or estimated lines, doc 03 §3).
 * A slice still too big goes back to PLANNING with its plan as brief; one that cannot shrink is accepted.
 * A failed planner run throws: the worker's infra retry handles it.
 */
export const planning: Step = async (ctx, pkg) => {
  const { cfg, pool, project, signal } = ctx;
  const { bare, wt } = await openWorkspace(ctx, pkg);
  const size = project.policy.pr_and_integration.pr_size_guardrails;
  const res = await ctx.runner.runPlanner(
    {
      packageId: pkg.id,
      title: pkg.title,
      workItems: (await packageWorkItems(pool, pkg.id)).map((w) => ({
        title: w.title,
        body: w.body_markdown ?? '',
      })),
      maxFiles: size.max_files,
      maxLines: size.max_lines_changed,
      brief: pkg.slice_brief_markdown ?? undefined,
    },
    {
      cwd: wt,
      signal,
      timeoutMs: cfg.agentTimeoutSeconds * 1000,
      liveLog: liveLog(cfg.dataDir, pkg.id, 'plan'),
    },
  );
  await recordUsage(pool, pkg.id, res.usage);
  checkAborted(signal);
  const art = await writeArtifact(cfg.dataDir, pkg.id, 'plan', res.log);
  if (!res.ok) throw new Error(`planner failed: ${res.error}`);
  // The planner runs read-only; a changed worktree means the sandbox did not hold.
  if ((await git(wt, ['status', '--porcelain'])).stdout !== '') {
    throw new Error('planner changed the worktree');
  }
  const out = PlannerOutputSchema.parse(res.output);
  const patch = {
    execution_plan_markdown: out.plan_markdown,
    estimated_files_json: out.estimated_files,
    ux_relevant: out.ux_relevant,
  };
  const slices = subSlices(out, size);
  if (slices) {
    await transition(pool, {
      pkg,
      to: 'CANCELLED',
      workerId: cfg.workerId,
      reasonCode: 'SPLIT',
      summary: `split into ${slices.length} sub-slices: ${out.estimated_files.length} files, ~${out.estimated_lines ?? '?'} lines (max ${size.max_files} files, ${size.max_lines_changed} lines)`,
      context: { slices: slices.map((s) => s.title), log_path: art.path },
      patch,
      also: async (client, parent) => {
        // Still too big: plan again, but only while each split shrinks it (no endless loop).
        const parts = slices.map((s) => ({ ...s, replan: replan(s, out, size) }));
        await insertSubSlices(client, parent, parts, out.ux_relevant, cfg.workerId);
      },
    });
    // The sub-slices get worktrees of their own.
    await withWorktreeLock(ctx, () => removeWorktree(bare, wt)).catch((err: unknown) =>
      ctx.log.warn({ err, pkg: pkg.id }, 'worktree cleanup'),
    );
    return null;
  }
  // The plan reveals the files; wait in READY (plan kept) while a running package touches them.
  return startInScope(
    ctx,
    pkg,
    packageScope({ scope_hints_json: pkg.scope_hints_json, estimated_files_json: out.estimated_files }),
    (blocker) =>
      transition(pool, {
        pkg,
        to: 'READY',
        workerId: cfg.workerId,
        reasonCode: 'SCOPE_WAIT',
        summary: `plan ready, waiting for package ${blocker.id.slice(0, 8)} with an overlapping scope`,
        context: { blocker: blocker.id, log_path: art.path },
        patch,
        deferSeconds: cfg.waitSeconds,
      }),
    () =>
      enterImplementing(
        ctx,
        pkg,
        { reason_code: 'PLANNED', summary: `plan ready: ${out.estimated_files.length} file(s)` },
        { patch },
      ),
  );
};
