import { promptCatalog } from '@factory/app/api';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => ({ prompts: promptCatalog() });
