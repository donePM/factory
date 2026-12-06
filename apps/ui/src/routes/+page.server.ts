import { listPackages, listProjects, projectStatus } from '@factory/app/api';
import { db } from '#lib/server/db.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
  const projects = await listProjects(db());
  const project = projects.find((p) => p.slug === url.searchParams.get('project'));
  const state = url.searchParams.get('state');
  const packages = (await listPackages(db(), project?.id)).filter((p) => !state || p.state === state);
  const slugs = Object.fromEntries(projects.map((p) => [p.id, p.slug]));
  return {
    status: await projectStatus(db()),
    projects: projects.map((p) => p.slug),
    filter: { project: project?.slug ?? '', state: state ?? '' },
    packages: packages.reverse().map((p) => ({
      id: p.id,
      project: slugs[p.project_id] ?? '?',
      title: p.title,
      state: p.state,
      counters: p.attempt_counters_json as Record<string, number>,
      updated_at: p.updated_at,
    })),
  };
};
