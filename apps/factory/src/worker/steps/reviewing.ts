import { type ReviewerKind, ReviewerOutputSchema, reviewVerdict, uxReviewRequired } from '@factory/core';
import { counters, earlierFindings, recordUsage, transition } from '../../db/packages.ts';
import { finishReview, startReview } from '../../db/reviews.ts';
import { packageWorkItems } from '../../db/work-items.ts';
import { git } from '../../git/exec.ts';
import { branchDiff, changedFiles } from '../../git/worktree.ts';
import { runGroup } from '../../proc.ts';
import { sandboxEnv } from '../../runner/env.ts';
import type { ReviewerInput } from '../../runner/types.ts';
import { writeArtifact } from '../artifacts.ts';
import { checkAborted, type Step, type StepContext } from '../context.ts';
import { liveLog } from '../paths.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace } from '../workspace.ts';

/**
 * REVIEWING (doc 03 §3, phase 2): CODE_ARCH always, UX_A11Y in parallel when the change touches UI.
 * All passed → AWAITING_INTEGRATION; otherwise back to IMPLEMENTING with the findings of every
 * reviewer. A failed agent run throws: the worker's infra retry handles it, open reviews are cancelled.
 */
export const reviewing: Step = async (ctx, pkg) => {
  const { cfg, pool, project, signal } = ctx;
  const { wt } = await openWorkspace(ctx, pkg);
  const files = await changedFiles(wt, pkg.target_branch);
  // The planner's ux_relevant counts like a ux label on the ticket.
  const labels = [
    ...(await packageWorkItems(pool, pkg.id)).flatMap((w) => w.labels_json),
    ...(pkg.ux_relevant ? ['ux'] : []),
  ];
  const ux = uxReviewRequired(project.policy.gates, labels, files);
  const kinds: ReviewerKind[] = ux ? ['CODE_ARCH', 'UX_A11Y'] : ['CODE_ARCH'];
  const input: ReviewerInput = {
    packageId: pkg.id,
    title: pkg.title,
    diff: await branchDiff(wt, pkg.target_branch),
    earlier: await earlierFindings(pool, pkg.id, 'REVIEWING'),
  };
  const a11y = ux ? await a11yRuntime(ctx, wt, pkg.id) : undefined;

  const round = counters(pkg).review + 1;
  const reviews = await Promise.all(
    kinds.map((type) => startReview(pool, pkg.id, { round, phase: 2, type })),
  );
  try {
    const settled = await Promise.allSettled(
      kinds.map(async (kind) => {
        const res = await ctx.runner.runReviewer(
          kind,
          kind === 'UX_A11Y' && a11y ? { ...input, a11yReport: a11y.report } : input,
          {
            cwd: wt,
            signal,
            timeoutMs: cfg.agentTimeoutSeconds * 1000,
            liveLog: liveLog(cfg.dataDir, pkg.id, `review-${kind}`),
          },
        );
        await recordUsage(pool, pkg.id, res.usage);
        return res;
      }),
    );
    checkAborted(signal);
    const results = [];
    for (const [i, kind] of kinds.entries()) {
      const s = settled[i];
      if (!s || s.status === 'rejected') throw s?.reason ?? new Error(`${kind} review missing`);
      const art = await writeArtifact(cfg.dataDir, pkg.id, `review-${kind.toLowerCase()}`, s.value.log);
      if (!s.value.ok) throw new Error(`${kind} review failed: ${s.value.error}`);
      results.push({ kind, output: ReviewerOutputSchema.parse(s.value.output), logPath: art.path });
    }
    // Reviewers run read-only; a changed worktree means the sandbox did not hold.
    if ((await git(wt, ['status', '--porcelain'])).stdout !== '') {
      throw new Error('domain review changed the worktree');
    }
    for (const [i, r] of results.entries()) {
      const artifacts = {
        log_path: r.logPath,
        ...(r.kind === 'UX_A11Y' && a11y ? { a11y_path: a11y.path } : {}),
      };
      await finishReview(pool, reviews[i]?.id as string, r.output.decision, r.output.findings, artifacts);
    }
    const verdict = reviewVerdict(results);
    const logs = results.map((r) => r.logPath);
    if (verdict.passed) {
      return transition(pool, {
        pkg,
        to: 'AWAITING_INTEGRATION',
        workerId: cfg.workerId,
        reasonCode: 'REVIEW_PASSED',
        summary: `review passed (${kinds.join(', ')})`,
        context: { findings: verdict.findings, log_paths: logs },
        patch: { ux_review_required: ux },
      });
    }
    const rejecting = results.filter((r) => r.output.decision !== 'PASSED').map((r) => r.kind);
    return enterImplementing(
      ctx,
      pkg,
      {
        reason_code: 'REVIEW_CHANGES_REQUESTED',
        summary: `${rejecting.join(', ')} requested changes (${verdict.findings.length} finding(s))`,
        findings: verdict.findings,
        log_path: results.find((r) => r.kind === rejecting[0])?.logPath,
      },
      { failed: 'review', patch: { ux_review_required: ux } },
    );
  } catch (err) {
    for (const r of reviews) await finishReview(pool, r.id, 'CANCELLED');
    throw err;
  }
};

/**
 * commands_json.a11y_runtime (e.g. axe or pa11y against a preview): its output goes to the UX reviewer.
 * A non-zero exit is a finding source, not an infra error.
 */
async function a11yRuntime(
  ctx: StepContext,
  wt: string,
  packageId: string,
): Promise<{ report: string; path: string } | undefined> {
  const { commands } = ctx.project;
  const cmd = commands.a11y_runtime;
  if (!cmd) return undefined;
  const res = await runGroup(cmd, [], {
    cwd: wt,
    env: sandboxEnv({ agentAuth: false }),
    timeoutMs: commands.step_timeout_seconds * 1000,
    signal: ctx.signal,
    shell: true,
  });
  checkAborted(ctx.signal);
  const why = res.timedOut ? `timed out after ${commands.step_timeout_seconds}s` : `exit ${res.exitCode}`;
  const report = `$ ${cmd}\n${res.stdout}\n${res.stderr}\n[${why}]\n`;
  const art = await writeArtifact(ctx.cfg.dataDir, packageId, 'a11y', report);
  return { report, path: art.path };
}
