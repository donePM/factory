import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { artifactDir } from './paths.ts';

const TAIL_LINES = 200;

export const tail = (text: string, lines = TAIL_LINES) => text.split('\n').slice(-lines).join('\n');

/**
 * Full logs go to artifacts/pkg-<id>/<step>-<n>.log; transitions carry only the tail and the path
 * (decision 10).
 */
export async function writeArtifact(
  dataDir: string,
  packageId: string,
  step: string,
  content: string,
): Promise<{ path: string; tail: string }> {
  const dir = artifactDir(dataDir, packageId);
  await mkdir(dir, { recursive: true });
  const n = (await readdir(dir)).filter((f) => f.startsWith(`${step}-`)).length + 1;
  const path = join(dir, `${step}-${n}.log`);
  await writeFile(path, content);
  return { path, tail: tail(content) };
}
