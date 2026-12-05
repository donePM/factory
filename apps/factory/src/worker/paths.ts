import { join } from 'node:path';
import type { PackageRow } from '../db/packages.ts';

export const shortId = (id: string) => id.slice(0, 8);

export const barePath = (dataDir: string, projectSlug: string) =>
  join(dataDir, 'repos', `${projectSlug}.git`);

export const worktreePath = (dataDir: string, projectSlug: string, packageId: string) =>
  join(dataDir, 'worktrees', projectSlug, `pkg-${shortId(packageId)}`);

export const artifactDir = (dataDir: string, packageId: string) =>
  join(dataDir, 'artifacts', `pkg-${packageId}`);

/** factory/pkg-<short id>-<title slug> (doc 03 §2.3). */
export function branchName(pkg: Pick<PackageRow, 'id' | 'title'>): string {
  const slug = pkg.title
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `factory/pkg-${shortId(pkg.id)}${slug ? `-${slug}` : ''}`;
}
