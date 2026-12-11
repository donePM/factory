import { FLOW, listPackages, listProjects, liveActivity, projectStatus, stageOf } from '@factory/app/api';
import { db } from '#lib/server/db.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
  const projects = await listProjects(db());
  const project = projects.find((p) => p.slug === url.searchParams.get('project'));
  // Old links filter by state; they map onto the stage that holds the state.
  const legacy = FLOW.find((f) =>
    (f.states as readonly string[]).includes(url.searchParams.get('state') ?? ''),
  );
  const stage = FLOW.find((f) => f.key === url.searchParams.get('stage')) ?? legacy;
  const view = url.searchParams.get('view') === 'track' ? 'track' : 'flow';
  const slugs = Object.fromEntries(projects.map((p) => [p.id, p.slug]));
  const now = Date.now();
  const all = (await listPackages(db(), project?.id)).reverse();
  const counts = Object.fromEntries(
    FLOW.map((f) => [f.key, all.filter((p) => stageOf(p.state).key === f.key).length]),
  );
  const running = Object.fromEntries(
    FLOW.map((f) => [
      f.key,
      all.some(
        (p) => stageOf(p.state).key === f.key && p.lease_expires_at && p.lease_expires_at.getTime() > now,
      ),
    ]),
  );
  // Without a chosen stage: everything still in progress, plus the last few finished ones.
  const shown = stage
    ? all.filter((p) => stageOf(p.state).key === stage.key)
    : [
        ...all.filter((p) => stageOf(p.state).kind !== 'end'),
        ...all.filter((p) => stageOf(p.state).kind === 'end').slice(0, 5),
      ];
  const dataDir = process.env.FACTORY_DATA_DIR;
  const packages = await Promise.all(
    shown.slice(0, 50).map(async (p) => {
      const active = !!p.lease_expires_at && p.lease_expires_at.getTime() > now;
      const live = active && dataDir ? await liveActivity(dataDir, p.id, 1) : null;
      return {
        id: p.id,
        project: slugs[p.project_id] ?? '?',
        title: p.title,
        stage: stageOf(p.state).key,
        active,
        since: p.updated_at,
        last: live?.lines[0] ?? null,
      };
    }),
  );
  return {
    status: await projectStatus(db()),
    projects: projects.map((p) => p.slug),
    filter: { project: project?.slug ?? '', stage: stage?.key ?? '', view },
    flow: FLOW.map((f) => ({ key: f.key, label: f.label, hint: f.hint, kind: f.kind })),
    counts,
    running,
    packages,
  };
};
