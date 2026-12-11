import {
  addSource,
  deleteProject,
  findProject,
  listPackages,
  listSources,
  parseCommands,
  parsePolicy,
  SOURCE_TYPES,
  setProjectActive,
  updateProject,
  updateSource,
} from '@factory/app/api';
import { error, fail, redirect } from '@sveltejs/kit';
import { act, jsonField } from '#lib/server/act.ts';
import { db } from '#lib/server/db.ts';
import { policyFields, sourceFields } from '#lib/server/forms.ts';
import type { Actions, PageServerLoad } from './$types';

const project = async (slug: string) => {
  const p = await findProject(db(), slug);
  if (!p) error(404, 'project not found');
  return p;
};

export const load: PageServerLoad = async ({ params }) => {
  const p = await project(params.slug);
  const pkgs = await listPackages(db(), p.id);
  return {
    project: p,
    // Every key with its default, so the developer JSON shows what can be set.
    policy: parsePolicy(p.policy_json),
    commands: parseCommands(p.commands_json),
    usage: {
      tokens: pkgs.reduce((n, x) => n + x.tokens_used, 0),
      cost: pkgs.reduce((n, x) => n + x.cost_usd, 0),
    },
    sources: (await listSources(db(), p.id)).filter((s) => s.source_type !== 'manual'),
    sourceTypes: [...SOURCE_TYPES],
  };
};

export const actions: Actions = {
  project: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    return act(() =>
      updateProject(db(), p.id, { commands: jsonField(f, 'commands'), policy: policyFields(f) }),
    );
  },
  source: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    const id = String(f.get('id') ?? '');
    const cur = (await listSources(db(), p.id)).find((s) => s.id === id);
    if (!cur) return fail(404, { error: 'source not found' });
    const fields = sourceFields(f, cur.source_type, { ownership: cur.ownership_rules_json });
    return act(() => updateSource(db(), id, { ...fields, isEnabled: cur.is_enabled }));
  },
  toggleSource: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    const cur = (await listSources(db(), p.id)).find((s) => s.id === f.get('id'));
    if (!cur) return fail(404, { error: 'source not found' });
    const { config_json: config, ownership_rules_json: ownership } = cur;
    return act(() => updateSource(db(), cur.id, { config, ownership, isEnabled: f.get('enabled') === 'on' }));
  },
  addSource: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    const type = SOURCE_TYPES.find((t) => t === f.get('type'));
    if (!type) return fail(400, { error: 'choose a source type' });
    return act(() => addSource(db(), { projectId: p.id, type, ...sourceFields(f, type) }));
  },
  visibility: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    return act(() => setProjectActive(db(), p.id, f.get('active') === 'true'));
  },
  delete: async ({ params, request }) => {
    const p = await project(params.slug);
    const f = await request.formData();
    if (String(f.get('confirm') ?? '').trim() !== p.slug)
      return fail(400, { error: `type "${p.slug}" to confirm` });
    const r = await act(() => deleteProject(db(), p.id));
    if (r) return r;
    redirect(303, '/');
  },
};
