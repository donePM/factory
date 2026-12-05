import type { Db } from './pool.ts';

export type ReviewStatus = 'PENDING' | 'RUNNING' | 'PASSED' | 'CHANGES_REQUESTED' | 'CANCELLED';

export type ReviewRow = {
  id: string;
  package_id: string;
  review_round: number;
  gate_phase: number;
  reviewer_type: 'SECURITY' | 'CODE_ARCH' | 'UX_A11Y';
  status: ReviewStatus;
  findings_json: unknown[];
  artifacts_json: Record<string, unknown>;
  created_at: Date;
  completed_at: Date | null;
};

/**
 * Starts one reviewer's round; a RUNNING row of the same phase and type left by a crashed run is
 * cancelled first. Reviewers of one phase run in parallel, so other types stay untouched.
 */
export async function startReview(
  db: Db,
  packageId: string,
  r: { round: number; phase: 1 | 2; type: ReviewRow['reviewer_type'] },
): Promise<ReviewRow> {
  await db.query(
    `UPDATE package_reviews SET status = 'CANCELLED', completed_at = now()
      WHERE package_id = $1 AND status = 'RUNNING' AND gate_phase = $2 AND reviewer_type = $3`,
    [packageId, r.phase, r.type],
  );
  const { rows } = await db.query<ReviewRow>(
    `INSERT INTO package_reviews (package_id, review_round, gate_phase, reviewer_type, status)
     VALUES ($1, $2, $3, $4, 'RUNNING') RETURNING *`,
    [packageId, r.round, r.phase, r.type],
  );
  return rows[0] as ReviewRow;
}

export async function finishReview(
  db: Db,
  id: string,
  status: Exclude<ReviewStatus, 'PENDING' | 'RUNNING'>,
  findings: unknown[] = [],
  artifacts: Record<string, unknown> = {},
): Promise<void> {
  await db.query(
    `UPDATE package_reviews SET status = $2, findings_json = $3, artifacts_json = $4, completed_at = now()
      WHERE id = $1`,
    [id, status, JSON.stringify(findings), artifacts],
  );
}

export async function listReviews(db: Db, packageId: string): Promise<ReviewRow[]> {
  const { rows } = await db.query<ReviewRow>(
    'SELECT * FROM package_reviews WHERE package_id = $1 ORDER BY created_at',
    [packageId],
  );
  return rows;
}
