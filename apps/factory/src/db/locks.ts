import type { Db } from './pool.ts';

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
