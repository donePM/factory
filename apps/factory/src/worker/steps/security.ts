import { SecurityOutputSchema, securityVerdict } from '@factory/core';
import { counters, earlierFindings, recordUsage, transition } from '../../db/packages.ts';
import { finishReview, startReview } from '../../db/reviews.ts';
import { git } from '../../git/exec.ts';
import { branchDiff, changedFiles } from '../../git/worktree.ts';
import { writeArtifact } from '../artifacts.ts';
import { checkAborted, type Step } from '../context.ts';
import { liveLog } from '../paths.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace } from '../workspace.ts';

const DEPENDENCY_FILE =
  /(^|\/)(composer\.(json|lock)|package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|[^/]+\.lock)$/;

/**
 * SECURITY_REVIEW → REVIEWING, or back to IMPLEMENTING with the blocking findings.
 * A failed agent run throws: the worker's infra retry handles it, the review row is cancelled.
 */
export const security: Step = async (ctx, pkg) => {
  const { cfg, pool, project, signal } = ctx;
  const { wt } = await openWorkspace(ctx, pkg);
  const review = await startReview(pool, pkg.id, {
    round: counters(pkg).security + 1,
    phase: 1,
    type: 'SECURITY',
  });
  try {
    const files = await changedFiles(wt, pkg.target_branch);
    const res = await ctx.runner.runSecurity(
      {
        packageId: pkg.id,
        title: pkg.title,
        diff: await branchDiff(wt, pkg.target_branch),
        dependencyFiles: files.filter((f) => DEPENDENCY_FILE.test(f)),
        earlier: await earlierFindings(pool, pkg.id, 'SECURITY_REVIEW'),
      },
      {
        cwd: wt,
        signal,
        timeoutMs: cfg.agentTimeoutSeconds * 1000,
        liveLog: liveLog(cfg.dataDir, pkg.id, 'security'),
      },
    );
    await recordUsage(pool, pkg.id, res.usage);
    checkAborted(signal);
    const art = await writeArtifact(cfg.dataDir, pkg.id, 'security', res.log);
    if (!res.ok) throw new Error(`security review failed: ${res.error}`);
    // The reviewer runs read-only; a changed worktree means the sandbox did not hold.
    if ((await git(wt, ['status', '--porcelain'])).stdout !== '') {
      throw new Error('security review changed the worktree');
    }
    const output = SecurityOutputSchema.parse(res.output);
    const verdict = securityVerdict(output, project.policy.gates.security_strictness);
    const artifacts = { log_path: art.path };
    if (!verdict.fail) {
      await finishReview(pool, review.id, 'PASSED', output.findings, artifacts);
      return transition(pool, {
        pkg,
        to: 'REVIEWING',
        workerId: cfg.workerId,
        reasonCode: 'SECURITY_PASSED',
        summary: output.findings.length
          ? `security review passed with ${output.findings.length} non-blocking finding(s)`
          : 'security review passed',
        context: { findings: output.findings, log_path: art.path },
      });
    }
    await finishReview(pool, review.id, 'CHANGES_REQUESTED', output.findings, artifacts);
    return enterImplementing(
      ctx,
      pkg,
      {
        reason_code: 'SECURITY_FAILED',
        summary: `security review failed with ${verdict.blocking.length} blocking finding(s)`,
        findings: verdict.blocking,
        log_path: art.path,
      },
      { failed: 'security' },
    );
  } catch (err) {
    await finishReview(pool, review.id, 'CANCELLED');
    throw err;
  }
};
