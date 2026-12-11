import { FLOW, listPackages, listProjects, liveActivity, type PackageRow, stageOf } from '@factory/app/api';
import { db } from '#lib/server/db.ts';
import { rounds, why } from '#lib/server/why.ts';
import type { PageServerLoad } from './$types';

const WEEK = 7 * 24 * 3600 * 1000;
const MAIN = FLOW.filter((f) => f.kind === 'main').map((f) => f.key);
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
  // Hidden projects stay out of the control room unless picked by link.
  const shownIds = new Set(projects.filter((p) => p.is_active || p.id === project?.id).map((p) => p.id));
  const everything = (await listPackages(db())).filter((p) => shownIds.has(p.project_id));
  const all = (project ? everything.filter((p) => p.project_id === project.id) : everything).reverse();
  const byId = new Map(everything.map((p) => [p.id, p]));
  const active = (p: PackageRow) => !!p.lease_expires_at && p.lease_expires_at.getTime() > now;
  // A package with slices ended in planning (CANCELLED, SPLIT): shown as split, not as stopped.
  const parents = new Set(everything.map((p) => p.parent_package_id));
  const stageFor = (p: PackageRow) => stageOf(p.state, parents.has(p.id));
  const key = (p: PackageRow) => stageFor(p).key;
  const open = (p: PackageRow) => stageFor(p).kind !== 'end';
  const counts = Object.fromEntries(FLOW.map((f) => [f.key, all.filter((p) => key(p) === f.key).length]));
  const running = Object.fromEntries(
    FLOW.map((f) => [f.key, all.some((p) => key(p) === f.key && active(p))]),
  );
  const card = (p: PackageRow) => ({
    id: p.id,
    project: slugs[p.project_id] ?? '?',
    title: p.title,
    stage: key(p),
    active: active(p),
    since: p.updated_at,
  });

  // Without a chosen stage: everything still in progress, plus the last few finished ones.
  const shown = stage
    ? all.filter((p) => key(p) === stage.key)
    : [...all.filter(open), ...all.filter((p) => !open(p)).slice(0, 5)];
  const dataDir = process.env.FACTORY_DATA_DIR;
  const human = all.filter((p) => stageFor(p).kind === 'human');
  const busy = all.filter(active);
  const done = all
    .filter((p) => p.state === 'COMPLETED')
    .sort((a, b) => (b.completed_at?.getTime() ?? 0) - (a.completed_at?.getTime() ?? 0));

  return {
    hidden: projects.filter((p) => !p.is_active).map((p) => p.slug),
    projects: projects
      .filter((p) => shownIds.has(p.id))
      .map((p) => ({
        slug: p.slug,
        open: everything.filter((e) => e.project_id === p.id && open(e)).length,
      })),
    filter: { project: project?.slug ?? '', stage: stage?.key ?? '', view },
    flow: FLOW.map((f) => ({ key: f.key, kind: f.kind })),
    main: MAIN,
    counts,
    running,
    kpi: {
      running: busy.length,
      waiting: human.length,
      queue: counts.ready ?? 0,
      week: done.filter((p) => (p.completed_at?.getTime() ?? 0) > now - WEEK).length,
    },
    needs: await Promise.all(human.map(async (p) => ({ ...card(p), why: await why(p) }))),
    busy: await Promise.all(
      busy.map(async (p) => ({
        ...card(p),
        step: MAIN.indexOf(key(p)) + 1,
        round: Math.max(1, rounds(p)),
        live: dataDir ? await liveActivity(dataDir, p.id, 4) : null,
      })),
    ),
    next: all
      .filter((p) => p.state === 'READY' && !active(p))
      .reverse()
      .slice(0, 5)
      .map((p) => {
        const dep = p.depends_on_package_id ? byId.get(p.depends_on_package_id) : undefined;
        return { ...card(p), waitsFor: dep && dep.state !== 'COMPLETED' ? dep.title : null };
      }),
    done: done.slice(0, 3).map(card),
    packages: shown.slice(0, 50).map(card),
  };
};
