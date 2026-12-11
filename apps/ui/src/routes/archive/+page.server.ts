import { listProjects } from '@factory/app/api';
import { db } from '#lib/server/db.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({
  projects: (await listProjects(db()))
    .filter((p) => !p.is_active)
    .map((p) => ({ slug: p.slug, name: p.name, repo_url: p.repo_url, since: p.updated_at })),
});
