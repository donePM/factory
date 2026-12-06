import { acceptSuggestion, dismissSuggestion, listSuggestions } from '@factory/app/api';
import { act } from '#lib/server/act.ts';
import { actor, db } from '#lib/server/db.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ suggestions: await listSuggestions(db()) });

const id = async (request: Request) => String((await request.formData()).get('id') ?? '');

export const actions: Actions = {
  accept: async ({ request, locals }) => {
    const s = await id(request);
    return act(() => acceptSuggestion(db(), s, actor(locals)));
  },
  dismiss: async ({ request }) => {
    const s = await id(request);
    return act(() => dismissSuggestion(db(), s));
  },
};
