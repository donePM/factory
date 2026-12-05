import { hostname } from 'node:os';
import { z } from 'zod';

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
};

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
  };
}

export function databaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return z.string().min(1, 'DATABASE_URL is not set').parse(env.DATABASE_URL);
}
