import { PlannerOutputSchema, subSlices } from '@factory/core';
import { transition } from '../../db/packages.ts';
import { insertSubSlices, packageWorkItems } from '../../db/work-items.ts';
import { git } from '../../git/exec.ts';
import { removeWorktree } from '../../git/worktree.ts';
import { writeArtifact } from '../artifacts.ts';
import { checkAborted, type Step } from '../context.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace, withWorktreeLock } from '../workspace.ts';

/**
 * PLANNING → IMPLEMENTING with the execution plan, or → CANCELLED (SPLIT) with one PRD_FEATURE
 * package per sub-slice when the plan exceeds pr_size_guardrails.max_files (doc 03 §3).
 * A failed planner run throws: the worker's infra retry handles it.
 */
export const planning: Step = async (ctx, pkg) => {
  const { cfg, pool, project, signal } = ctx;
  const { bare, wt } = await openWorkspace(ctx, pkg);
  const maxFiles = project.policy.pr_and_integration.pr_size_guardrails.max_files;
  const res = await ctx.runner.runPlanner(
    {
      packageId: pkg.id,
      title: pkg.title,
      workItems: (await packageWorkItems(pool, pkg.id)).map((w) => ({
        title: w.title,
        body: w.body_markdown ?? '',
      })),
      maxFiles,
    },
    { cwd: wt, signal, timeoutMs: cfg.agentTimeoutSeconds * 1000 },
  );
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
  const slices = subSlices(out, maxFiles);
  if (slices) {
    await transition(pool, {
      pkg,
      to: 'CANCELLED',
      workerId: cfg.workerId,
      reasonCode: 'SPLIT',
      summary: `split into ${slices.length} sub-slices: ${out.estimated_files.length} files > max_files ${maxFiles}`,
      context: { slices: slices.map((s) => s.title), log_path: art.path },
      patch,
      also: async (client, parent) => {
        await insertSubSlices(client, parent, slices, out.ux_relevant, cfg.workerId);
      },
    });
    // The sub-slices get worktrees of their own.
    await withWorktreeLock(ctx, () => removeWorktree(bare, wt)).catch((err: unknown) =>
      ctx.log.warn({ err, pkg: pkg.id }, 'worktree cleanup'),
    );
    return null;
  }
  // shortcut: PLANNING → IMPLEMENTING skips the scope check of READY, add it with the slice-6 scheduler.
  return enterImplementing(
    ctx,
    pkg,
    { reason_code: 'PLANNED', summary: `plan ready: ${out.estimated_files.length} file(s)` },
    { patch },
  );
};
