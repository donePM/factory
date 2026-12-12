/** Variables any subprocess the worker starts in a worktree may see (decision 3). */
const BASE = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'TZ',
  'COMPOSER_HOME',
  'npm_config_cache',
];
/** Only the coding agent gets its own auth on top. Never DATABASE_URL or push credentials. */
const AGENT_AUTH = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];

export function sandboxEnv(
  opts: { agentAuth: boolean },
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const names = opts.agentAuth ? [...BASE, ...AGENT_AUTH] : BASE;
  // The system gitconfig (Xcode CLT) names the keychain credential helper: no stored token for git here.
  const env: Record<string, string> = { CI: '1', GIT_CONFIG_NOSYSTEM: '1' };
  for (const name of names) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
