import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { InputError, parseJobRequest, TERMINAL, type JobEvent } from './contract.ts';
import { createStore } from './jobs/store.ts';
import { createManager, QueueFullError } from './jobs/manager.ts';
import { BlockedTargetError, validateTargetUrl } from './security/address.ts';
import { serveWeb } from './web.ts';
import { checkBasic, createLimiter } from './access.ts';
import { silent, type Log } from './log.ts';
import { redact } from './security/redact.mjs';

const ID = /^[0-9a-f-]{36}$/;
const IMAGE = /^step-\d{3}\.png$/;

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const MAX_STREAMS = 20;

export function buildServer(config: Config, options: { workerPath?: string; log?: Log } = {}) {
  const log = options.log ?? silent;
  const store = createStore(config.dataDir, config.maxStoredJobs);
  if (config.demoPackDir) log('demo_packs_imported', { count: store.importPacks(config.demoPackDir) });
  const manager = createManager(config, store, options.workerPath, log);
  const requests = createLimiter(config.requestsPerMinute, 60_000);
  const failures = createLimiter(10, 600_000);
  const submissions = createLimiter(config.jobsPerTenMinutes, 600_000);
  const publicHost = config.publicOrigin ? new URL(config.publicOrigin).host : null;
  let streams = 0;
  const client = (request: FastifyRequest) => (config.trustProxy ? String(request.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() : '') || request.ip;
  const app = Fastify({ bodyLimit: 8 * 1024, forceCloseConnections: true });
  const fail = (reply: FastifyReply, status: number, code: string, message: string) => reply.code(status).send({ error: { code, message } });

  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host ?? '';
    const loopback = LOOPBACK_HOST.test(host);
    reply.header('x-content-type-options', 'nosniff').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').header('x-frame-options', 'DENY');
    // Host check stops DNS rebinding; Origin and Sec-Fetch-Site checks stop cross-site browser requests.
    if (!loopback && host !== publicHost) return fail(reply, 403, 'host_not_allowed', 'unexpected Host header');
    const health = request.url === '/api/v1/health';
    if (health) return;

    const who = client(request);
    if (requests.hit(who)) { log('rate_limited', { who, kind: 'requests' }); reply.header('retry-after', requests.retryAfterSeconds(who)); return fail(reply, 429, 'rate_limited', 'too many requests'); }

    const origin = request.headers.origin;
    const allowed = [config.allowedOrigin, config.publicOrigin, loopback ? `http://${host}` : null];
    if (origin && !allowed.includes(origin)) return fail(reply, 403, 'origin_not_allowed', 'this origin may not call the API');
    if (origin) reply.header('access-control-allow-origin', origin).header('vary', 'origin');
    if (request.method === 'OPTIONS') return reply.header('access-control-allow-methods', 'GET,POST').header('access-control-allow-headers', 'content-type,last-event-id').code(204).send();
    const site = request.headers['sec-fetch-site'];
    if (request.method === 'POST' && site && site !== 'same-origin' && site !== 'none' && origin !== config.allowedOrigin) return fail(reply, 403, 'origin_not_allowed', 'cross-site requests are refused');

    if (config.authPassword) {
      if (failures.blocked(who)) { reply.header('retry-after', failures.retryAfterSeconds(who)); return fail(reply, 429, 'rate_limited', 'too many failed sign-in attempts'); }
      if (!checkBasic(request.headers.authorization, config.authUser, config.authPassword)) {
        if (request.headers.authorization) { failures.hit(who); log('auth_failed', { who }); }
        reply.header('www-authenticate', 'Basic realm="Demonstra", charset="UTF-8"');
        return fail(reply, 401, 'authentication_required', 'sign in to use Demonstra');
      }
    }
    if (request.method === 'POST' && request.headers['content-length'] !== '0' && request.headers['content-length'] !== undefined && !String(request.headers['content-type']).startsWith('application/json')) return fail(reply, 415, 'json_required', 'send application/json');
  });
  app.setErrorHandler((error: any, _request, reply) => {
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    if (status === 500) console.error(redact(error));
    return fail(reply, status, status === 500 ? 'internal_error' : 'bad_request', status === 500 ? 'unexpected error' : 'the request could not be read');
  });

  const find = (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const job = ID.test(id) ? store.get(id) : null;
    if (!job) fail(reply, 404, 'job_not_found', 'no such job');
    return job;
  };

  app.get('/api/v1/health', async () => ({ ok: store.healthy() }));
  app.get('/api/v1/recorded', async () => redact({ jobs: store.recorded() }));
  app.post('/api/v1/jobs', async (request, reply) => {
    try {
      const body = parseJobRequest(request.body);
      await validateTargetUrl(body.url, { allowOrigins: config.testAllowOrigins });
      if (submissions.hit('jobs')) { reply.header('retry-after', submissions.retryAfterSeconds('jobs')); return fail(reply, 429, 'rate_limited', 'the analysis limit for this period is reached'); }
      return reply.code(202).send(redact(manager.submit(body)));
    } catch (error) {
      if (error instanceof InputError) return fail(reply, 400, 'invalid_input', error.message);
      if (error instanceof BlockedTargetError) return fail(reply, 400, error.code, error.message);
      if (error instanceof QueueFullError) return fail(reply, 429, 'queue_full', 'too many jobs are waiting');
      throw error;
    }
  });
  app.get('/api/v1/jobs', async () => redact({ jobs: store.list() }));
  app.get('/api/v1/jobs/:id', async (request, reply) => { const job = find(request, reply); return job ? redact(job) : reply; });
  app.post('/api/v1/jobs/:id/cancel', async (request, reply) => {
    const job = find(request, reply);
    if (!job) return reply;
    if (!manager.cancel(job.id)) return fail(reply, 409, 'job_not_active', `the job is ${job.status}`);
    return reply.code(202).send({ id: job.id, cancelling: true });
  });
  app.get('/api/v1/jobs/:id/report', async (request, reply) => {
    const job = find(request, reply);
    if (!job) return reply;
    if (job.status !== 'completed') return fail(reply, 409, 'report_not_available', `the job is ${job.status}`);
    return reply.type('application/json').send(await readFile(join(store.dir(job.id), 'report.json')));
  });
  app.get('/api/v1/jobs/:id/replay', async (request, reply) => {
    const job = find(request, reply);
    if (!job) return reply;
    const file = join(store.dir(job.id), 'replay', 'replay.json');
    if (job.status !== 'completed' || !existsSync(file)) return fail(reply, 409, 'replay_not_available', 'no replay for this job');
    return reply.type('application/json').send(await readFile(file));
  });
  app.get('/api/v1/jobs/:id/replay/:image', async (request, reply) => {
    const job = find(request, reply);
    if (!job) return reply;
    const { image } = request.params as { image: string };
    const file = join(store.dir(job.id), 'replay', IMAGE.test(image) ? image : '_');
    if (!IMAGE.test(image) || !existsSync(file)) return fail(reply, 404, 'image_not_found', 'no such image');
    return reply.type('image/png').send(createReadStream(file));
  });
  app.get('/api/v1/jobs/:id/evidence/:image', async (request, reply) => {
    const job = find(request, reply);
    if (!job) return reply;
    const { image } = request.params as { image: string };
    const name = /^evidence-\d{3}\.png$/.test(image) ? image : null;
    const file = name && join(store.dir(job.id), 'evidence', name);
    if (job.status !== 'completed' || !file || !existsSync(file)) return fail(reply, 404, 'image_not_found', 'no such image');
    return reply.type('image/png').send(createReadStream(file));
  });
  app.get('/api/v1/jobs/:id/live', async (request, reply) => {
    const job = find(request, reply);
    if (!job) return reply;
    const bytes = job.status === 'running' ? await readFile(join(store.dir(job.id), 'live.jpg')).catch(() => null) : null;
    if (!bytes) return fail(reply, 404, 'image_not_found', 'no live preview');
    return reply.header('cache-control', 'no-store').type('image/jpeg').send(bytes);
  });
  app.get('/api/v1/jobs/:id/events', async (request, reply) => {
    const job = find(request, reply);
    if (!job) return reply;
    const last = Number(request.headers['last-event-id'] ?? (request.query as { after?: string }).after ?? 0);
    if (streams >= MAX_STREAMS) return fail(reply, 429, 'rate_limited', 'too many open event streams');
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...(request.headers.origin ? { 'access-control-allow-origin': request.headers.origin } : {}) });
    let sent = Number.isSafeInteger(last) && last > 0 ? last : 0;
    let heartbeat: NodeJS.Timeout | undefined;
    streams += 1;
    let open = true;
    const close = () => { if (open) { open = false; streams -= 1; } clearInterval(heartbeat); manager.bus.off(job.id, write); res.end(); };
    function write(event: JobEvent) {
      if (event.seq <= sent) return;
      sent = event.seq;
      res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'status' && TERMINAL.has(event.payload.status as never)) close();
    }
    manager.bus.on(job.id, write);
    res.on('close', close);
    for (const event of store.events(job.id, sent)) write(redact(event));
    if (res.writableEnded) return reply;
    if (TERMINAL.has(store.get(job.id)!.status)) { close(); return reply; }
    heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    return reply;
  });

  if (config.webDir) serveWeb(app, config.webDir);

  app.addHook('onClose', async () => { await manager.close(); store.close(); });
  return { app, store, manager };
}
