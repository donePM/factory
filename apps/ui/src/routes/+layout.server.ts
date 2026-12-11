import { pauseOf } from '@factory/app/api';
import { db } from '#lib/server/db.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => ({
  user: locals.user,
  pause: await pauseOf(db()),
});
