import { bump, type CiState, ciState, decideMerge, exhaustedBudget } from '@factory/core';
import { acquireBranchLock, releaseBranchLock } from '../../db/locks.ts';
import { enqueue, openFactoryPrs } from '../../db/outbox.ts';
import {
  counters,
  defer,
  getPackage,
  lastStep,
  listTransitions,
  type PackageRow,
  transition,
} from '../../db/packages.ts';
import { packageWorkItems } from '../../db/work-items.ts';
import { githubClient, HttpError, parseGithubRepo } from '../../egress/github.ts';
import { revParse } from '../../git/bare-repo.ts';
import { git } from '../../git/exec.ts';
import { ffPush, pushBranch, rebaseOnto } from '../../git/integrate.ts';
import { diffStat, removeWorktree } from '../../git/worktree.ts';
import { tail } from '../artifacts.ts';
import { runVerify } from '../commands.ts';
import { checkAborted, type Step, type StepContext } from '../context.ts';
import { enterImplementing } from '../reloop.ts';
import { trackDone } from '../tracker.ts';
import { openWorkspace, remoteGit, withWorktreeLock } from '../workspace.ts';
import { PR_LIMIT_WAIT_FACTOR } from './ready.ts';

const TARGET_MOVED_RETRY_SECONDS = 30;
/** A CI run longer than this counts as hung: the package escalates and frees the target. */
const CI_TIMEOUT_MINUTES = 60;
const CI_LOG_LINES = 80;
/** PR limit: wait a few poll intervals (60 s by default) before trying to open the PR again. */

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
      sandbox: cfg.sandbox,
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
  if (pkg.loop_type === 'PR_REMEDIATION') return remediate(ctx, pkg, { bare, wt, branch, before, head });
  await pushBranch(wt, branch, await remoteGit(ctx));

  const stat = await diffStat(wt, target);
  const decision = decideMerge({
    policy: project.policy,
    loopType: pkg.loop_type,
    changedFiles: stat.files.map((f) => f.path),
    linesChanged: stat.lines,
    approved: pkg.approved_at !== null,
  });
  // GitHub PRs only with a token and a github.com remote; otherwise the local flow stays as is.
  const repo = ctx.github ? (ctx.github.repoOf ?? parseGithubRepo)(project.repo_url) : null;
  if (!decision.merge) {
    if (repo && pkg.pr_number === null) {
      const limit = project.policy.pr_and_integration.max_open_factory_prs;
      if ((await openFactoryPrs(pool, project.id, pkg.id)) >= limit) {
        // Wait without the branch lock: other packages may still merge into the target meanwhile.
        await transition(pool, {
          pkg,
          to: 'INTEGRATING',
          workerId: cfg.workerId,
          reasonCode: 'PR_LIMIT_REACHED',
          summary: `${limit} factory PR(s) open, waiting before opening another`,
          deferSeconds: cfg.waitSeconds * PR_LIMIT_WAIT_FACTOR,
        });
        await releaseBranchLock(pool, pkg.id);
        return null;
      }
      await enqueue(pool, {
        projectId: project.id,
        packageId: pkg.id,
        target: 'github',
        action: 'OPEN_PR',
        key: `open_pr:${pkg.id}:${head}`,
        payload: {
          repo,
          head: branch,
          base: target,
          title: pkg.title,
          body: `Opened by the donePM factory for package ${pkg.id}: ${decision.reason}.`,
        },
      });
    }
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

  if (repo && head) {
    const ci = await awaitCi(ctx, pkg, repo, head);
    if (ci !== 'green') return ci;
  }
  const push = await ffPush(wt, target, await remoteGit(ctx));
  if (!push.ok) {
    // Someone pushed to the target since our fetch (decision 14): one free retry, then it counts as a rebase.
    const previous = lastStep(await listTransitions(pool, pkg.id));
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

  // Before COMPLETED, so a worker dying in between enqueues it again (same key) on the retry.
  const prNumber = repo ? (await getPackage(pool, pkg.id))?.pr_number : null;
  if (repo && prNumber && head) {
    await enqueue(pool, {
      projectId: project.id,
      packageId: pkg.id,
      target: 'github',
      action: 'MERGE_PR',
      key: `merge_pr:${pkg.id}:${head}`,
      payload: { repo, pr_number: prNumber, sha: head },
    });
  }
  if (repo && head && pkg.loop_type === 'DEPENDABOT_BATCH') {
    for (const item of await packageWorkItems(pool, pkg.id)) {
      if (item.item_kind !== 'dependabot_pr' || !item.external_id) continue;
      await enqueue(pool, {
        projectId: project.id,
        packageId: pkg.id,
        target: 'github',
        action: 'CLOSE_PR',
        key: `close_pr:${pkg.id}:${item.external_id}`,
        payload: {
          repo,
          pr_number: Number(item.external_id),
          comment: `Merged by the donePM factory in a batch as ${head.slice(0, 12)} on ${target}.`,
        },
      });
    }
  }
  // With a PR, MERGE_PR deletes the branch once GitHub marks it merged; deleting it now would close the PR.
  if (!prNumber) {
    await git(bare, ['push', '-q', 'origin', '--delete', branch], await remoteGit(ctx)).catch(
      (err: unknown) => ctx.log.warn({ err, pkg: pkg.id }, 'branch cleanup'),
    );
  }
  await trackDone(ctx, pkg);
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

/**
 * CI on the pushed head before the target moves: wait while it runs, back to IMPLEMENTING with the
 * failed jobs' log tails when it fails. No check run at all: wait once (GitHub may not have seen the
 * push yet), then merge as before.
 */
async function awaitCi(
  ctx: StepContext,
  pkg: PackageRow,
  repo: string,
  head: string,
): Promise<'green' | PackageRow | null> {
  const { cfg, pool } = ctx;
  if (!ctx.github) return 'green';
  const gh = githubClient(ctx.github);
  // GitHub briefly unreadable is no verdict: wait as for a running CI, CI_TIMEOUT bounds it.
  // A 401/403/404 stays wrong on every retry and goes to the step's error handling.
  const runs = await gh.checkRuns(repo, head).catch((err: unknown) => {
    if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err;
    ctx.log.warn({ err, pkg: pkg.id }, 'check runs unreadable');
    return null;
  });
  const ci: CiState = runs ? ciState(runs) : { state: 'pending', failed: [] };
  if (ci.state === 'passed') return 'green';
  if (ci.state === 'failed') {
    const logs = await Promise.all(
      ci.failed.map(async (r) => {
        const log = r.job ? await gh.jobLog(repo, r.job).catch(() => '') : '';
        // Actions prefixes every line with a timestamp; the coder needs only the text.
        const text = tail(log.replace(/^\S+Z /gm, '').trimEnd(), CI_LOG_LINES);
        return `## ${r.name}: ${r.title ?? r.conclusion}${text ? `\n\n${text}` : ''}`;
      }),
    );
    await releaseBranchLock(pool, pkg.id);
    return enterImplementing(
      ctx,
      pkg,
      {
        reason_code: 'CI_FAILED',
        summary: `CI failed on ${head.slice(0, 12)}: ${ci.failed.map((r) => r.name).join(', ')}`,
        log_tail: logs.join('\n\n'),
      },
      { failed: 'verify' },
    );
  }
  const last = lastStep(await listTransitions(pool, pkg.id));
  const waiting = last?.reason_code === 'CI_PENDING' && last.context_payload_json.commit === head;
  if (!waiting) {
    await transition(pool, {
      pkg,
      to: 'INTEGRATING',
      workerId: cfg.workerId,
      reasonCode: 'CI_PENDING',
      summary: `waiting for CI on ${head.slice(0, 12)}`,
      context: { commit: head },
      deferSeconds: cfg.waitSeconds,
    });
    return null;
  }
  // shortcut: a repo without any check run merges after one wait, a CI that registers later than that is missed.
  if (ci.state === 'none') return 'green';
  if (Date.now() - last.created_at.getTime() > CI_TIMEOUT_MINUTES * 60_000) {
    await releaseBranchLock(pool, pkg.id);
    await transition(pool, {
      pkg,
      to: 'ESCALATED',
      workerId: cfg.workerId,
      reasonCode: 'CI_TIMEOUT',
      summary: `CI on ${head.slice(0, 12)} still running after ${CI_TIMEOUT_MINUTES} minutes`,
      context: { commit: head },
    });
    return null;
  }
  // Repeated waits only move available_at: one CI_PENDING row in the history, not one per poll.
  await defer(pool, pkg, cfg.workerId, cfg.waitSeconds);
  return null;
}

/**
 * PR_REMEDIATION: push the fix onto the author's branch, never merge. The fetch above refreshed
 * origin/<branch>; if it is no longer below our start, the author pushed meanwhile and we stop
 * rather than rewrite their commits. The lease then guards the rest of the window.
 */
async function remediate(
  ctx: Parameters<Step>[0],
  pkg: Parameters<Step>[1],
  w: { bare: string; wt: string; branch: string; before: string | null; head: string | null },
): Promise<null> {
  const { cfg, pool, project } = ctx;
  const remote = `refs/remotes/origin/${w.branch}`;
  const below = w.before
    ? (await git(w.wt, ['merge-base', '--is-ancestor', remote, w.before], { allowFail: true })).exitCode === 0
    : false;
  if (!below) {
    await transition(pool, {
      pkg,
      to: 'ESCALATED',
      workerId: cfg.workerId,
      reasonCode: 'PR_HEAD_MOVED',
      summary: `${w.branch} got new commits while the factory worked on it`,
      patch: {
        escalation_context_json: { branch: w.branch, remote: await revParse(w.wt, remote), ours: w.head },
      },
    });
    return null;
  }
  await pushBranch(w.wt, w.branch, await remoteGit(ctx));
  const repo = ctx.github ? (ctx.github.repoOf ?? parseGithubRepo)(project.repo_url) : null;
  if (repo && pkg.pr_number && w.head) {
    await enqueue(pool, {
      projectId: project.id,
      packageId: pkg.id,
      target: 'github',
      action: 'UPDATE_PR',
      key: `update_pr:${pkg.id}:${w.head}`,
      payload: {
        repo,
        pr_number: pkg.pr_number,
        comment: `Fixed by the donePM factory as ${w.head.slice(0, 12)}.`,
      },
    });
  }
  await trackDone(ctx, pkg);
  await transition(pool, {
    pkg,
    to: 'COMPLETED',
    workerId: cfg.workerId,
    reasonCode: 'PR_UPDATED',
    summary: `pushed ${w.head?.slice(0, 12)} to ${w.branch}`,
    context: { commit: w.head, branch: w.branch },
    patch: { completed_at: new Date() },
  });
  await withWorktreeLock(ctx, () => removeWorktree(w.bare, w.wt)).catch((err: unknown) =>
    ctx.log.warn({ err, pkg: pkg.id }, 'worktree cleanup'),
  );
  return null;
}
