import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

const workerPath = fileURLToPath(new URL('./fixtures/idle-worker.mjs', import.meta.url));
const TARGET = 'http://127.0.0.1:9/';

async function server(overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'demonstra-api-'));
  const built = buildServer(loadConfig({ dataDir, testAllowOrigins: ['http://127.0.0.1:9'], maxQueued: 1, ...overrides }), { workerPath });
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    built.app.inject({ method, url, headers: { host: '127.0.0.1:8787', ...headers }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const wait = async (id: string, status: string) => { for (let i = 0; i < 200; i += 1) { if (built.store.get(id)!.status === status) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail(`job did not become ${status}`); };
  return { ...built, call, wait, dataDir, stop: async () => { await built.app.close(); await rm(dataDir, { recursive: true, force: true }); } };
}

test('request validation and browser-facing protections', async () => {
  const s = await server();
  assert.equal((await s.call('GET', '/api/v1/health')).statusCode, 200);
  assert.equal((await s.call('GET', '/api/v1/health', undefined, { host: 'attacker.example' })).statusCode, 403);
  assert.equal((await s.call('POST', '/api/v1/jobs', { url: TARGET }, { origin: 'https://attacker.example' })).statusCode, 403);
  assert.equal((await s.call('POST', '/api/v1/jobs', 'url=x', { 'content-type': 'text/plain' })).statusCode, 415);
  assert.equal((await s.call('POST', '/api/v1/jobs', { url: 'http://169.254.169.254/' })).json().error.code, 'non_public_address');
  assert.equal((await s.call('POST', '/api/v1/jobs', { url: TARGET, rpc: 'x' })).json().error.code, 'invalid_input');
  assert.equal((await s.call('GET', '/api/v1/jobs/../../etc')).statusCode, 404);
  assert.equal((await s.call('GET', '/api/v1/jobs/00000000-0000-0000-0000-000000000000')).statusCode, 404);
  await s.stop();
});

test('queue limit, cancellation and event replay', async () => {
  const s = await server();
  const first = (await s.call('POST', '/api/v1/jobs', { url: TARGET })).json();
  const second = (await s.call('POST', '/api/v1/jobs', { url: TARGET })).json();
  assert.equal(first.status, 'running');
  assert.equal(second.status, 'queued');
  assert.equal((await s.call('POST', '/api/v1/jobs', { url: TARGET })).statusCode, 429);
  assert.equal((await s.call('GET', `/api/v1/jobs/${first.id}/report`)).statusCode, 409);
  assert.equal((await s.call('POST', `/api/v1/jobs/${second.id}/cancel`)).statusCode, 202);
  assert.equal((await s.call('POST', `/api/v1/jobs/${first.id}/cancel`)).statusCode, 202);
  await s.wait(first.id, 'cancelled');
  await s.wait(second.id, 'cancelled');
  assert.equal((await s.call('POST', `/api/v1/jobs/${first.id}/cancel`)).statusCode, 409);
  const stream = await s.call('GET', `/api/v1/jobs/${first.id}/events`);
  assert.match(stream.body, /event: status/);
  assert.match(stream.body, /"status":"cancelled"/);
  const resumed = await s.call('GET', `/api/v1/jobs/${first.id}/events`, undefined, { 'last-event-id': '2' });
  assert.doesNotMatch(resumed.body, /^id: [12]$/m);
  await s.stop();
});

test('job timeout and recovery after restart', async () => {
  const s = await server({ jobTimeoutMs: 300 });
  const job = (await s.call('POST', '/api/v1/jobs', { url: TARGET })).json();
  await s.wait(job.id, 'timed_out');
  assert.equal(s.store.get(job.id)!.error!.code, 'job_timeout');
  const stale = s.store.create({ url: TARGET });
  await s.app.close();
  const again = buildServer(loadConfig({ dataDir: s.dataDir }), { workerPath });
  assert.equal(again.store.get(stale.id)!.error!.code, 'server_restarted');
  await again.app.close();
  await rm(s.dataDir, { recursive: true, force: true });
});

test('a server stop marks unfinished jobs as interrupted, not cancelled', async () => {
  const s = await server();
  const running = (await s.call('POST', '/api/v1/jobs', { url: TARGET })).json();
  const queued = (await s.call('POST', '/api/v1/jobs', { url: TARGET })).json();
  await s.app.close();
  const again = buildServer(loadConfig({ dataDir: s.dataDir, demoPackDir: null }), { workerPath });
  for (const job of [running, queued]) assert.deepEqual([again.store.get(job.id)!.status, again.store.get(job.id)!.error!.code], ['failed', 'server_restarted']);
  await again.app.close();
  await rm(s.dataDir, { recursive: true, force: true });
});

test('served frontend: same origin allowed, other origins and path escapes refused', async () => {
  const webDir = await mkdtemp(join(tmpdir(), 'demonstra-web-'));
  await writeFile(join(webDir, 'index.html'), '<!doctype html>app');
  await writeFile(join(webDir, '..', 'demonstra-secret.txt'), 'secret');
  const s = await server({ webDir });
  assert.match((await s.call('GET', '/setup')).body, /app/);
  assert.match(String((await s.call('GET', '/')).headers['content-security-policy']), /default-src 'self'/);
  assert.equal((await s.call('POST', '/api/v1/jobs', {}, { origin: 'http://127.0.0.1:8787' })).statusCode, 400);
  assert.equal((await s.call('POST', '/api/v1/jobs', {}, { origin: 'http://127.0.0.1:5999' })).statusCode, 403);
  for (const path of ['/..%2Fdemonstra-secret.txt', '/%2e%2e/demonstra-secret.txt', '/../demonstra-secret.txt']) assert.doesNotMatch((await s.call('GET', path)).body, /secret/, path);
  assert.equal((await s.call('GET', '/api/v1/nope')).statusCode, 404);
  await s.stop();
  await rm(join(webDir, '..', 'demonstra-secret.txt'), { force: true });
  await rm(webDir, { recursive: true, force: true });
});
