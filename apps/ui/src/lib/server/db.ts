import { createPool, databaseUrl } from '@factory/app/api';

let pool: ReturnType<typeof createPool> | undefined;

/** One pool per server process; the DB is only touched from +page.server.ts. */
export function db(): ReturnType<typeof createPool> {
  pool ??= createPool(databaseUrl());
  return pool;
}

/** Who acts in approved_by and the transitions: the GitHub login with UI login on, else the local actor. */
export const actor = (locals: App.Locals) =>
  locals.user ? `github:${locals.user}` : `ui:${process.env.FACTORY_UI_ACTOR || 'local'}`;
