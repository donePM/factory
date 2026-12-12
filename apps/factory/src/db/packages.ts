import {
  type AttemptCounters,
  AttemptCountersSchema,
  assertTransition,
  IllegalTransitionError,
  isWorkerState,
  type PackageState,
  type ReasonCode,
  WORKER_STATES,
} from '@factory/core';
import type pg from 'pg';
import { type Db, withTx } from './pool.ts';

export type PackageRow = {
  id: string;
  project_id: string;
  depends_on_package_ids: string[];
  parent_package_id: string | null;
  loop_type: 'SMALL_TASK' | 'PRD_FEATURE' | 'DEPENDABOT_BATCH' | 'PR_REMEDIATION';
  title: string;
  state: PackageState;
  target_branch: string;
  branch_name: string | null;
  worktree_path: string | null;
  pr_number: number | null;
  pr_url: string | null;
  ux_review_required: boolean;
  scope_hints_json: string[];
  /** PLANNING output (PRD_FEATURE); a sub-slice gets its slice plan at creation. */
  execution_plan_markdown: string | null;
  /** A sub-slice sent back to PLANNING: the part of the PRD it covers. */
  slice_brief_markdown: string | null;
  estimated_files_json: string[] | null;
  ux_relevant: boolean;
  attempt_counters_json: unknown;
  escalation_context_json: unknown;
  /** Agent tokens (without cache reads) and cost of all runs, never reset (doc 10 §2). */
  tokens_used: number;
  cost_usd: number;
  lease_owner: string | null;
  lease_expires_at: Date | null;
  approved_at: Date | null;
  approved_by: string | null;
  available_at: Date;
  started_at: Date | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
};

export function counters(pkg: PackageRow): AttemptCounters {
  return AttemptCountersSchema.parse(pkg.attempt_counters_json ?? {});
}

/** Thrown when a fenced write finds the package no longer leased by us or no longer in the expected state. */
export class LeaseLostError extends Error {
  constructor(packageId: string) {
    super(`lease lost for package ${packageId}`);
    this.name = 'LeaseLostError';
  }
}

/** Columns a transition may change besides state and lease. */
export type PackagePatch = Partial<{
  attempt_counters_json: AttemptCounters;
  branch_name: string;
  worktree_path: string;
  escalation_context_json: unknown;
  started_at: Date;
  completed_at: Date;
  approved_at: Date | null;
  approved_by: string | null;
  ux_review_required: boolean;
  execution_plan_markdown: string;
  estimated_files_json: string[];
  ux_relevant: boolean;
}>;

const PATCH_COLUMNS = new Set<string>([
  'attempt_counters_json',
  'branch_name',
  'worktree_path',
  'escalation_context_json',
  'started_at',
  'completed_at',
  'approved_at',
  'approved_by',
  'ux_review_required',
  'execution_plan_markdown',
  'estimated_files_json',
  'ux_relevant',
]);

