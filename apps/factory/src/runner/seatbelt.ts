import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Host sandbox of the macOS worker (doc 11 §2): resolved absolute paths only. */
export type Seatbelt = { home: string; denyRead: string[]; dataDir?: string };

// The data dir holds every project's repo, worktrees and logs: a command reads only its own worktree and
// the bare repo git needs for it (layout of worker/paths.ts: worktrees/<slug>/pkg-x, repos/<slug>.git).
const dataDirRules = (dataDir: string, worktree: string) => {
  const own = [worktree, join(dataDir, 'repos', `${basename(dirname(worktree))}.git`)];
  // Listing the worktree's parents (names only) keeps getcwd working for the build tools.
  const parents: string[] = [];
  for (let d = dirname(worktree); d.startsWith(dataDir); d = dirname(d)) parents.push(d);
  return [
    `(deny file-read-data (subpath ${q(dataDir)}))`,
    `(allow file-read-data ${subpaths(own)} ${parents.map((d) => `(literal ${q(d)})`).join(' ')})`,
  ];
};

// Toolchain caches outside the worktree that SwiftPM, clang and npm write to.
const caches = (home: string) => [
  `${home}/Library/Caches`,
  `${home}/Library/org.swift.swiftpm`,
  `${home}/Library/Developer`,
  `${home}/.cache`,
  `${home}/.npm`,
];

// Temp dirs: Foundation's atomic writes (the Swift build service) go through /private/var/folders.
const scratch = ['/private/tmp', '/private/var/folders'];

// Seatbelt matches the socket's resolved path: /var/run/docker.sock links to Docker Desktop or OrbStack.
const dockerSockets = (home: string) => {
  const host = process.env.DOCKER_HOST?.startsWith('unix://') ? [process.env.DOCKER_HOST.slice(7)] : [];
  const paths = [
    ...host,
    '/var/run/docker.sock',
    `${home}/.docker/run/docker.sock`,
    `${home}/.orbstack/run/docker.sock`,
    `${home}/.colima/default/docker.sock`,
    `${home}/.rd/docker.sock`,
  ];
  return [...new Set(paths.flatMap((p) => [p, resolved(p)]))];
};
const resolved = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

// Other sockets that hand out a host: the launchd SSH agent, 1Password and Secretive (Group Containers),
// VM managers. Agents under the secret paths (gpg-agent in ~/.gnupg) are covered via denyRead below.
const socketDirs = (box: Seatbelt) => [
  `${box.home}/.orbstack`,
  `${box.home}/.colima`,
  `${box.home}/.lima`,
  `${box.home}/.docker`,
  `${box.home}/.local/share/containers`,
  `${box.home}/Library/Containers/com.docker.docker`,
  `${box.home}/Library/Group Containers`,
  ...box.denyRead,
];
const launchdSockets = '(remote unix-socket (regex #"^/private/var/run/com\\.apple\\.launchd\\."))';

const q = (p: string) => `"${p.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const subpaths = (ps: string[]) => ps.map((p) => `(subpath ${q(p)})`).join(' ');

/**
 * SBPL profile for the verify commands: everything stays readable except the secrets, writes go only
 * to the worktree, temp and caches, and the network is open only when asked (the setup step).
 * shortcut: Mach services and local sockets stay open (doc 11 Nr. 14), tighten when a project abuses them.
 */
export function seatbeltProfile(box: Seatbelt, worktree: string, network: boolean): string {
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write* (subpath "/"))',
    `(allow file-write* ${subpaths([worktree, ...scratch, '/dev', ...caches(box.home)])})`,
    // file-read-data, not file-read*: path metadata must stay visible, or getcwd breaks.
    ...(box.dataDir ? dataDirRules(resolved(box.dataDir), worktree) : []),
    box.denyRead.length ? `(deny file-read-data ${subpaths(box.denyRead)})` : '',
    // With the network on (setup), local services stay closed: Postgres, the UI, other dev servers.
    network ? '(deny network-outbound (remote ip "localhost:*"))' : '(deny network-outbound (remote ip))',
    // The Docker socket is a way out of any sandbox (`docker run -v /:/h`); reading it is not, connecting is.
    `(deny network-outbound ${dockerSockets(box.home)
      .map((p) => `(remote unix-socket (path-literal ${q(p)}))`)
      .join(' ')} ${socketDirs(box)
      .map((p) => `(remote unix-socket (subpath ${q(resolved(p))}))`)
      .join(' ')} ${launchdSockets})`,
    // The worktree's .git file points git at its repo: a rewritten one would run the worker's next git call
    // (with the push token) against a config the command chose.
    `(deny file-write* (subpath ${q(`${worktree}/.git`)}))`,
  ].join('\n');
}

/** `--settings` for the coder: Claude Code's own Seatbelt for Bash, permission rules for its Read/Edit tools. */
export function claudeSandboxSettings(box: Seatbelt, worktree: string): string {
  const git = `${worktree}/.git`;
  return JSON.stringify({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: { denyRead: box.denyRead, allowWrite: [...scratch, ...caches(box.home)], denyWrite: [git] },
    },
    // `/**` matches below a path only: a secret file (the app key) needs its own rule.
    // Edit/Write/WebFetch run outside the Bash sandbox: writes only in the worktree, no web tools to leak with.
    permissions: {
      blockWritesOutsideWorkingDirectories: true,
      deny: [
        'WebFetch',
        'WebSearch',
        ...box.denyRead.flatMap((p) => ['Read', 'Edit'].flatMap((t) => [`${t}(/${p})`, `${t}(/${p}/**)`])),
        `Edit(/${git})`,
        `Edit(/${git}/**)`,
      ],
    },
  });
}
