import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const DEMO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  python: string;
  allowedOrigin: string | null;
  /** The https origin users reach the service on; required to listen beyond loopback. */
  publicOrigin: string | null;
  authUser: string;
  authPassword: string | null;
  /** Trust the last X-Forwarded-For entry (only behind a reverse proxy that sets it). */
  trustProxy: boolean;
  requestsPerMinute: number;
  jobsPerTenMinutes: number;
  /** Recorded runs imported at start-up as clearly labelled backups. */
  demoPackDir: string | null;
  /** Built frontend to serve; null serves the API only. */
  webDir: string | null;
  jobTimeoutMs: number;
  maxQueued: number;
  maxConcurrent: number;
  maxStoredJobs: number;
  maxInteractions: number;
  explorationBudgetMs: number;
  /** Test-only, set programmatically. Never read from the environment or a request. */
  testAllowOrigins: string[];
  testRpcEndpoint: string | null;
}

const int = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(value ?? fallback);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

function defaultPython(): string {
  const local = process.platform === 'win32' ? join(DEMO_ROOT, '.venv', 'Scripts', 'python.exe') : join(DEMO_ROOT, '.venv', 'bin', 'python');
  return existsSync(local) ? local : 'python3';
}

export function loadConfig(overrides: Partial<Config> = {}, env: NodeJS.ProcessEnv = process.env): Config {
  const config: Config = {
    host: env.DEMO_HOST ?? '127.0.0.1',
    publicOrigin: env.DEMO_PUBLIC_ORIGIN ? new URL(env.DEMO_PUBLIC_ORIGIN).origin : null,
    authUser: env.DEMO_AUTH_USER || 'demonstra',
    // Private mode only: refused below unless the public origin is plain-http loopback.
    authPassword: env.DEMO_NO_AUTH === '1' || env.DEMO_OPEN_ACCESS === '1' ? null : env.DEMO_AUTH_PASSWORD || null,
    trustProxy: env.DEMO_TRUST_PROXY === '1',
    requestsPerMinute: int(env.DEMO_REQUESTS_PER_MINUTE, 600, 10, 100_000),
    jobsPerTenMinutes: int(env.DEMO_JOBS_PER_10_MINUTES, 10, 1, 1000),
    demoPackDir: env.DEMO_PACK_DIR ?? (existsSync(join(DEMO_ROOT, 'demo-pack')) ? join(DEMO_ROOT, 'demo-pack') : null),
    port: int(env.DEMO_PORT, 8787, 0, 65535),
    dataDir: env.DEMO_DATA_DIR ?? join(DEMO_ROOT, 'data'),
    python: env.DEMO_PYTHON ?? defaultPython(),
    allowedOrigin: env.DEMO_ALLOWED_ORIGIN ?? null,
    webDir: existsSync(join(DEMO_ROOT, 'web', 'dist', 'index.html')) ? join(DEMO_ROOT, 'web', 'dist') : null,
    jobTimeoutMs: int(env.DEMO_JOB_TIMEOUT_MS, 240_000, 10_000, 600_000),
    maxQueued: int(env.DEMO_MAX_QUEUED, 5, 0, 50),
    maxConcurrent: int(env.DEMO_MAX_CONCURRENT, 1, 1, 2),
    maxStoredJobs: int(env.DEMO_MAX_STORED_JOBS, 50, 1, 500),
    maxInteractions: int(env.DEMO_MAX_INTERACTIONS, 12, 0, 40),
    explorationBudgetMs: int(env.DEMO_EXPLORATION_BUDGET_MS, 90_000, 1_000, 300_000),
    testAllowOrigins: [],
    testRpcEndpoint: null,
    ...overrides,
  };
  if (config.authPassword !== null && config.authPassword.length < 16) throw new Error('DEMO_AUTH_PASSWORD must have at least 16 characters');
  if (!['127.0.0.1', '::1'].includes(config.host)) {
    const tunnelOnly = env.DEMO_NO_AUTH === '1' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(config.publicOrigin ?? '');
    // Owner's explicit choice to let anyone use a temporary demo. Address, egress, queue and rate limits still apply.
    const openDemo = env.DEMO_OPEN_ACCESS === '1';
    if ((!config.authPassword && !tunnelOnly && !openDemo) || !config.publicOrigin) throw new Error('refusing to bind a non-loopback host without DEMO_AUTH_PASSWORD and DEMO_PUBLIC_ORIGIN');
    const origin = new URL(config.publicOrigin);
    if (origin.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('DEMO_PUBLIC_ORIGIN must use https');
    if (config.testAllowOrigins.length || config.testRpcEndpoint) throw new Error('test overrides are not allowed on a non-loopback host');
  }
  return config;
}
