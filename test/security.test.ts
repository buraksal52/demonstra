import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPublicAddress, validateTargetUrl, BlockedTargetError } from '../src/security/address.ts';
import { startEgressProxy } from '../src/security/egress-proxy.ts';
import { guardNodeFetch } from '../src/security/rpc.ts';
import { parseJobRequest, InputError } from '../src/contract.ts';
import { loadConfig } from '../src/config.ts';

test('only public addresses are accepted', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'ff02::1', 'not-an-ip']) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['1.1.1.1', '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
});

test('target URL validation', async () => {
  const resolver = async (host: string) => host === 'mixed.example' ? ['93.184.216.34', '127.0.0.1'] : host === 'private.example' ? ['10.0.0.5'] : ['93.184.216.34'];
  await validateTargetUrl('https://public.example/path', { resolver });
  for (const [url, code] of [
    ['file:///etc/passwd', 'scheme_not_allowed'], ['https://user:pw@public.example/', 'credentials_not_allowed'], ['https://public.example:8443/', 'port_not_allowed'],
    ['https://private.example/', 'non_public_address'], ['https://mixed.example/', 'non_public_address'], ['http://127.0.0.1/', 'non_public_address'],
    ['http://2130706433/', 'non_public_address'], ['http://[::1]/', 'non_public_address'], ['nonsense', 'invalid_url'],
  ] as const) await assert.rejects(validateTargetUrl(url, { resolver }), (e: unknown) => e instanceof BlockedTargetError && e.code === code, url);
});

test('egress proxy refuses non-public destinations for HTTP and CONNECT', async () => {
  const proxy = await startEgressProxy();
  const port = Number(new URL(proxy.url).port);
  const status = await new Promise<number>((done) => http.get({ host: '127.0.0.1', port, path: 'http://127.0.0.1/' }, (r) => { r.resume(); done(r.statusCode!); }));
  assert.equal(status, 403);
  const connect = await new Promise<number>((done) => { const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: '169.254.169.254:443' }); req.on('connect', (r, socket) => { socket.destroy(); done(r.statusCode!); }); req.end(); });
  assert.equal(connect, 403);
  assert.equal(proxy.stats.blocked, 2);
  await proxy.close();
});

test('node-side RPC calls are limited to the allow-listed endpoint', async () => {
  const original = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (input: string, init: RequestInit) => { seen.push(`${input} ${init.redirect}`); return new Response('{}'); }) as typeof fetch;
  try {
    guardNodeFetch('https://rpc.monad.xyz');
    await fetch('https://rpc.monad.xyz');
    await assert.rejects(fetch('http://127.0.0.1/'), /rpc_endpoint_not_allowlisted/);
    assert.deepEqual(seen, ['https://rpc.monad.xyz error']);
  } finally { globalThis.fetch = original; }
});

test('input contract rejects endpoint and unknown fields', () => {
  assert.throws(() => parseJobRequest({ url: 'https://a.example', endpoint: 'http://x' }), InputError);
  assert.throws(() => parseJobRequest({ url: 'https://a.example', contractAddresses: ['0x1'] }), InputError);
  assert.throws(() => parseJobRequest({ url: 'https://a.example', chainId: '143' }), InputError);
  assert.deepEqual(parseJobRequest({ url: 'https://a.example', chainId: 143 }), { url: 'https://a.example', chainId: 143 });
});

test('the API cannot be bound outside loopback', () => {
  assert.throws(() => loadConfig({ host: '0.0.0.0' }, {}), /non-loopback/);
  const config = loadConfig({}, { DEMO_TEST_ALLOW_ORIGINS: 'http://127.0.0.1:1' } as NodeJS.ProcessEnv);
  assert.deepEqual(config.testAllowOrigins, []);
  assert.equal(config.testRpcEndpoint, null);
});

test('the password can be switched off only for a loopback origin', () => {
  const env = (origin: string) => ({ DEMO_NO_AUTH: '1', DEMO_AUTH_PASSWORD: 'a-long-enough-password', DEMO_PUBLIC_ORIGIN: origin }) as NodeJS.ProcessEnv;
  assert.equal(loadConfig({ host: '0.0.0.0' }, env('http://127.0.0.1:8787')).authPassword, null);
  for (const origin of ['https://demo.example', 'http://127.0.0.1.evil.example']) assert.throws(() => loadConfig({ host: '0.0.0.0' }, env(origin)));
});

test('public access without a password needs the explicit open-demo flag and https', () => {
  const env = (extra: Record<string, string>) => ({ DEMO_PUBLIC_ORIGIN: 'https://demo.example', ...extra }) as NodeJS.ProcessEnv;
  assert.throws(() => loadConfig({ host: '0.0.0.0' }, env({})), /non-loopback/);
  assert.equal(loadConfig({ host: '0.0.0.0' }, env({ DEMO_OPEN_ACCESS: '1' })).authPassword, null);
  assert.throws(() => loadConfig({ host: '0.0.0.0' }, env({ DEMO_OPEN_ACCESS: '1', DEMO_PUBLIC_ORIGIN: 'http://demo.example' })), /https/);
});