function patchSql(patch: PackagePatch, firstParam: number): { sql: string; values: unknown[] } {
  const parts: string[] = [];
  const values: unknown[] = [];
  for (const [col, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (!PATCH_COLUMNS.has(col)) throw new Error(`column ${col} is not patchable`);
    // pg sends JS arrays as Postgres arrays; JSONB columns need them as JSON text.
    values.push(Array.isArray(value) ? JSON.stringify(value) : value);
    parts.push(`${col} = $${firstParam + values.length - 1}`);
  }
  return { sql: parts.map((p) => `, ${p}`).join(''), values };
}

/**
 * Leases the next schedulable package (worker state, available, lease free or expired, dependency done,
 * project in one of the worker's execution targets).
 * SKIP LOCKED makes concurrent claims pick different rows.
 */
export async function claimNext(
  pool: pg.Pool,
  workerId: string,
  leaseSeconds: number,
  targets: readonly string[] = ['local', 'hybrid'],
): Promise<PackageRow | null> {
  const { rows } = await pool.query<PackageRow>(
    `WITH candidate AS (
       SELECT p.id FROM execution_packages p
       JOIN projects pr ON pr.id = p.project_id AND pr.is_active AND pr.execution_target = ANY($4::text[])
       WHERE p.state = ANY($3::text[])
         AND p.available_at <= now()
         AND (p.lease_expires_at IS NULL OR p.lease_expires_at < now())
         AND NOT EXISTS (SELECT 1 FROM execution_packages d
                          WHERE d.id = ANY (p.depends_on_package_ids) AND d.state <> 'COMPLETED')
       ORDER BY p.available_at, p.created_at
       LIMIT 1
       FOR UPDATE OF p SKIP LOCKED
     )
     UPDATE execution_packages p
        SET lease_owner = $1, lease_expires_at = now() + make_interval(secs => $2)
       FROM candidate WHERE p.id = candidate.id
     RETURNING p.*`,
    [workerId, leaseSeconds, WORKER_STATES, targets],
  );
  return rows[0] ?? null;
}

/** Extends the lease; false means another worker owns the package now (or it left our hands). */
export async function heartbeat(
  db: Db,
  packageId: string,
  workerId: string,
  leaseSeconds: number,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE execution_packages SET lease_expires_at = now() + make_interval(secs => $3)
      WHERE id = $1 AND lease_owner = $2`,
    [packageId, workerId, leaseSeconds],
  );
  if (rowCount === 1) {
    await db.query(
      `UPDATE branch_locks SET expires_at = greatest(expires_at, now() + make_interval(secs => $2))
        WHERE owner_package_id = $1`,
      [packageId, leaseSeconds * 4],
    );
  }
  return rowCount === 1;
}

export type TransitionInput = {
  pkg: PackageRow;
  to: PackageState;
  /** Must hold the lease; recorded as the transition actor. */
  workerId: string;
  reasonCode: ReasonCode;
  summary: string;
  context?: unknown;
  patch?: PackagePatch;
  /** Delay before the package is schedulable again; implies releasing the lease. */
  deferSeconds?: number;
  /** More writes in the same transaction, after the fenced update (e.g. the sub-slices of a split). */
  also?: (client: pg.PoolClient, updated: PackageRow) => Promise<void>;
};

/**
 * Fenced state change: state + audit row in one transaction, only while we hold the lease and
 * the package is still in pkg.state. Keeps the lease while the package stays in worker hands.
 * Leaving INTEGRATING releases the branch lock in the same transaction.
 */
export async function transition(pool: pg.Pool, input: TransitionInput): Promise<PackageRow> {
  const { pkg, to } = input;
  if (pkg.state !== to) assertTransition(pkg.state, to);
  const release = !isWorkerState(to) || input.deferSeconds !== undefined;
  const patch = patchSql(input.patch ?? {}, 7);
  return withTx(pool, async (client) => {
    const { rows } = await client.query<PackageRow>(
      `UPDATE execution_packages
          SET state = $3,
              lease_owner = CASE WHEN $4 THEN NULL ELSE lease_owner END,
              lease_expires_at = CASE WHEN $4 THEN NULL ELSE lease_expires_at END,
              available_at = now() + make_interval(secs => $5)${patch.sql}
        WHERE id = $1 AND lease_owner = $2 AND state = $6
        RETURNING *`,
      [pkg.id, input.workerId, to, release, input.deferSeconds ?? 0, pkg.state, ...patch.values],
    );
    const updated = rows[0];
    if (!updated) throw new LeaseLostError(pkg.id);
    if (to !== 'INTEGRATING') {
      await client.query('DELETE FROM branch_locks WHERE owner_package_id = $1', [pkg.id]);
    }
    // pkg is the row the step started from: the difference is what its agent runs used.
    await insertTransition(
      client,
      pkg.id,
      pkg.state,
      to,
      input.workerId,
      input.reasonCode,
      input.summary,
      input.context,
      { tokens: updated.tokens_used - pkg.tokens_used, costUsd: updated.cost_usd - pkg.cost_usd },
    );
    await input.also?.(client, updated);
    return updated;
  });
}

/** Gives the package back without a state change, schedulable again after deferSeconds. */
export async function defer(db: Db, pkg: PackageRow, workerId: string, deferSeconds: number): Promise<void> {
  await db.query(
    `UPDATE execution_packages
        SET lease_owner = NULL, lease_expires_at = NULL, available_at = now() + make_interval(secs => $3)
      WHERE id = $1 AND lease_owner = $2`,
    [pkg.id, workerId, deferSeconds],
  );
}

/** Releases our lease (shutdown); the package stays in its state and is immediately schedulable. */
export async function releaseLease(db: Db, packageId: string, workerId: string): Promise<void> {
  await db.query(
    'UPDATE execution_packages SET lease_owner = NULL, lease_expires_at = NULL WHERE id = $1 AND lease_owner = $2',
    [packageId, workerId],
  );
}

export async function insertTransition(
  db: Db,
  packageId: string,
  from: PackageState | null,
  to: PackageState,
  actor: string,
  reasonCode: ReasonCode,
  summary: string,
  context: unknown = {},
  usage?: { tokens: number; costUsd: number },
): Promise<void> {
  const used = usage && (usage.tokens > 0 || usage.costUsd > 0);
  await db.query(
    `INSERT INTO state_transitions (package_id, from_state, to_state, actor, reason_code, summary, context_payload_json,
                                    tokens_used, cost_usd)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      packageId,
      from,
      to,
      actor,
      reasonCode,
      summary,
      context ?? {},
      used ? usage.tokens : null,
      used ? usage.costUsd : null,
    ],
  );
}

