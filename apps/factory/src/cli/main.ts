#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Command, Option } from 'commander';
import pino from 'pino';
import { ZodError } from 'zod';
import { databaseUrl, EXECUTION_TARGETS, type ExecutionTarget, loadWorkerConfig } from '../config.ts';
import { migrate } from '../db/migrate.ts';
import { listOutbox, type OutboxStatus } from '../db/outbox.ts';
import {
  findPackage,
  HumanActionError,
  listPackages,
  listTransitions,
  type PackageRow,
} from '../db/packages.ts';
import { createPool } from '../db/pool.ts';
import { findProject, insertProject } from '../db/projects.ts';
import { addSource, listSources, SOURCE_TYPES, type SourceType } from '../db/sources.ts';
import { createManualItem } from '../db/work-items.ts';
import { installationTokens } from '../egress/github-app.ts';
import { createRunner } from '../runner/index.ts';
import { initProject } from '../setup/init.ts';
import { runWorker } from '../worker/run.ts';
import { approvePackage, cancelPackage, resetPackage, retryPackage } from './actions.ts';

const actor = () => `cli:${userInfo().username}`;
const readJson = async (path?: string): Promise<unknown> =>
  path ? JSON.parse(await readFile(path, 'utf8')) : {};

/** Opens a pool for one command and always closes it. */
async function withPool<T>(fn: (pool: ReturnType<typeof createPool>) => Promise<T>): Promise<T> {
  const pool = createPool(databaseUrl(), 2);
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

const line = (p: PackageRow) =>
  [p.id.slice(0, 8), p.state.padEnd(24), p.loop_type.padEnd(12), p.title].join('  ');

const program = new Command('factory').description('donePM software factory');

program
  .command('migrate')
  .description('apply pending database migrations')
  .action(() =>
    withPool(async (pool) => {
      const applied = await migrate(pool);
      console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date');
    }),
  );

const project = program.command('project').description('manage projects');
project
  .command('add')
  .requiredOption('--slug <slug>')
  .requiredOption('--name <name>')
  .requiredOption('--repo <url>', 'git URL the worker clones and pushes to')
  .option('--branch <branch>', 'target branch', 'main')
  .option('--commands <file>', 'commands_json file')
  .option('--policy <file>', 'policy_json file')
  .addOption(
    new Option('--target <target>', 'execution_target: which workers claim it')
      .choices(EXECUTION_TARGETS)
      .default('local'),
  )
  .action(
    (o: {
      slug: string;
      name: string;
      repo: string;
      branch: string;
      commands?: string;
      policy?: string;
      target: ExecutionTarget;
    }) =>
      withPool(async (pool) => {
        const row = await insertProject(pool, {
          slug: o.slug,
          name: o.name,
          repoUrl: o.repo,
          defaultBranch: o.branch,
          commands: await readJson(o.commands),
          policy: await readJson(o.policy),
          executionTarget: o.target,
        });
        console.log(`project ${row.slug} ${row.id} (${row.execution_target})`);
      }),
  );

project
  .command('init <dir>')
  .description('guided setup of a folder with PRD and mockups: git, skeleton, remote, project, PRD items')
  .action((dir: string) =>
    withPool(async (pool) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        await initProject(pool, resolve(dir), {
          // gh asks the terminal for its background colour (OSC 11); the reply lands in stdin.
          ask: async (_id, q, def) =>
            (await rl.question(`${q} [${def}] `))
              .replace(/\p{Cc}?\]?(\d+;)*rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4}(\p{Cc}\\?)?/giu, '')
              .trim() || def,
          log: (msg) => console.log(msg),
        });
      } finally {
        rl.close();
      }
    }),
  );

