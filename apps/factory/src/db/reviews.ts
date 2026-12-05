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

/** Starts a security review round; a RUNNING row left by a crashed run is cancelled first. */
export async function startReview(db: Db, packageId: string, round: number): Promise<ReviewRow> {
  await db.query(
    `UPDATE package_reviews SET status = 'CANCELLED', completed_at = now()
      WHERE package_id = $1 AND status = 'RUNNING'`,
    [packageId],
  );
  const { rows } = await db.query<ReviewRow>(
    `INSERT INTO package_reviews (package_id, review_round, gate_phase, reviewer_type, status)
     VALUES ($1, $2, 1, 'SECURITY', 'RUNNING') RETURNING *`,
    [packageId, round],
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
