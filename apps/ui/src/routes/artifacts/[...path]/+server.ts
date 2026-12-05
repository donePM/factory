import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Serves step logs from ${FACTORY_DATA_DIR}/artifacts only; anything resolving outside is a 404. */
export const GET: RequestHandler = async ({ params }) => {
  if (!process.env.FACTORY_DATA_DIR) error(404);
  const root = resolve(process.env.FACTORY_DATA_DIR, 'artifacts');
  const file = resolve(join(root, params.path));
  if (!file.startsWith(root + sep)) error(404);
  const body = await readFile(file).catch(() => error(404));
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