const item = program.command('item').description('manage work items');
item
  .command('add')
  .description('create a manual work item and its package (SMALL_TASK, or PRD_FEATURE with --kind prd)')
  .requiredOption('--project <slug>')
  .requiredOption('--title <title>')
  .option('--body <markdown>')
  .option('--body-file <file>')
  .option('--scope <glob...>', 'scope hints (globs)', [])
  .option('--depends-on <package>', 'package id or prefix that must complete first')
  .option('--kind <kind>', 'task or prd (planned, split above max_files)', 'task')
  .action(
    (o: {
      kind: string;
      project: string;
      title: string;
      body?: string;
      bodyFile?: string;
      scope: string[];
      dependsOn?: string;
    }) =>
      withPool(async (pool) => {
        if (o.kind !== 'task' && o.kind !== 'prd') throw new HumanActionError('--kind must be task or prd');
        const proj = await findProject(pool, o.project);
        if (!proj) throw new HumanActionError(`project ${o.project} not found`);
        const body = o.bodyFile ? await readFile(o.bodyFile, 'utf8') : (o.body ?? '');
        let dependsOn: string | undefined;
        if (o.dependsOn) {
          const dep = await findPackage(pool, o.dependsOn);
          if (!dep) throw new HumanActionError(`package ${o.dependsOn} not found`);
          dependsOn = dep.id;
        }
        const { pkg } = await createManualItem(pool, proj, {
          title: o.title,
          body,
          scopeHints: o.scope,
          kind: o.kind,
          ...(dependsOn ? { dependsOn } : {}),
        });
        console.log(line(pkg));
      }),
  );

const source = program.command('source').description('manage ingest sources (GitHub, Jira)');
source
  .command('add')
  .description(
    'poll a GitHub repo or Jira project; credentials come from the worker env, never from --config',
  )
  .requiredOption('--project <slug>')
  .requiredOption('--type <type>', SOURCE_TYPES.join(' | '))
  .option('--config <json>', 'github: {"repo":"owner/name"}; jira: {"project_key":"KEY","jql":"..."}')
  .option('--ownership <json>', '{"allowed_assignees":[],"required_labels":[],"excluded_labels":[]}')
  .action((o: { project: string; type: string; config?: string; ownership?: string }) =>
    withPool(async (pool) => {
      const proj = await findProject(pool, o.project);
      if (!proj) throw new HumanActionError(`project ${o.project} not found`);
      if (!(SOURCE_TYPES as readonly string[]).includes(o.type))
        throw new HumanActionError(`--type must be one of ${SOURCE_TYPES.join(', ')}`);
      const s = await addSource(pool, {
        projectId: proj.id,
        type: o.type as SourceType,
        config: o.config ? JSON.parse(o.config) : {},
        ownership: o.ownership ? JSON.parse(o.ownership) : {},
      });
      console.log(`${s.id.slice(0, 8)}  ${s.source_type}  ${JSON.stringify(s.config_json)}`);
    }),
  );
source
  .command('list')
  .option('--project <slug>')
  .action((o: { project?: string }) =>
    withPool(async (pool) => {
      const proj = o.project ? await findProject(pool, o.project) : null;
      if (o.project && !proj) throw new HumanActionError(`project ${o.project} not found`);
      for (const s of await listSources(pool, proj?.id)) {
        const synced = s.last_synced_at?.toISOString() ?? 'never';
        console.log(
          [
            s.id.slice(0, 8),
            s.source_type.padEnd(14),
            s.is_enabled ? 'on ' : 'off',
            synced,
            JSON.stringify(s.config_json),
          ].join('  '),
        );
      }
    }),
  );

program
  .command('outbox')
  .description('egress events (PRs to open or merge) and their delivery state')
  .command('list')
  .option('--status <status>', 'PENDING | PROCESSING | SENT | FAILED')
  .action((o: { status?: string }) =>
    withPool(async (pool) => {
      const status = o.status?.toUpperCase();
      if (status && !['PENDING', 'PROCESSING', 'SENT', 'FAILED'].includes(status))
        throw new HumanActionError('--status must be PENDING, PROCESSING, SENT or FAILED');
      for (const e of await listOutbox(pool, status as OutboxStatus | undefined)) {
        console.log(
          [
            e.id,
            e.status.padEnd(10),
            e.action_type.padEnd(10),
            `attempts=${e.attempts}`,
            e.last_error ?? '',
          ].join('  '),
        );
      }
    }),
  );

