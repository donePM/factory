import { readFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { error } from '@sveltejs/kit';

/** A step log from ${FACTORY_DATA_DIR}/artifacts only; anything resolving outside is a 404. */
export async function readArtifact(path: string): Promise<Buffer> {
  if (!process.env.FACTORY_DATA_DIR) error(404);
  const root = resolve(process.env.FACTORY_DATA_DIR, 'artifacts');
  const file = resolve(join(root, path));
  if (!file.startsWith(root + sep)) error(404);
  return readFile(file).catch(() => error(404));
}
