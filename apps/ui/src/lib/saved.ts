import { toast } from '@ui-sdk/svelte/toast';
import type { SubmitFunction } from '$app/forms';

/** Form enhance that confirms a successful save with a toast; errors stay inline in the form. */
export const saved =
  (message: () => string, reset = true): SubmitFunction =>
  () =>
  async ({ result, update }) => {
    await update({ reset });
    if (result.type === 'success' || result.type === 'redirect') toast.success(message());
  };