const pkgCmd = program.command('package').description('inspect packages');
pkgCmd
  .command('list')
  .option('--project <slug>')
  .action((o: { project?: string }) =>
    withPool(async (pool) => {
      const proj = o.project ? await findProject(pool, o.project) : null;
      if (o.project && !proj) throw new HumanActionError(`project ${o.project} not found`);
      for (const p of await listPackages(pool, proj?.id)) console.log(line(p));
    }),
  );
pkgCmd
  .command('show <id>')
  .description('package details and its transition history')
  .action((id: string) =>
    withPool(async (pool) => {
      const p = await findPackage(pool, id);
      if (!p) throw new HumanActionError(`package ${id} not found`);
      console.log(JSON.stringify(p, null, 2));
      for (const t of await listTransitions(pool, p.id)) {
        console.log(
          `${t.created_at.toISOString()}  ${t.from_state ?? '-'} → ${t.to_state}  ${t.reason_code}  ${t.actor}  ${t.summary ?? ''}`,
        );
      }
    }),
  );

program
  .command('approve <id>')
  .description('approve a package waiting for a human; the worker then merges it')
  .action((id: string) =>
    withPool(async (pool) => console.log(line(await approvePackage(pool, id, actor())))),
  );
program
  .command('retry <id>')
  .description('give an escalated package fresh budgets')
  .option('--note <text>', 'hint for the next coder run')
  .action((id: string, o: { note?: string }) =>
    withPool(async (pool) => console.log(line(await retryPackage(pool, id, actor(), o.note)))),
  );
program
  .command('reset <id>')
  .description('send an open package back to READY (fresh branch) or IMPLEMENTING (keep branch)')
  .requiredOption('--to <state>', 'ready | implementing')
  .option('--note <text>', 'hint for the next coder run')
  .action((id: string, o: { to: string; note?: string }) =>
    withPool(async (pool) => {
      const to = o.to.toUpperCase();
      if (to !== 'READY' && to !== 'IMPLEMENTING')
        throw new HumanActionError('--to must be ready or implementing');
      console.log(line(await resetPackage(pool, id, actor(), to, o.note)));
    }),
  );
program
  .command('cancel <id>')
  .action((id: string) =>
    withPool(async (pool) => console.log(line(await cancelPackage(pool, id, actor())))),
  );

program
  .command('worker')
  .description('run the worker loop until SIGTERM/SIGINT')
  .action(async () => {
    const cfg = loadWorkerConfig();
    const log = pino({ base: { worker: cfg.workerId } });
    const pool = createPool(cfg.databaseUrl, 4);
    const stop = new AbortController();
    for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => stop.abort());
    // The App wins over a PAT; its key is read once here and stays in this process (doc 08).
    const githubToken = cfg.githubApp
      ? installationTokens({
          appId: cfg.githubApp.appId,
          privateKey: await readFile(cfg.githubApp.privateKeyPath, 'utf8'),
        })
      : cfg.githubToken;
    try {
      await runWorker(
        {
          pool,
          cfg,
          log,
          runner: createRunner(cfg.runner, { model: cfg.model, sandbox: cfg.sandbox }),
          ...(githubToken ? { github: { token: githubToken } } : {}),
          ...(cfg.jira ? { jira: cfg.jira } : {}),
        },
        stop.signal,
      );
    } finally {
      await pool.end();
    }
  });

try {
  await program.parseAsync();
} catch (err) {
  if (err instanceof HumanActionError) console.error(err.message);
  else if (err instanceof ZodError)
    console.error(err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n'));
  else throw err;
  process.exitCode = 1;
}
