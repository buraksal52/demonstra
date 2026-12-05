// CONTROLLED security regression: authentication, rate limits, public-mode refusals, artifact access, recorded packs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { checkBasic, createLimiter } from '../src/access.ts';

const PASSWORD = 'correct-horse-battery-staple';
const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const AUTH = basic('demonstra', PASSWORD);
const ID = '11111111-1111-4111-8111-111111111111';

async function pack(root: string) {
  const dir = join(root, 'packs', 'one');
  await mkdir(join(dir, 'replay'), { recursive: true });
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ id: ID, request: { url: 'https://a.example/' }, createdAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:01:00Z', source: { kind: 'recorded_real', capturedAt: '2026-01-01T00:01:00Z' } }));
  await writeFile(join(dir, 'report.json'), '{"secret":"report"}');
  await writeFile(join(dir, 'events.json'), '[]');
  await writeFile(join(dir, 'replay', 'replay.json'), '{"steps":[]}');
  await writeFile(join(dir, 'replay', 'step-001.png'), 'png');
  return join(root, 'packs');
}

async function server(overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'demonstra-access-'));
  const built = buildServer(loadConfig({ dataDir, demoPackDir: await pack(dataDir), authPassword: PASSWORD, publicOrigin: 'https://demo.example', host: '127.0.0.1', ...overrides }, {}));
  const call = (url: string, headers: Record<string, string> = {}, method: 'GET' | 'POST' = 'GET', payload?: object) =>
    built.app.inject({ method, url, headers: { host: 'demo.example', ...headers }, ...(payload ? { payload } : {}) });
  return { ...built, call, stop: async () => { await built.app.close(); await rm(dataDir, { recursive: true, force: true }); } };
}

test('every API route and artifact needs credentials; health does not', async () => {
  const s = await server();
  assert.equal((await s.call('/api/v1/health')).statusCode, 200);
  for (const path of ['/api/v1/jobs', '/api/v1/recorded', `/api/v1/jobs/${ID}`, `/api/v1/jobs/${ID}/report`, `/api/v1/jobs/${ID}/replay`, `/api/v1/jobs/${ID}/replay/step-001.png`, `/api/v1/jobs/${ID}/events`, '/', '/setup', '/api/v1/health?x=1']) {
    const answer = await s.call(path);
    assert.equal(answer.statusCode, 401, path);
    assert.doesNotMatch(answer.body, /secret/);
  }
  assert.match(String((await s.call('/api/v1/jobs')).headers['www-authenticate']), /Basic/);
  assert.equal((await s.call(`/api/v1/jobs/${ID}/report`, { authorization: AUTH })).statusCode, 200);
  for (const path of [`/api/v1/jobs/${ID}/replay/..%2Freport.json`, `/api/v1/jobs/${ID}/replay/replay.json`, `/api/v1/jobs/..%2F..%2Fdemonstra.sqlite/report`]) assert.equal((await s.call(path, { authorization: AUTH })).statusCode, 404, path);
  await s.stop();
});

test('cross-site and wrong-host requests are refused even with credentials', async () => {
  const s = await server();
  const post = (headers: Record<string, string>) => s.call('/api/v1/jobs', { authorization: AUTH, ...headers }, 'POST', {});
  assert.equal((await post({ origin: 'https://demo.example' })).statusCode, 400);
  assert.equal((await post({ origin: 'https://attacker.example' })).statusCode, 403);
  assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  assert.equal((await s.call('/api/v1/jobs', { authorization: AUTH, host: 'attacker.example' })).statusCode, 403);
  assert.equal((await s.call(`/api/v1/jobs/${ID}/cancel`, { authorization: AUTH, origin: 'https://attacker.example' }, 'POST')).statusCode, 403);
  await s.stop();
});

test('failed sign-ins and heavy use are rate limited', async () => {
  const s = await server({ trustProxy: true, requestsPerMinute: 30 });
  const from = (ip: string, authorization: string) => s.call('/api/v1/jobs', { authorization, 'x-forwarded-for': `1.2.3.4, ${ip}` });
  for (let i = 0; i < 10; i += 1) assert.equal((await from('9.9.9.9', basic('demonstra', 'wrong'))).statusCode, 401);
  const locked = await from('9.9.9.9', AUTH);
  assert.equal(locked.statusCode, 429);
  assert.ok(Number(locked.headers['retry-after']) > 0);
  assert.equal((await from('8.8.8.8', AUTH)).statusCode, 200);
  let last = 200;
  for (let i = 0; i < 31; i += 1) last = (await from('7.7.7.7', AUTH)).statusCode;
  assert.equal(last, 429);
  await s.stop();
});

test('job submissions are limited per period', async () => {
  const s = await server({ jobsPerTenMinutes: 1, testAllowOrigins: ['http://127.0.0.1:9'], maxQueued: 5 });
  const post = () => s.call('/api/v1/jobs', { authorization: AUTH }, 'POST', { url: 'http://127.0.0.1:9/' });
  assert.equal((await post()).statusCode, 202);
  assert.equal((await post()).json().error.code, 'rate_limited');
  await s.stop();
});

test('public mode refuses weak or missing settings', () => {
  const ok = { host: '0.0.0.0', authPassword: PASSWORD, publicOrigin: 'https://demo.example' };
  assert.doesNotThrow(() => loadConfig(ok, {}));
  const refused: [Parameters<typeof loadConfig>[0], RegExp][] = [
    [{ authPassword: null }, /DEMO_AUTH_PASSWORD/], [{ publicOrigin: null }, /DEMO_PUBLIC_ORIGIN/], [{ authPassword: 'short' }, /16 characters/],
    [{ publicOrigin: 'http://demo.example' }, /https/], [{ testAllowOrigins: ['http://127.0.0.1:1'] }, /test overrides/],
  ];
  for (const [overrides, message] of refused) assert.throws(() => loadConfig({ ...ok, ...overrides }, {}), message);
  assert.equal(checkBasic(basic('demonstra', PASSWORD), 'demonstra', PASSWORD), true);
  assert.equal(checkBasic('Bearer x', 'demonstra', PASSWORD), false);
  let time = 0; const limiter = createLimiter(1, 1000, () => time);
  assert.equal(limiter.hit('a'), false); assert.equal(limiter.hit('a'), true); time = 1000; assert.equal(limiter.hit('a'), false);
});

test('recorded packs keep their label, survive pruning and import once', async () => {
  const s = await server({ maxStoredJobs: 1 });
  s.store.create({ url: 'https://b.example/' }); s.store.create({ url: 'https://c.example/' });
  const [job] = (await s.call('/api/v1/recorded', { authorization: AUTH })).json().jobs;
  assert.equal(job.id, ID);
  assert.equal(job.source.kind, 'recorded_real');
  assert.equal(s.store.importPacks(join(s.store.dir(ID), '..', '..', 'packs')), 0);
  assert.equal(s.store.create({ url: 'https://d.example/' }).source, null);
  await s.stop();
});
