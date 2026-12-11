import {
  FLOW,
  listIncoming,
  listPackages,
  listProjects,
  liveActivity,
  type PackageRow,
  packageScope,
  parsePolicy,
  scopesOverlap,
  stageOf,
} from '@factory/app/api';
import { db } from '#lib/server/db.ts';
import { rounds, why } from '#lib/server/why.ts';
import type { PageServerLoad } from './$types';

const WEEK = 7 * 24 * 3600 * 1000;
const MAIN = FLOW.filter((f) => f.kind === 'main').map((f) => f.key);
export const load: PageServerLoad = async ({ url }) => {
  const projects = await listProjects(db());
  const project = projects.find((p) => p.slug === url.searchParams.get('project'));
  const view = url.searchParams.get('view') === 'track' ? 'track' : 'flow';
  const slugs = Object.fromEntries(projects.map((p) => [p.id, p.slug]));
  const now = Date.now();
  // Hidden projects stay out of the control room unless picked by link.
  const shownIds = new Set(projects.filter((p) => p.is_active || p.id === project?.id).map((p) => p.id));
  const everything = (await listPackages(db())).filter((p) => shownIds.has(p.project_id));
  const all = (project ? everything.filter((p) => p.project_id === project.id) : everything).reverse();
  const byId = new Map(everything.map((p) => [p.id, p]));
  // A worker holds it. READY never counts: a worker holds it only briefly to check whether it may start.
  const active = (p: PackageRow) =>
    p.state !== 'READY' && !!p.lease_expires_at && p.lease_expires_at.getTime() > now;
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

  const dataDir = process.env.FACTORY_DATA_DIR;
  const human = all.filter((p) => stageFor(p).kind === 'human');
  // In flight: a worker holds it now, or it waits between two checks (e.g. for the CI) and comes back by itself.
  // READY stays in the queue even while a worker briefly holds it to check whether it may start.
  const busy = all.filter(
    (p) => p.state !== 'READY' && (active(p) || (open(p) && stageFor(p).kind !== 'human')),
  );
  // Same rule as the worker's scope check (activePackages + scopesOverlap): READY waits for these.
  const started = everything.filter((p) => !['READY', 'PLANNING'].includes(p.state) && open(p));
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
    filter: { project: project?.slug ?? '', view },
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
      .filter((p) => p.state === 'READY')
      .reverse()
      .slice(0, 5)
      .map((p) => {
        const deps = p.depends_on_package_ids
          .flatMap((id) => byId.get(id) ?? [])
          .filter((d) => d.state !== 'COMPLETED');
        const scope = packageScope(p);
        const blocker = started.find(
          (o) => o.project_id === p.project_id && o.id !== p.id && scopesOverlap(scope, packageScope(o)),
        );
        return {
          ...card(p),
          waitsFor: deps.length ? deps.map((d) => d.title).join(', ') : null,
          sharesFilesWith: deps.length ? null : (blocker?.title ?? null),
        };
      }),
    // Issues seen on GitHub but not packaged yet: the bundler waits until they were left alone for debounce_seconds.
    incoming: (await listIncoming(db()))
      .filter((w) => (project ? w.project_id === project.id : shownIds.has(w.project_id)))
      .map((w) => {
        const wait = parsePolicy(projects.find((p) => p.id === w.project_id)?.policy_json).bundling
          .debounce_seconds;
        const due = w.status === 'INGESTED' ? w.updated_at.getTime() + wait * 1000 : now;
        return {
          id: w.id,
          title: w.title,
          url: w.external_url,
          inSeconds: Math.max(0, Math.round((due - now) / 1000)),
        };
      }),
    done: done.slice(0, 3).map(card),
    // Packages list: running and help-needed ones open, waiting ones (backlog) and finished ones folded away.
    lanes: {
      // Packages that need a person stay visible on top, before the running ones.
      now: [...human.filter((p) => !active(p)), ...busy].map(card),
      backlog: all.filter((p) => open(p) && !busy.includes(p) && stageFor(p).kind !== 'human').map(card),
      ended: all
        .filter((p) => !open(p))
        .sort((a, b) => b.updated_at.getTime() - a.updated_at.getTime())
        .slice(0, 100)
        .map(card),
    },
  };
};
