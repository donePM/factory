import { readArtifact } from '#lib/server/artifacts.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) =>
  new Response(new Uint8Array(await readArtifact(params.path)), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
