import type { Db, Pool } from './pool.ts';

/** Runs fn under a Postgres advisory lock, so workers in other processes or containers wait for it. */
export async function withAdvisoryLock<T>(pool: Pool, key: string, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [key]);
    return await fn();
  } finally {
    // A failed unlock leaves the lock on the session: drop the connection instead of pooling it.
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => {
      broken = true;
    });
    client.release(broken);
  }
}

/**
 * Serialises integration per (project, target branch). Succeeds when the lock is free, expired,
 * or already held by this package (re-entry after a crash).
 */
export async function acquireBranchLock(
  db: Db,
  projectId: string,
  targetBranch: string,
  packageId: string,
  ttlSeconds: number,
): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO branch_locks (project_id, target_branch, owner_package_id, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4))
     ON CONFLICT (project_id, target_branch) DO UPDATE
        SET owner_package_id = EXCLUDED.owner_package_id,
            acquired_at = CASE WHEN branch_locks.owner_package_id = EXCLUDED.owner_package_id
                               THEN branch_locks.acquired_at ELSE now() END,
            expires_at = EXCLUDED.expires_at
      WHERE branch_locks.expires_at < now() OR branch_locks.owner_package_id = EXCLUDED.owner_package_id
     RETURNING owner_package_id`,
    [projectId, targetBranch, packageId, ttlSeconds],
  );
  return rows.length === 1;
}

export async function holdsBranchLock(db: Db, projectId: string, targetBranch: string, packageId: string) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM branch_locks
      WHERE project_id = $1 AND target_branch = $2 AND owner_package_id = $3 AND expires_at > now()`,
    [projectId, targetBranch, packageId],
  );
  return rowCount === 1;
}

/** Runs fn only when no other process holds the lock; returns undefined when it was taken. */
export async function tryAdvisoryLock<T>(
  pool: Pool,
  key: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  const client = await pool.connect();
  let broken = false;
  try {
    const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [
      key,
    ]);
    if (!rows[0]?.ok) return undefined;
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => {
        broken = true;
      });
    }
  } finally {
    client.release(broken);
  }
}

/** Gives the target branch free while the package waits outside integration (e.g. the PR limit). */
export async function releaseBranchLock(db: Db, packageId: string): Promise<void> {
  await db.query('DELETE FROM branch_locks WHERE owner_package_id = $1', [packageId]);
}
