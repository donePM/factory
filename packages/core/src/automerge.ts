import picomatch from 'picomatch';
import type { Policy } from './policy.ts';
import type { LoopType } from './states.ts';

export type MergeDecision =
  | { merge: true; reason: 'auto_merge' | 'human_approved' }
  | {
      merge: false;
      reason: 'auto_merge_disabled' | 'loop_type_not_allowed' | 'protected_paths';
      paths: string[];
    };

/**
 * Decides whether INTEGRATING may fast-forward the target branch (decision 12):
 * auto_merge.enabled AND loop_type allowed AND no changed file under a protected path –
 * unless a human already approved the package.
 */
export function decideMerge(input: {
  policy: Policy;
  loopType: LoopType;
  changedFiles: readonly string[];
  approved: boolean;
}): MergeDecision {
  if (input.approved) return { merge: true, reason: 'human_approved' };
  const auto = input.policy.pr_and_integration.auto_merge;
  if (!auto.enabled) return { merge: false, reason: 'auto_merge_disabled', paths: [] };
  if (!auto.allowed_loop_types.includes(input.loopType)) {
    return { merge: false, reason: 'loop_type_not_allowed', paths: [] };
  }
  const protectedMatch = picomatch(auto.require_human_approval_on_paths, { dot: true });
  const hits = input.changedFiles.filter((f) => protectedMatch(f));
  if (hits.length > 0) return { merge: false, reason: 'protected_paths', paths: hits };
  return { merge: true, reason: 'auto_merge' };
}
