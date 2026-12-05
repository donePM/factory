import type pg from 'pg';
import { heartbeat } from '../db/packages.ts';

/**
 * Keeps the lease alive while a package is in our hands. When a heartbeat finds the lease gone
 * (taken over after expiry, or cancelled by a human) the signal aborts the running subprocess.
 */
export function holdLease(
  pool: pg.Pool,
  packageId: string,
  workerId: string,
  opts: { leaseSeconds: number; heartbeatSeconds: number },
): { signal: AbortSignal; stop: () => void } {
  const ctrl = new AbortController();
  const timer = setInterval(() => {
    heartbeat(pool, packageId, workerId, opts.leaseSeconds).then(
      (held) => {
        if (!held) ctrl.abort(new Error('lease lost'));
      },
      // A failed heartbeat query is retried on the next tick; the lease outlives several ticks.
      () => {},
    );
  }, opts.heartbeatSeconds * 1000);
  timer.unref();
  return { signal: ctrl.signal, stop: () => clearInterval(timer) };
}
