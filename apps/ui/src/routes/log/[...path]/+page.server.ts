import { agentTranscript } from '@factory/app/api';
import { readArtifact } from '#lib/server/artifacts.ts';
import type { PageServerLoad } from './$types';

/** A step log, readable: an agent run as its transcript, any other log as plain text. */
export const load: PageServerLoad = async ({ params }) => {
  const text = (await readArtifact(params.path)).toString('utf8');
  const steps = agentTranscript(text);
  const pkg = /^pkg-([0-9a-f-]{36})\//.exec(params.path)?.[1] ?? null;
  return { path: params.path, pkg, steps, text: steps.length ? null : text };
};
