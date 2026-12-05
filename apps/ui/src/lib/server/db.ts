import { createPool, databaseUrl } from '@factory/app/api';

let pool: ReturnType<typeof createPool> | undefined;

/** One pool per server process; the DB is only touched from +page.server.ts. */
export function db(): ReturnType<typeof createPool> {
  pool ??= createPool(databaseUrl());
  return pool;
}

export const actor = () => `ui:${process.env.FACTORY_UI_ACTOR || 'local'}`;