/**
 * Adds an agent run's usage at once, so a crash or a thrown step does not lose it; not fenced, the
 * tokens were spent either way. The next transition records the step's share.
 */
export async function recordUsage(
  db: Db,
  packageId: string,
  usage: { tokens: number; costUsd: number } | undefined,
): Promise<void> {
  if (!usage) return;
  await db.query(
    'UPDATE execution_packages SET tokens_used = tokens_used + $2, cost_usd = cost_usd + $3 WHERE id = $1',
    [packageId, usage.tokens, usage.costUsd],
  );
}

export class HumanActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HumanActionError';
  }
}

/**
 * Human-triggered change (approve, retry, reset, cancel). Not lease-fenced: it changes the state under a
 * running worker, whose next fenced write then fails with LeaseLostError.
 */
export async function humanTransition(
  pool: pg.Pool,
  input: {
    packageId: string;
    from: readonly PackageState[];
    to: PackageState;
    actor: string;
    reasonCode: ReasonCode;
    summary: string;
    context?: unknown;
    patch?: PackagePatch;
    /** Human override (reset, merged outside): checks this instead of the normal edges. */
    edge?: (from: PackageState, to: PackageState) => boolean;
    /** Runs in the same transaction after the update, e.g. the sub-slices of a split. */
    also?: (client: pg.PoolClient, pkg: PackageRow) => Promise<void>;
  },
): Promise<PackageRow> {
  return withTx(pool, async (client) => {
    const { rows: current } = await client.query<PackageRow>(
      'SELECT * FROM execution_packages WHERE id = $1 FOR UPDATE',
      [input.packageId],
    );
    const pkg = current[0];
    if (!pkg) throw new HumanActionError(`package ${input.packageId} not found`);
    if (!input.from.includes(pkg.state)) {
      throw new HumanActionError(`package is ${pkg.state}, expected one of ${input.from.join(', ')}`);
    }
    if (!input.edge) assertTransition(pkg.state, input.to);
    else if (!input.edge(pkg.state, input.to)) throw new IllegalTransitionError(pkg.state, input.to);
    const patch = patchSql(input.patch ?? {}, 3);
    const { rows } = await client.query<PackageRow>(
      `UPDATE execution_packages
          SET state = $2, lease_owner = NULL, lease_expires_at = NULL, available_at = now()${patch.sql}
        WHERE id = $1 RETURNING *`,
      [pkg.id, input.to, ...patch.values],
    );
    await client.query('DELETE FROM branch_locks WHERE owner_package_id = $1', [pkg.id]);
    await insertTransition(
      client,
      pkg.id,
      pkg.state,
      input.to,
      input.actor,
      input.reasonCode,
      input.summary,
      input.context,
    );
    await input.also?.(client, rows[0] as PackageRow);
    return rows[0] as PackageRow;
  });
}

