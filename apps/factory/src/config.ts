import { homedir, hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Seatbelt } from './runner/seatbelt.ts';

export const EXECUTION_TARGETS = ['local', 'hybrid', 'cloud', 'macos'] as const;
export type ExecutionTarget = (typeof EXECUTION_TARGETS)[number];

const seconds = (fallback: number) => z.coerce.number().positive().default(fallback);

const WorkerEnvSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    FACTORY_DATA_DIR: z.string().startsWith('/', 'FACTORY_DATA_DIR must be an absolute path'),
    WORKER_ID: z.string().min(1).optional(),
    FACTORY_RUNNER: z.enum(['claude-code', 'fake']).default('claude-code'),
    FACTORY_MODEL: z.string().min(1).optional(),
    POLL_INTERVAL_SECONDS: seconds(5),
    LEASE_DURATION_SECONDS: seconds(600),
    HEARTBEAT_SECONDS: seconds(90),
    AGENT_TIMEOUT_SECONDS: seconds(1800),
    CLAUDE_CODE_OAUTH_TOKEN: z.string().optional(),
    ANTHROPIC_API_KEY: z.string().optional(),
    // Ingest and egress credentials: read by the worker only, never passed to the agent or projects.
    GITHUB_TOKEN: z.string().optional(),
    GITHUB_APP_ID: z.string().regex(/^\d+$/, 'GITHUB_APP_ID is the numeric App ID').optional(),
    GITHUB_APP_PRIVATE_KEY_PATH: z
      .string()
      .startsWith('/', 'GITHUB_APP_PRIVATE_KEY_PATH must be an absolute path')
      .optional(),
    JIRA_BASE_URL: z.url().optional(),
    JIRA_EMAIL: z.string().optional(),
    JIRA_API_TOKEN: z.string().optional(),
    INGEST_INTERVAL_SECONDS: seconds(60),
    // Which projects this worker claims (doc 10 §3, doc 11): the container takes local and hybrid, the Mac host macos.
    WORKER_EXECUTION_TARGETS: z
      .string()
      .default('local,hybrid')
      .transform((v) => v.split(',').map((t) => t.trim()))
      .pipe(z.array(z.enum(EXECUTION_TARGETS)).min(1)),
    // doc 11 §2: on the Mac host the container is gone, Seatbelt isolates the agent and the commands.
    WORKER_SANDBOX: z.enum(['none', 'seatbelt']).default('none'),
    HOME: z.string().startsWith('/').optional(),
  })
  .refine((e) => !e.WORKER_EXECUTION_TARGETS.includes('macos') || e.WORKER_SANDBOX === 'seatbelt', {
    message: 'WORKER_EXECUTION_TARGETS=macos needs WORKER_SANDBOX=seatbelt',
  })
  .refine((e) => !e.GITHUB_APP_ID === !e.GITHUB_APP_PRIVATE_KEY_PATH, {
    message: 'GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_PATH go together',
  })
  .refine((e) => !e.JIRA_BASE_URL || (e.JIRA_EMAIL && e.JIRA_API_TOKEN), {
    message: 'JIRA_BASE_URL needs JIRA_EMAIL and JIRA_API_TOKEN',
  })
  .refine((e) => e.FACTORY_RUNNER === 'fake' || e.CLAUDE_CODE_OAUTH_TOKEN || e.ANTHROPIC_API_KEY, {
    message:
      'FACTORY_RUNNER=claude-code needs CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY',
  });

export type WorkerConfig = {
  databaseUrl: string;
  dataDir: string;
  workerId: string;
  runner: 'claude-code' | 'fake';
  model: string | undefined;
  pollSeconds: number;
  leaseSeconds: number;
  heartbeatSeconds: number;
  agentTimeoutSeconds: number;
  /** Wait before retrying a package that is blocked by scope overlap or a held branch lock. */
  waitSeconds: number;
  githubToken: string | undefined;
  /** Takes precedence over githubToken: PRs come from the App's bot (doc 08). */
  githubApp: { appId: string; privateKeyPath: string } | undefined;
  jira: { baseUrl: string; email: string; apiToken: string } | undefined;
  ingestSeconds: number;
  executionTargets: ExecutionTarget[];
  sandbox: Seatbelt | undefined;
};

// The factory checkout holds .env; the sandbox must not read it.
const FACTORY_ROOT = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '');

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  // Compose passes unset optional variables (`WORKER_ID: ${WORKER_ID:-}`) as empty strings.
  const e = WorkerEnvSchema.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  return {
    databaseUrl: e.DATABASE_URL,
    dataDir: e.FACTORY_DATA_DIR,
    workerId: e.WORKER_ID ?? `${hostname()}-${process.pid}`,
    runner: e.FACTORY_RUNNER,
    model: e.FACTORY_MODEL,
    pollSeconds: e.POLL_INTERVAL_SECONDS,
    leaseSeconds: e.LEASE_DURATION_SECONDS,
    heartbeatSeconds: e.HEARTBEAT_SECONDS,
    agentTimeoutSeconds: e.AGENT_TIMEOUT_SECONDS,
    waitSeconds: 15,
    githubToken: e.GITHUB_TOKEN,
    githubApp:
      e.GITHUB_APP_ID && e.GITHUB_APP_PRIVATE_KEY_PATH
        ? { appId: e.GITHUB_APP_ID, privateKeyPath: e.GITHUB_APP_PRIVATE_KEY_PATH }
        : undefined,
    jira:
      e.JIRA_BASE_URL && e.JIRA_EMAIL && e.JIRA_API_TOKEN
        ? { baseUrl: e.JIRA_BASE_URL.replace(/\/+$/, ''), email: e.JIRA_EMAIL, apiToken: e.JIRA_API_TOKEN }
        : undefined,
    ingestSeconds: e.INGEST_INTERVAL_SECONDS,
    executionTargets: e.WORKER_EXECUTION_TARGETS,
    sandbox:
      e.WORKER_SANDBOX === 'seatbelt'
        ? seatbelt(e.HOME ?? homedir(), e.GITHUB_APP_PRIVATE_KEY_PATH, e.FACTORY_DATA_DIR)
        : undefined,
  };
}

function seatbelt(home: string, keyPath: string | undefined, dataDir: string): Seatbelt {
  const secrets = [
    ...['.ssh', '.aws', '.gnupg', '.config', '.netrc', '.docker', 'Library/Keychains', '.kube'],
    ...[
      '.npmrc',
      '.yarnrc.yml',
      '.pypirc',
      '.git-credentials',
      '.gem/credentials',
      '.cargo/credentials.toml',
    ],
    ...['.claude', '.claude.json', '.zsh_history', '.bash_history'],
  ];
  return {
    home,
    denyRead: [...secrets.map((s) => `${home}/${s}`), FACTORY_ROOT, ...(keyPath ? [keyPath] : [])],
    dataDir,
  };
}

export function databaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return z.string().min(1, 'DATABASE_URL is not set').parse(env.DATABASE_URL);
}
