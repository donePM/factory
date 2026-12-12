import { type ReloopContext, ReloopContextSchema } from '@factory/core';
import { counters, lastReloop, recordUsage, transition } from '../../db/packages.ts';
import { packageWorkItems } from '../../db/work-items.ts';
import { filesWithConflictMarkers, restartOnTarget } from '../../git/integrate.ts';
import { branchDiff, commitAll } from '../../git/worktree.ts';
import { writeArtifact } from '../artifacts.ts';
import { runVerify } from '../commands.ts';
import { checkAborted, type Step } from '../context.ts';
import { liveLog, shortId } from '../paths.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace } from '../workspace.ts';

/** IMPLEMENTING → VERIFYING_LOCAL: one coder run, then the worker commits (decision 6). */
export const implementing: Step = async (ctx, pkg) => {
  const { cfg, pool, signal } = ctx;
  const { wt } = await openWorkspace(ctx, pkg);
  const last = await lastReloop(pool, pkg.id);
  const parsed = ReloopContextSchema.safeParse(last?.context_payload_json);
  // A first entry (from READY or PLANNING) is not a re-loop.
  const reloop =
    parsed.success && !['CLAIMED_FROM_READY', 'PLANNED'].includes(parsed.data.reason_code)
      ? parsed.data
      : null;

  // After a rebase conflict the change is re-applied on the new target; conflicts stay as markers.
  const conflict = reloop?.branch_head ? reloop : null;
  if (conflict?.branch_head) await restartOnTarget(wt, pkg.target_branch, conflict.branch_head, { signal });
  // A failed attempt on the conflict path must keep the conflict context for the next one.
  const carry: Partial<ReloopContext> = conflict
    ? {
        branch_head: conflict.branch_head,
        conflicted_files: conflict.conflicted_files ?? [],
        conflict_diff: conflict.conflict_diff ?? '',
      }
    : {};

  const attempt = counters(pkg).implement;
  const workItems = (await packageWorkItems(pool, pkg.id)).map((w) => ({
    title: w.title,
    body: w.body_markdown ?? '',
  }));
  const diff = conflict ? '' : await branchDiff(wt, pkg.target_branch);
  // The agent's sandbox has no network and may not write .git/config: fetch dependencies for it first.
  // A failure here shows up again in VERIFYING_LOCAL with its log.
  const { setup, step_timeout_seconds } = ctx.project.commands;
  if (setup) {
    await runVerify(
      { setup, step_timeout_seconds },
      { cwd: wt, signal, dataDir: cfg.dataDir, packageId: pkg.id, label: 'prepare', sandbox: cfg.sandbox },
    );
  }
  const res = await ctx.runner.runCoder(
    {
      packageId: pkg.id,
      title: pkg.title,
      workItems,
      diff,
      reloop,
      attempt,
      plan: pkg.execution_plan_markdown,
      remediation: pkg.loop_type === 'PR_REMEDIATION',
    },
    {
      cwd: wt,
      signal,
      timeoutMs: cfg.agentTimeoutSeconds * 1000,
      liveLog: liveLog(cfg.dataDir, pkg.id, 'build'),
    },
  );
  await recordUsage(pool, pkg.id, res.usage);
  checkAborted(signal);
  const art = await writeArtifact(cfg.dataDir, pkg.id, 'implement', res.log);

  if (!res.ok) {
    return enterImplementing(ctx, pkg, {
      ...carry,
      reason_code: 'AGENT_FAILED',
      summary: res.error,
      log_tail: art.tail,
      log_path: art.path,
    });
  }
  const markers = conflict ? await filesWithConflictMarkers(wt, conflict.conflicted_files ?? []) : [];
  if (markers.length > 0) {
    return enterImplementing(ctx, pkg, {
      ...carry,
      reason_code: 'AGENT_FAILED',
      summary: `conflict markers left in ${markers.join(', ')}`,
      log_tail: art.tail,
      log_path: art.path,
    });
  }
  const commit = await commitAll(wt, `factory(pkg-${shortId(pkg.id)}): ${pkg.title} [attempt ${attempt}]`, {
    signal,
  });
  // The agent found nothing to change on a branch that has work (often a flaky check): check it again.
  if (!commit && diff) {
    return transition(pool, {
      pkg,
      to: 'VERIFYING_LOCAL',
      workerId: cfg.workerId,
      reasonCode: 'NO_CHANGES',
      summary: 'the agent changed nothing; checking the branch again',
      context: { ...res.output, log_path: art.path },
    });
  }
  if (!commit) {
    return enterImplementing(ctx, pkg, {
      ...carry,
      reason_code: 'NO_CHANGES',
      summary: 'the agent finished without changing any file',
      log_tail: art.tail,
      log_path: art.path,
    });
  }
  return transition(pool, {
    pkg,
    to: 'VERIFYING_LOCAL',
    workerId: cfg.workerId,
    reasonCode: 'AGENT_DONE',
    summary: res.output.summary,
    context: { ...res.output, commit, log_path: art.path },
  });
};
