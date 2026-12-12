/** Host sandbox of the macOS worker (doc 11 §2): resolved absolute paths only. */
export type Seatbelt = { home: string; denyRead: string[] };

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
    box.denyRead.length ? `(deny file-read-data ${subpaths(box.denyRead)})` : '',
    network ? '' : '(deny network-outbound (remote ip))',
  ].join('\n');
}

/** `--settings` for the coder: Claude Code's own Seatbelt for Bash, permission rules for its Read/Edit tools. */
export function claudeSandboxSettings(box: Seatbelt): string {
  return JSON.stringify({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: { denyRead: box.denyRead, allowWrite: [...scratch, ...caches(box.home)] },
    },
    permissions: { deny: box.denyRead.flatMap((p) => [`Read(/${p}/**)`, `Edit(/${p}/**)`]) },
  });
}
