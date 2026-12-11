import { mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { liveActivity } from './artifacts.ts';
import { liveLog } from './paths.ts';

const read = (path: string) =>
  JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: path } }] },
  });

it('reads the newest live log of a package in plain words', async () => {
  const data = await mkdtemp(join(tmpdir(), 'live-'));
  expect(await liveActivity(data, 'p1')).toBeNull();
  const old = liveLog(data, 'p1', 'plan');
  const now = liveLog(data, 'p1', 'build');
  await mkdir(join(old, '..'), { recursive: true });
  await writeFile(old, read('/w/old.md'));
  await writeFile(now, read('/w/src/new.swift'));
  await utimes(old, new Date(1000), new Date(1000));
  expect((await liveActivity(data, 'p1'))?.lines).toEqual([{ do: 'read', what: 'src/new.swift' }]);
});
