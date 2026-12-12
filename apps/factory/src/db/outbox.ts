import type { Db } from './pool.ts';

export type OutboxStatus = 'PENDING' | 'PROCESSING' | 'SENT' | 'FAILED';

export type OutboxRow = {
  id: string;
  project_id: string;
  package_id: string | null;
  work_item_id: string | null;
  target_system: 'github' | 'jira' | 'local_notify';
  action_type: string;
  idempotency_key: string;
  payload_json: unknown;
  status: OutboxStatus;
  attempts: number;
  next_retry_at: Date;
  last_error: string | null;
  created_at: Date;
};

/** After this many attempts an event stays FAILED for a human to look at. */
export const MAX_OUTBOX_ATTEMPTS = 8;
/** A claimed row that is not finished within this time (crashed dispatcher) is claimed again. */
const PROCESSING_LEASE_SECONDS = 300;

/** Queues an event once per idempotency key, so a repeated step does not send twice. */
export async function enqueue(
  db: Db,
  e: {
    projectId: string;
    packageId?: string;
    workItemId?: string;
    target: OutboxRow['target_system'];
    action: string;
    key: string;
    payload: unknown;
  },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO egress_outbox (project_id, package_id, work_item_id, target_system, action_type, idempotency_key, payload_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (idempotency_key) DO NOTHING`,
    [e.projectId, e.packageId ?? null, e.workItemId ?? null, e.target, e.action, e.key, e.payload],
  );
  return rowCount === 1;
}

/** Claims due events (and stale PROCESSING ones) and counts the attempt. */
export async function claimDue(db: Db, limit: number): Promise<OutboxRow[]> {
  const { rows } = await db.query<OutboxRow>(
    // RETURNING has no order: events of one issue (start before done) must go out in id order.
    `WITH claimed AS (
       UPDATE egress_outbox
          SET status = 'PROCESSING', attempts = attempts + 1,
              next_retry_at = now() + make_interval(secs => $2)
        WHERE id IN (SELECT id FROM egress_outbox e
                      WHERE status IN ('PENDING', 'PROCESSING') AND next_retry_at <= now()
                        -- An earlier event of the same package or item still waits: this one waits too.
                        AND NOT EXISTS (SELECT 1 FROM egress_outbox o
                              WHERE o.id < e.id AND o.status IN ('PENDING', 'PROCESSING')
                                AND o.next_retry_at > now()
                                AND (o.package_id = e.package_id OR o.work_item_id = e.work_item_id))
                      ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING *)
     SELECT * FROM claimed ORDER BY id`,
    [limit, PROCESSING_LEASE_SECONDS],
  );
  return rows;
}

/** Unclaims an event without counting the attempt: an earlier one of its package or item just failed. */
/** Hands a held row back unsent, due with the event it waits for. */
export async function release(db: Db, id: string, delaySeconds: number): Promise<void> {
  await db.query(
    `UPDATE egress_outbox SET status = 'PENDING', attempts = attempts - 1,
            next_retry_at = now() + make_interval(secs => $2) WHERE id = $1`,
    [id, delaySeconds],
  );
}

export async function markSent(db: Db, id: string): Promise<void> {
  await db.query(`UPDATE egress_outbox SET status = 'SENT', last_error = NULL WHERE id = $1`, [id]);
}

/** Back to PENDING after delaySeconds, or FAILED once the attempts are used up. */
export async function markRetry(db: Db, row: OutboxRow, error: string, delaySeconds: number): Promise<void> {
  await db.query(
    `UPDATE egress_outbox
        SET status = CASE WHEN attempts >= $4 THEN 'FAILED' ELSE 'PENDING' END,
            last_error = $2, next_retry_at = now() + make_interval(secs => $3)
      WHERE id = $1`,
    [row.id, error.slice(0, 2000), delaySeconds, MAX_OUTBOX_ATTEMPTS],
  );
}

export async function listOutbox(db: Db, status?: OutboxStatus): Promise<OutboxRow[]> {
  const { rows } = await db.query<OutboxRow>(
    `SELECT * FROM egress_outbox WHERE $1::text IS NULL OR status = $1 ORDER BY id DESC LIMIT 200`,
    [status ?? null],
  );
  return rows;
}

/**
 * Unfinished packages of the project, except `exceptPackageId`, that wait for approval or hold a
 * factory PR (opened or queued): the base for pr_and_integration.max_open_factory_prs.
 */
export async function openFactoryPrs(db: Db, projectId: string, exceptPackageId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM execution_packages p
      WHERE p.project_id = $1 AND p.id <> $2 AND p.state NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')
        AND (p.state = 'AWAITING_HUMAN_APPROVAL' OR EXISTS (
          SELECT 1 FROM egress_outbox o
           WHERE o.package_id = p.id AND o.action_type = 'OPEN_PR' AND o.status <> 'FAILED'))`,
    [projectId, exceptPackageId],
  );
  return rows[0]?.n ?? 0;
}

/** Field update without a state change: the dispatcher records the PR the package got. */
export async function setPackagePr(db: Db, packageId: string, number: number, url: string): Promise<void> {
  await db.query('UPDATE execution_packages SET pr_number = $2, pr_url = $3 WHERE id = $1', [
    packageId,
    number,
    url,
  ]);
}
