import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type AgentStep, agentActivity } from '@factory/core';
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

/** What the agent of a package did last, in plain words, from its newest live log; null without one. */
export async function liveActivity(
  dataDir: string,
  packageId: string,
  lines = 30,
): Promise<{ lines: AgentStep[]; at: Date } | null> {
  const dir = artifactDir(dataDir, packageId);
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.live'));
  const stats = await Promise.all(files.map(async (f) => ({ f, at: (await stat(join(dir, f))).mtime })));
  const newest = stats.sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (!newest) return null;
  return { lines: agentActivity(await readFile(join(dir, newest.f), 'utf8'), lines), at: newest.at };
}
