import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { execa } from 'execa';
import type pg from 'pg';
import { EXECUTION_TARGETS, type ExecutionTarget } from '../config.ts';
import { HumanActionError } from '../db/packages.ts';
import { findProject, insertProject } from '../db/projects.ts';
import { createManualItem } from '../db/work-items.ts';
import { git } from '../git/exec.ts';
import { sandboxEnv } from '../runner/env.ts';
import { prdItems } from './prd.ts';
import { CLT, SDK, SWIFT_GITIGNORE, swiftCommands, swiftPolicy, swiftSkeleton } from './swift.ts';

/** id names the question (tests answer by id); the answer is the default when the user just hits enter. */
export type Ask = (id: string, question: string, def: string) => Promise<string>;
export type InitDeps = { ask: Ask; log: (msg: string) => void };

const yes = (a: string) => /^(j|ja|y|yes)$/i.test(a.trim());
const SKIP = new Set(['.git', 'node_modules', '.build', '.swiftpm', 'DerivedData']);

async function files(dir: string, depth = 3): Promise<string[]> {
  if (depth < 0) return [];
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(p, depth - 1)));
    else out.push(p);
  }
  return out.sort();
}

/**
 * `factory project init <dir>`: turns a folder with a PRD and mockups into a factory project. Every
 * step asks first and offers the recommended answer; steps that are already done are skipped.
 */
