import { transition } from '../../db/packages.ts';
import { runVerify } from '../commands.ts';
import { checkAborted, type Step } from '../context.ts';
import { enterImplementing } from '../reloop.ts';
import { openWorkspace } from '../workspace.ts';

/** VERIFYING_LOCAL → AWAITING_INTEGRATION, or back to IMPLEMENTING with the failing log. */
export const verifying: Step = async (ctx, pkg) => {
  const { wt } = await openWorkspace(ctx, pkg);
  const res = await runVerify(ctx.project.commands, {
    cwd: wt,
    signal: ctx.signal,
    dataDir: ctx.cfg.dataDir,
    packageId: pkg.id,
    label: 'verify',
  });
  checkAborted(ctx.signal);
  if (!res.ok) {
    return enterImplementing(
      ctx,
      pkg,
      { reason_code: 'VERIFY_FAILED', summary: res.summary, log_tail: res.logTail, log_path: res.logPath },
      { failed: 'verify' },
    );
  }
  return transition(ctx.pool, {
    pkg,
    to: 'AWAITING_INTEGRATION',
    workerId: ctx.cfg.workerId,
    reasonCode: 'VERIFY_PASSED',
    summary: 'local checks passed',
  });
};