export async function getPackage(db: Db, id: string): Promise<PackageRow | null> {
  const { rows } = await db.query<PackageRow>('SELECT * FROM execution_packages WHERE id::text = $1', [id]);
  return rows[0] ?? null;
}

/** Accepts a full UUID or a unique prefix (as printed by `package list`). */
export async function findPackage(db: Db, idOrPrefix: string): Promise<PackageRow | null> {
  const { rows } = await db.query<PackageRow>(
    `SELECT * FROM execution_packages WHERE id::text LIKE $1 || '%' LIMIT 2`,
    [idOrPrefix.toLowerCase()],
  );
  if (rows.length > 1) throw new HumanActionError(`package prefix ${idOrPrefix} is ambiguous`);
  return rows[0] ?? null;
}

export async function listPackages(db: Db, projectId?: string): Promise<PackageRow[]> {
  const { rows } = await db.query<PackageRow>(
    `SELECT * FROM execution_packages WHERE $1::uuid IS NULL OR project_id = $1 ORDER BY created_at`,
    [projectId ?? null],
  );
  return rows;
}

export type TransitionRow = {
  id: string;
  from_state: PackageState | null;
  to_state: PackageState;
  actor: string;
  reason_code: ReasonCode;
  summary: string | null;
  context_payload_json: Record<string, unknown>;
  tokens_used: number | null;
  cost_usd: number | null;
  created_at: Date;
};

export async function listTransitions(db: Db, packageId: string): Promise<TransitionRow[]> {
  const { rows } = await db.query<TransitionRow>(
    'SELECT * FROM state_transitions WHERE package_id = $1 ORDER BY id',
    [packageId],
  );
  return rows;
}

/** The last transition before the retried INFRA_ERRORs: those must not hide what the step reacts to. */
export const lastStep = (history: TransitionRow[]): TransitionRow | undefined =>
  history.findLast((t) => t.reason_code !== 'INFRA_ERROR');

/** Findings a gate (SECURITY_REVIEW or REVIEWING) sent back in earlier rounds, oldest first. */
export async function earlierFindings(db: Db, packageId: string, gate: PackageState): Promise<unknown[]> {
  const { rows } = await db.query<{ f: unknown }>(
    `SELECT jsonb_array_elements(context_payload_json->'findings') AS f FROM state_transitions
      WHERE package_id = $1 AND from_state = $2 AND to_state IN ('IMPLEMENTING', 'ESCALATED') ORDER BY id`,
    [packageId, gate],
  );
  return rows.map((r) => r.f);
}

/**
 * The newest transition into IMPLEMENTING carries the re-loop context for the next coder run.
 * INFRA_ERROR retries are skipped so they do not hide the real reason.
 */
export async function lastReloop(db: Db, packageId: string): Promise<TransitionRow | null> {
  const { rows } = await db.query<TransitionRow>(
    `SELECT * FROM state_transitions WHERE package_id = $1 AND to_state = 'IMPLEMENTING' AND reason_code <> 'INFRA_ERROR'
      ORDER BY id DESC LIMIT 1`,
    [packageId],
  );
  return rows[0] ?? null;
}

/**
 * Packages that hold work in progress in a project (for the scope overlap check). PLANNING only reads;
 * ESCALATED and AWAITING_HUMAN_APPROVAL keep a branch that still has to land, so they block (doc 10 §1).
 */
export async function activePackages(db: Db, projectId: string, exceptId: string): Promise<PackageRow[]> {
  const { rows } = await db.query<PackageRow>(
    `SELECT * FROM execution_packages
      WHERE project_id = $1 AND id <> $2
        AND state NOT IN ('READY', 'PLANNING', 'COMPLETED', 'FAILED', 'CANCELLED')`,
    [projectId, exceptId],
  );
  return rows;
}
