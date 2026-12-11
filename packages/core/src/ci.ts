/** One GitHub check run on a commit; job is the Actions job id whose log can be read, if any. */
export type CheckRun = {
  name: string;
  status: string;
  conclusion: string | null;
  title?: string | null | undefined;
  job?: number | undefined;
};

export type CiState =
  | { state: 'none' | 'pending' | 'passed'; failed: [] }
  | { state: 'failed'; failed: CheckRun[] };

const OK = new Set(['success', 'neutral', 'skipped']);

/** CI of a commit: a failed run decides at once, else any open run keeps it pending. */
export function ciState(runs: readonly CheckRun[]): CiState {
  const failed = runs.filter((r) => r.status === 'completed' && !OK.has(r.conclusion ?? ''));
  if (failed.length > 0) return { state: 'failed', failed };
  if (runs.length === 0) return { state: 'none', failed: [] };
  return { state: runs.some((r) => r.status !== 'completed') ? 'pending' : 'passed', failed: [] };
}
