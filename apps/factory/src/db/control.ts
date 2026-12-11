import type { Db } from './pool.ts';

export type Pause = { paused_at: Date; paused_by: string };

/** The pause of the whole factory, or null while it runs. */
export async function pauseOf(db: Db): Promise<Pause | null> {
  const { rows } = await db.query<Pause>(
    'SELECT paused_at, paused_by FROM factory_control WHERE paused_at IS NOT NULL',
  );
  return rows[0] ?? null;
}

/** Pauses the factory for `by`, or resumes it with null. */
export async function setPause(db: Db, by: string | null): Promise<void> {
  await db.query(
    'UPDATE factory_control SET paused_at = CASE WHEN $1::text IS NULL THEN NULL ELSE now() END, paused_by = $1',
    [by],
  );
}
