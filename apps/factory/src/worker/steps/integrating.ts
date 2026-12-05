import { bump, decideMerge, exhaustedBudget } from '@factory/core';
import { acquireBranchLock } from '../../db/locks.ts';
import { counters, defer, listTransitions, transition } from '../../db/packages.ts';
import { revParse } from '../../git/bare-repo.ts';
import { ffPush, pushBranch, rebaseOnto } from '../../git/integrate.ts';
import { diffStat, removeWorktree } from '../../git/worktree.ts';
import { runVerify } from '../commands.ts';
import { checkAborted, type Step } from '../context.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace, withWorktreeLock } from '../workspace.ts';

const TARGET_MOVED_RETRY_SECONDS = 30;

/**
 * INTEGRATING: rebase onto the fresh target, re-check if the base moved, push the package branch,
 * then fast-forward the target (auto-merge policy or human approval) or wait for approval.
 */
export const integrating: Step = async (ctx, pkg) => {
  const { cfg, pool, project, signal } = ctx;
  const target = pkg.target_branch;
  if (!(await acquireBranchLock(pool, project.id, target, pkg.id, cfg.leaseSeconds * 4))) {
    await defer(pool, pkg, cfg.workerId, cfg.waitSeconds);
    return null;
  }
  const { bare, wt, branch } = await openWorkspace(ctx, pkg, { fetch: true });

  const before = await revParse(wt, 'HEAD');
  const rebase = await rebaseOnto(wt, target, { signal });
  if (!rebase.ok) {
    return enterImplementing(
      ctx,
      pkg,
      {
        reason_code: 'REBASE_CONFLICT',
        summary: `rebase onto ${target} conflicts in ${rebase.conflictedFiles.join(', ')}`,
        conflicted_files: rebase.conflictedFiles,
        conflict_diff: rebase.conflictDiff,
        branch_head: before ?? undefined,
      },
      { failed: 'rebase' },
    );
  }
  const head = await revParse(wt, 'HEAD');
  if (head !== before) {
    const check = await runVerify(project.commands, {
      cwd: wt,
      signal,
      dataDir: cfg.dataDir,
      packageId: pkg.id,
      label: 'post-rebase',
    });
    checkAborted(signal);
    if (!check.ok) {
      return enterImplementing(
        ctx,
        pkg,
        {
          reason_code: 'POST_REBASE_CHECK_FAILED',
          summary: `after rebase onto ${target}: ${check.summary}`,
          log_tail: check.logTail,
          log_path: check.logPath,
        },
        { failed: 'verify' },
      );
    }
  }
  await pushBranch(wt, branch, { signal });

  const stat = await diffStat(wt, target);
  const decision = decideMerge({
    policy: project.policy,
    loopType: pkg.loop_type,
    changedFiles: stat.files.map((f) => f.path),
    linesChanged: stat.lines,
    approved: pkg.approved_at !== null,
  });
  if (!decision.merge) {
    await transition(pool, {
      pkg,
      to: 'AWAITING_HUMAN_APPROVAL',
      workerId: cfg.workerId,
      reasonCode: 'NEEDS_APPROVAL',
      summary:
        decision.reason === 'protected_paths'
          ? `protected paths changed: ${decision.paths.join(', ')}`
          : decision.reason === 'pr_too_large'
            ? `PR too large: ${stat.files.length} files, ${stat.lines} lines`
            : `no auto-merge (${decision.reason}); branch ${branch} is pushed`,
      context: {
        reason: decision.reason,
        paths: decision.paths,
        files: stat.files.length,
        lines: stat.lines,
        branch,
        commit: head,
      },
    });
    return null;
  }

  const push = await ffPush(wt, target, { signal });
  if (!push.ok) {
    // Someone pushed to the target since our fetch (decision 14): one free retry, then it counts as a rebase.
    const previous = (await listTransitions(pool, pkg.id)).at(-1);
    if (previous?.reason_code !== 'TARGET_MOVED') {
      return transition(pool, {
        pkg,
        to: 'INTEGRATING',
        workerId: cfg.workerId,
        reasonCode: 'TARGET_MOVED',
        summary: `${target} moved during integration, retrying`,
      });
    }
    const c = bump(counters(pkg), 'rebase');
    if (exhaustedBudget(c, project.policy.budgets)) {
      await transition(pool, {
        pkg,
        to: 'ESCALATED',
        workerId: cfg.workerId,
        reasonCode: 'BUDGET_EXHAUSTED',
        summary: `${target} keeps moving during integration`,
        patch: {
          attempt_counters_json: c,
          escalation_context_json: { budget: 'rebase', counters: c, last: { reason_code: 'TARGET_MOVED' } },
        },
      });
      return null;
    }
    await transition(pool, {
      pkg,
      to: 'INTEGRATING',
      workerId: cfg.workerId,
      reasonCode: 'TARGET_MOVED',
      summary: `${target} moved again, retrying in ${TARGET_MOVED_RETRY_SECONDS}s`,
      patch: { attempt_counters_json: c },
      deferSeconds: TARGET_MOVED_RETRY_SECONDS,
    });
    return null;
  }

  await transition(pool, {
    pkg,
    to: 'COMPLETED',
    workerId: cfg.workerId,
    reasonCode: 'MERGED',
    summary: `fast-forwarded ${target} to ${head?.slice(0, 12)} (${decision.reason})`,
    context: { commit: head, branch, merge_reason: decision.reason },
    patch: { completed_at: new Date() },
  });
  await withWorktreeLock(ctx, () => removeWorktree(bare, wt)).catch((err: unknown) =>
    ctx.log.warn({ err, pkg: pkg.id }, 'worktree cleanup'),
  );
  return null;
};
