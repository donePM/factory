/** One GitHub check run on a commit; job is the Actions job id whose log can be read, if any. */
export type CheckRun = {
  name: string;
  status: string;
  conclusion: string | null;
  title?: string | null | undefined;
  job?: number | undefined;
  /** GitHub cancelled the job because no hosted runner took it: the code never ran. */
  noRunner?: boolean | undefined;
};

export type CiState =
  | { state: 'none' | 'pending' | 'passed'; failed: [] }
  | { state: 'failed'; failed: CheckRun[] };

const OK = new Set(['success', 'neutral', 'skipped']);
// A job GitHub could not give a runner says nothing about the code, and the local checks passed: merge.
const ok = (r: CheckRun) => OK.has(r.conclusion ?? '') || r.noRunner === true;
// Any other cancelled job waits for a re-run.
const open = (r: CheckRun) => r.status !== 'completed' || (r.conclusion === 'cancelled' && !ok(r));

/** CI of a commit: a failed run decides at once, else any open or cancelled run keeps it pending. */
export function ciState(runs: readonly CheckRun[]): CiState {
  const failed = runs.filter((r) => !open(r) && !ok(r));
  if (failed.length > 0) return { state: 'failed', failed };
  if (runs.length === 0) return { state: 'none', failed: [] };
  return { state: runs.some(open) ? 'pending' : 'passed', failed: [] };
}