export async function initProject(pool: pg.Pool, dir: string, { ask, log }: InitDeps): Promise<void> {
  if (!existsSync(dir)) throw new HumanActionError(`${dir} does not exist`);
  const all = await files(dir);

  // 1. PRD: the last markdown file (by name) that has phases is usually the current version.
  const md = all.filter((f) => f.endsWith('.md'));
  const withPhases: string[] = [];
  for (const f of md) if (prdItems(await readFile(f, 'utf8')).length) withPhases.push(f);
  if (!withPhases.length) {
    throw new HumanActionError(
      'no PRD with phases found: the factory needs H2 headings like "## Phase 0: …" or "## v1: …"',
    );
  }
  log(withPhases.map((f, i) => `  ${i + 1}) ${relative(dir, f)}`).join('\n'));
  const pick = await ask('prd', 'PRD (Nummer)', String(withPhases.length));
  const prdPath = withPhases[Number(pick) - 1];
  if (!prdPath) throw new HumanActionError(`no PRD number ${pick}`);
  const prdText = await readFile(prdPath, 'utf8');

  // 2. Name, slug, stack
  const name = await ask(
    'name',
    'Projektname',
    basename(dir).replace(/^./, (c) => c.toUpperCase()),
  );
  const slug = await ask(
    'slug',
    'Slug (Kurzname in der Factory)',
    name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  );
  if (await findProject(pool, slug)) {
    throw new HumanActionError(
      `project ${slug} ist schon eingerichtet; Items mit \`factory item add\` ergänzen`,
    );
  }
  const looksSwift = existsSync(join(dir, 'Package.swift')) || /\bSwift(UI)?\b|\bmacOS\b/.test(prdText);
  const stack = await ask(
    'stack',
    'Stack: swift (SwiftUI-App für macOS) oder andere',
    looksSwift ? 'swift' : 'andere',
  );
  const isSwift = stack === 'swift';

  // 3. Toolchain: Command Line Tools and the 26.5 SDK, Xcode is not needed (doc 11 §3).
  if (isSwift && !(existsSync(CLT) && existsSync(SDK))) {
    log(
      `! ${existsSync(CLT) ? SDK : CLT} fehlt. Installieren: xcode-select --install (Command Line Tools mit macOS-26.5-SDK).`,
    );
    if (!yes(await ask('toolchain', 'Trotzdem weiter?', 'n'))) return;
  }

  // 4. git and skeleton
  if (!existsSync(join(dir, '.git')) && yes(await ask('git', 'git-Repo anlegen?', 'j'))) {
    await git(dir, ['init', '-q', '-b', 'main']);
  }
  if (
    isSwift &&
    !existsSync(join(dir, 'Package.swift')) &&
    yes(
      await ask(
        'skeleton',
        'Swift-Grundgerüst anlegen (Package.swift, Core, App, Tests, scripts/test.sh, CLAUDE.md)?',
        'j',
      ),
    )
  ) {
    for (const [path, content] of Object.entries(swiftSkeleton(name))) {
      const p = join(dir, path);
      if (existsSync(p)) continue;
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, content);
    }
    await chmod(join(dir, 'scripts', 'test.sh'), 0o755);
    const ignore = join(dir, '.gitignore');
    const have = existsSync(ignore) ? (await readFile(ignore, 'utf8')).split('\n') : [];
    const add = SWIFT_GITIGNORE.filter((l) => !have.includes(l));
    if (add.length)
      await appendFile(ignore, `${have.length && have.at(-1) !== '' ? '\n' : ''}${add.join('\n')}\n`);
    if (yes(await ask('verify', 'Grundgerüst jetzt testen (scripts/test.sh, etwa 1 Minute)?', 'j'))) {
      // An existing test.sh is the repo's code, not ours: no secrets from .env for it.
      const res = await execa(join(dir, 'scripts', 'test.sh'), [], {
        cwd: dir,
        reject: false,
        all: true,
        env: sandboxEnv({ agentAuth: false }),
        extendEnv: false,
      });
      log(res.all ?? '');
      if (res.exitCode !== 0) throw new HumanActionError('scripts/test.sh failed, see above');
    }
  }
  if (
    (await git(dir, ['status', '--porcelain'])).stdout &&
    yes(await ask('commit', 'Alles committen (chore: Factory-Setup)?', 'j'))
  ) {
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-q', '-m', 'chore: Factory-Setup']);
  }
  const branch = (await git(dir, ['branch', '--show-current'])).stdout || 'main';

  // 5. Remote: the worker clones and pushes there.
  let repoUrl = (await git(dir, ['remote', 'get-url', 'origin'], { allowFail: true })).stdout;
  if (!repoUrl) {
    const repo = await ask(
      'remote',
      'GitHub-Repo anlegen (privat, gh repo create); Name, org/name oder - für keins',
      slug,
    );
    if (repo !== '-') {
      // Without the factory's GITHUB_TOKEN from .env: gh then uses the user's own login.
      const { GITHUB_TOKEN: _a, GH_TOKEN: _b, ...env } = process.env;
      const res = await execa(
        'gh',
        ['repo', 'create', repo, '--private', '--source', dir, '--remote', 'origin', '--push'],
        { stdio: 'inherit', env, extendEnv: false, reject: false },
      );
      if (res.failed)
        throw new HumanActionError(`gh repo create ${repo} failed, see above (gh auth status?)`);
      repoUrl = (await git(dir, ['remote', 'get-url', 'origin'])).stdout;
    } else {
      repoUrl = await ask('repo-url', 'Git-URL, die der Worker klont', '');
      if (!repoUrl) throw new HumanActionError('the factory needs a git remote');
    }
  } else if (yes(await ask('push', `${branch} nach origin pushen?`, 'j'))) {
    await git(dir, ['push', '-q', '-u', 'origin', branch]);
  }

  // 6. Project in the factory DB
  const target = (await ask(
    'target',
    `Worker-Ziel (${EXECUTION_TARGETS.join(' | ')})`,
    isSwift ? 'macos' : 'local',
  )) as ExecutionTarget;
  if (!EXECUTION_TARGETS.includes(target)) throw new HumanActionError(`unknown target ${target}`);
  const project = await insertProject(pool, {
    slug,
    name,
    repoUrl,
    defaultBranch: branch,
    commands: isSwift ? swiftCommands : {},
    policy: isSwift ? swiftPolicy : {},
    executionTarget: target,
  });
  log(
    `project ${slug} angelegt (${target})${isSwift ? '' : '; Commands fehlen noch, im Projekt-Editor der UI setzen'}`,
  );

  // 7. One PRD item per phase, each waiting for the one before.
  const items = prdItems(prdText);
  log(items.map((it, i) => `  ${i + 1}) ${it.title}`).join('\n'));
  const sel = await ask('items', 'Welche Items anlegen? alle | 1,3,… | keine', 'alle');
  const chosen =
    sel === 'alle'
      ? items
      : sel === 'keine'
        ? []
        : sel
            .split(',')
            .map((n) => items[Number(n.trim()) - 1])
            .filter((i) => i !== undefined);
  const chain =
    chosen.length > 1 &&
    yes(await ask('chain', 'Nacheinander abarbeiten (jedes wartet auf das vorige)?', 'j'));
  const prdRel = relative(dir, prdPath);
  const mockups = all.filter((f) => /\.(png|jpe?g|gif|webp|svg|pdf)$/i.test(f)).map((f) => relative(dir, f));
  const context = [
    `Quelle: \`${prdRel}\` im Repo. Architektur, Entscheidungen und Non-Goals dort lesen.`,
    ...(mockups.length ? [`Mockups: ${mockups.map((m) => `\`${m}\``).join(', ')}`] : []),
  ].join('\n');
  let prev: string | undefined;
  for (const it of chosen) {
    const { pkg } = await createManualItem(pool, project, {
      title: it.title,
      body: `${it.body}\n\n---\n${context}`,
      scopeHints: [],
      kind: 'prd',
      ...(chain && prev ? { dependsOn: prev } : {}),
    });
    prev = pkg.id;
    log(`  item ${pkg.id.slice(0, 8)} ${it.title}`);
  }
  log(
    `fertig. Nächster Schritt: make up${target === 'macos' ? ' (startet den Host-Worker auf dem Mac)' : ''}`,
  );
}
