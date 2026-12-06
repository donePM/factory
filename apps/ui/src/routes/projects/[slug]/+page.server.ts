import {
  addSource,
  findProject,
  listSources,
  SOURCE_TYPES,
  updateProject,
  updateSource,
} from '@factory/app/api';
import { error, fail } from '@sveltejs/kit';
import { act, jsonField } from '#lib/server/act.ts';
import { db } from '#lib/server/db.ts';
import type { Actions, PageServerLoad } from './$types';

const project = async (slug: string) => {
  const p = await findProject(db(), slug);
  if (!p) error(404, 'project not found');
  return p;
};

export const load: PageServerLoad = async ({ params }) => {
  const p = await project(params.slug);
  return {
    project: p,
    sources: (await listSources(db(), p.id)).filter((s) => s.source_type !== 'manual'),
    sourceTypes: [...SOURCE_TYPES],
  };
};

export const actions: Actions = {
  project: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    return act(() =>
      updateProject(db(), p.id, { commands: jsonField(f, 'commands'), policy: jsonField(f, 'policy') }),
    );
  },
  source: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    const id = String(f.get('id') ?? '');
    if (!(await listSources(db(), p.id)).some((s) => s.id === id))
      return fail(404, { error: 'source not found' });
    return act(() =>
      updateSource(db(), id, {
        config: jsonField(f, 'config'),
        ownership: jsonField(f, 'ownership'),
        isEnabled: f.get('enabled') === 'on',
      }),
    );
  },
  addSource: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    const type = SOURCE_TYPES.find((t) => t === f.get('type'));
    if (!type) return fail(400, { error: 'choose a source type' });
    return act(() =>
      addSource(db(), {
        projectId: p.id,
        type,
        config: jsonField(f, 'config'),
        ownership: jsonField(f, 'ownership'),
      }),
    );
  },
};
