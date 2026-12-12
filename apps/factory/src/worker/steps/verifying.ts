import { lastStep, listTransitions, type PackageRow, transition } from '../../db/packages.ts';
import { revParse } from '../../git/bare-repo.ts';
import { git } from '../../git/exec.ts';
import { runVerify } from '../commands.ts';
import type { StepContext } from '../context.ts';
import { checkAborted, type Step } from '../context.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace } from '../workspace.ts';

/**
 * After HUMAN_FIX the branch on origin is the truth: the worktree is reset to it. Repeating this after
 * a crash is harmless. Without a pushed branch the package goes back to ESCALATED.
 */
async function takeManualFix(ctx: StepContext, pkg: PackageRow): Promise<'ok' | 'missing'> {
  const { bare, wt, branch } = await openWorkspace(ctx, pkg, { fetch: true });
  if ((await revParse(bare, `refs/remotes/origin/${branch}`)) === null) return 'missing';
  await git(wt, ['reset', '--hard', `refs/remotes/origin/${branch}`], { signal: ctx.signal });
  return 'ok';
}

/** VERIFYING_LOCAL → SECURITY_REVIEW, or back to IMPLEMENTING with the failing log. */
export const verifying: Step = async (ctx, pkg) => {
  const history = await listTransitions(ctx.pool, pkg.id);
  if (lastStep(history)?.reason_code === 'HUMAN_FIX') {
    if ((await takeManualFix(ctx, pkg)) === 'missing') {
      const summary = `no pushed fix on origin/${pkg.branch_name}: push the branch, then resume again`;
      await transition(ctx.pool, {
        pkg,
        to: 'ESCALATED',
        workerId: ctx.cfg.workerId,
        reasonCode: 'FIX_NOT_FOUND',
        summary,
        patch: { escalation_context_json: { last: { reason_code: 'FIX_NOT_FOUND', summary } } },
      });
      return null;
    }
  }
  const { wt } = await openWorkspace(ctx, pkg);
  const res = await runVerify(ctx.project.commands, {
    cwd: wt,
    signal: ctx.signal,
    dataDir: ctx.cfg.dataDir,
    packageId: pkg.id,
    label: 'verify',
    sandbox: ctx.cfg.sandbox,
  });
  checkAborted(ctx.signal);
  if (!res.ok) {
    // Unchanged code failing the same step again is the environment, not the code: another round only burns budget.
    const before = history.findLast((t) => t.reason_code === 'VERIFY_FAILED');
    if (lastStep(history)?.reason_code === 'NO_CHANGES' && before?.summary === res.summary) {
      const summary = `${res.summary} again without any change: check the environment (sandbox, toolchain, network)`;
      const last = {
        reason_code: 'VERIFY_FAILED_UNCHANGED',
        summary,
        log_tail: res.logTail,
        log_path: res.logPath,
      };
      await transition(ctx.pool, {
        pkg,
        to: 'ESCALATED',
        workerId: ctx.cfg.workerId,
        reasonCode: 'VERIFY_FAILED_UNCHANGED',
        summary,
        context: last,
        patch: { escalation_context_json: { last } },
      });
      return null;
    }
    return enterImplementing(
      ctx,
      pkg,
      { reason_code: 'VERIFY_FAILED', summary: res.summary, log_tail: res.logTail, log_path: res.logPath },
      { failed: 'verify' },
    );
  }
  return transition(ctx.pool, {
    pkg,
    to: 'SECURITY_REVIEW',
    workerId: ctx.cfg.workerId,
    reasonCode: 'VERIFY_PASSED',
    summary: 'local checks passed',
  });
};
