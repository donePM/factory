import type { Step } from '../context.ts';
import { enterImplementing } from '../reloop.ts';

/** PLANNING → IMPLEMENTING: placeholder until the planner lands (4b). */
export const planning: Step = async (ctx, pkg) =>
  enterImplementing(ctx, pkg, { reason_code: 'PLANNED', summary: 'plan ready' });
