import { acquireBranchLock } from '../../db/locks.ts';
import { defer, transition } from '../../db/packages.ts';
import type { Step } from '../context.ts';

/** AWAITING_INTEGRATION → INTEGRATING once the branch lock of the target is ours; else wait. */
export const awaitingIntegration: Step = async (ctx, pkg) => {
  const { cfg, pool, project } = ctx;
  if (!(await acquireBranchLock(pool, project.id, pkg.target_branch, pkg.id, cfg.leaseSeconds * 4))) {
    await defer(pool, pkg, cfg.workerId, cfg.waitSeconds);
    return null;
  }
  return transition(pool, {
    pkg,
    to: 'INTEGRATING',
    workerId: cfg.workerId,
    reasonCode: 'LOCK_ACQUIRED',
    summary: `branch lock on ${pkg.target_branch}`,
  });
};
