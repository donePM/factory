/** A step ended badly when its reason code names a failure; everything else counts as passed. */
export const isFailure = (code: string) =>
  /FAIL|CHANGES|EXHAUSTED|TIMEOUT|CONFLICT|NOT_FOUND|INVALID|ESCALAT/.test(code);

export type RoundStep = { to_state: string; reason_code: string; summary: string | null };
/** Rounds `from`–`to` (0 = before the first implementation), their steps oldest first, and the failure they share. */
export type RoundGroup<T> = { from: number; to: number; steps: T[]; failure: T | null };

/**
 * Groups transitions (oldest first) by round, newest group first. A transition belongs to the round
 * that was running when its step ended; a start of IMPLEMENTING opens the next round. Consecutive
 * rounds whose first failure has the same code and summary merge into one group.
 */
export function roundGroups<T extends RoundStep>(transitions: T[]): RoundGroup<T>[] {
  const rounds: T[][] = [[]];
  for (const t of transitions) {
    rounds.at(-1)?.push(t);
    if (t.to_state === 'IMPLEMENTING') rounds.push([]);
  }
  if (!rounds.at(-1)?.length) rounds.pop();
  const key = (f: T | null) => (f ? `${f.reason_code}|${f.summary ?? ''}` : null);
  const groups: RoundGroup<T>[] = [];
  rounds.forEach((steps, n) => {
    const failure = steps.find((s) => isFailure(s.reason_code)) ?? null;
    const prev = groups.at(-1);
    // An escalation ends a group: what a human did in between must stay visible.
    const escalated = prev?.steps.some((s) => s.to_state === 'ESCALATED');
    if (prev && n > 1 && failure && !escalated && key(prev.failure) === key(failure)) {
      prev.to = n;
      prev.steps.push(...steps);
    } else groups.push({ from: n, to: n, steps, failure });
  });
  return groups.reverse();
}

/** The line of a log tail that most likely names the cause: the last error line, else the last line. */
export const causeLine = (tail: string) => {
  const lines = tail.split('\n').filter((l) => l.trim() && !/^\[exit \d+\]$/.test(l.trim()));
  // `make: *** Error 1` only repeats that something failed; the tool's own error line says what.
  const own = lines.findLast((l) => /(^|\s)(error|fatal):/i.test(l) && !/^make(\[\d+\])?:/.test(l));
  return (own ?? lines.findLast((l) => /error|failed/i.test(l)) ?? lines.at(-1) ?? '').trim();
};
