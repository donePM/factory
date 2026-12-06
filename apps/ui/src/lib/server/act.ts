import { HumanActionError, IllegalTransitionError } from '@factory/app/api';
import { fail } from '@sveltejs/kit';

type Issue = { path: PropertyKey[]; message: string };
const isZodError = (e: unknown): e is Error & { issues: Issue[] } =>
  e instanceof Error && e.name === 'ZodError' && Array.isArray((e as { issues?: unknown }).issues);

/** Runs a human action and turns refusals and invalid input into a form error instead of a 500. */
export async function act(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof HumanActionError || e instanceof IllegalTransitionError)
      return fail(400, { error: e.message });
    if (isZodError(e))
      return fail(400, {
        error: e.issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; '),
      });
    throw e;
  }
}

/** Parses a JSON form field; a syntax error becomes a form error through act(). */
export function jsonField(f: FormData, name: string): unknown {
  const raw = String(f.get(name) ?? '').trim();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new HumanActionError(`${name} is not valid JSON`);
  }
}
