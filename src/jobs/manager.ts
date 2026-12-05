import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { Config } from '../config.ts';
import type { EventType, Job, JobError, JobRequest, JobStatus, Stage } from '../contract.ts';
import type { Store } from './store.ts';
import { silent, type Log } from '../log.ts';

const WORKER = fileURLToPath(new URL('../pipeline/worker.ts', import.meta.url));
const MAX_EVENTS = 500;
const KILL_GRACE_MS = 3000;

export class QueueFullError extends Error {}

export function createManager(config: Config, store: Store, workerPath = WORKER, log: Log = silent) {
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  const queue: string[] = [];
  const running = new Map<string, { child: ChildProcess; end: (status: JobStatus, error: JobError | null) => void; done: Promise<void> }>();
  let closed = false;
  store.recover();

  const publish = (id: string, type: EventType, payload: Record<string, unknown>) => bus.emit(id, store.addEvent(id, type, payload));
  const settle = (id: string, status: JobStatus, error: JobError | null) => {
    store.finish(id, status, error);
    const job = store.get(id)!;
    log('job_finished', { id, status, code: error?.code ?? null, ms: job.startedAt ? Date.parse(job.finishedAt!) - Date.parse(job.startedAt) : null });
    publish(id, 'status', { status, ...(error ? { error } : {}) });
  };

  function killTree(child: ChildProcess) {
    if (child.pid === undefined) return;
    try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  }

  function start(id: string) {
    const job = store.get(id)!;
    // Only these variables reach the job process, so server secrets are not inherited.
    const env: NodeJS.ProcessEnv = { OCR_THREADS: '2' };
    for (const key of ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'SYSTEMROOT', 'PLAYWRIGHT_BROWSERS_PATH', 'LANG']) if (process.env[key]) env[key] = process.env[key];
    const child = spawn(process.execPath, ['--max-old-space-size=512', '--disable-warning=ExperimentalWarning', workerPath], { env, detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let outcome: { status: JobStatus; error: JobError | null } | null = null;
    let events = 0;
    let finished: () => void = () => {};
    const done = new Promise<void>((resolve) => { finished = resolve; });
    const end = (status: JobStatus, error: JobError | null) => { if (outcome) return; outcome = { status, error }; killTree(child); };
    const timer = setTimeout(() => end('timed_out', { code: 'job_timeout', message: `the job exceeded ${config.jobTimeoutMs} ms` }), config.jobTimeoutMs);
    let grace: NodeJS.Timeout | undefined;
    running.set(id, { child, end, done });
    store.setRunning(id);
    publish(id, 'status', { status: 'running' });

    child.on('message', (message: any) => {
      if (outcome) return;
      if (message.kind === 'event') {
        if (message.type === 'stage') store.setStage(id, message.payload.stage as Stage);
        if (events++ < MAX_EVENTS || message.type === 'stage') publish(id, message.type, message.payload);
        return;
      }
      outcome = message.kind === 'done' ? { status: 'completed', error: null } : { status: 'failed', error: { code: message.code, message: message.message } };
      grace = setTimeout(() => killTree(child), KILL_GRACE_MS);
    });
    const exit = () => {
      if (!running.delete(id)) return;
      clearTimeout(timer); clearTimeout(grace);
      killTree(child); // anything the job left behind
      const result = outcome ?? { status: 'failed' as const, error: { code: 'worker_crashed', message: 'the job process ended unexpectedly' } };
      settle(id, result.status, result.error);
      finished();
      pump();
    };
    child.on('exit', exit);
    child.on('error', exit);
    child.send({ jobId: id, request: job.request, jobDir: store.dir(id), python: config.python, maxInteractions: config.maxInteractions, explorationBudgetMs: config.explorationBudgetMs, testAllowOrigins: config.testAllowOrigins, testRpcEndpoint: config.testRpcEndpoint });
  }

  function pump() { while (!closed && running.size < config.maxConcurrent && queue.length) start(queue.shift()!); }

  return {
    bus,
    submit(request: JobRequest): Job {
      if (closed || (running.size >= config.maxConcurrent && queue.length >= config.maxQueued)) throw new QueueFullError('too many jobs');
      const job = store.create(request);
      publish(job.id, 'status', { status: 'queued' });
      queue.push(job.id);
      log('job_submitted', { id: job.id, host: new URL(request.url).host });
      pump();
      return store.get(job.id)!;
    },
    cancel(id: string): boolean {
      const index = queue.indexOf(id);
      if (index >= 0) { queue.splice(index, 1); settle(id, 'cancelled', null); return true; }
      const entry = running.get(id);
      if (!entry) return false;
      entry.end('cancelled', null);
      return true;
    },
    async close() {
      closed = true;
      // The user did not cancel these: say why they ended.
      const stopped: JobError = { code: 'server_restarted', message: 'the server stopped before the job finished' };
      for (const id of queue.splice(0)) settle(id, 'failed', stopped);
      const active = [...running.values()];
      for (const entry of active) entry.end('failed', stopped);
      await Promise.all(active.map((entry) => entry.done));
    },
  };
}
export type Manager = ReturnType<typeof createManager>;
