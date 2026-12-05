// CONTROLLED positive and negative cases for the five wallet and RPC checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { loadModules } from '../src/modules.ts';
import { createObserver, WALLET_TIMELINE_SCRIPT } from '../src/pipeline/observer.ts';

const behaviourUrl = new URL('../src/engine/behaviour.mjs', import.meta.url).href;
const b: any = await import(behaviourUrl);
const ev = (method: string, extra: object = {}) => ({ method, outcome: 'returned', source: 'unknown', clicks_before: 1, ms_since_click: 20, at_ms: 900, params: [], ...extra });
const connect = ev('eth_requestAccounts');
const target = (source = 'user_supplied') => ({ chain_id: 143, source });
const after = (text = 'Swap', controls: string[] = []) => ({ text, controls });

test('R-01 wrong network: only with a known target and a completed connection', () => {
  const run = (o: object) => b.wrongNetwork({ target: target(), wallet_chain_id: 1, timeline: [connect], after_connect: after(), ...o }).status;
  assert.equal(run({}), 'ISSUE');
  assert.equal(run({ target: target('observed') }), 'OBSERVATION');
  assert.equal(run({ timeline: [connect, ev('wallet_switchEthereumChain', { params: [{ chainId: '0x8f' }] })] }), 'PASS');
  assert.equal(run({ after_connect: after('Wrong network') }), 'PASS');
  assert.equal(run({ after_connect: after('x', ['Switch to Monad']) }), 'PASS');
  assert.equal(run({ target: null }), 'UNKNOWN');
  assert.equal(run({ timeline: [ev('eth_accounts')] }), 'UNKNOWN');
  assert.equal(run({ target: { chain_id: 1, source: 'user_supplied' } }), 'NOT_APPLICABLE');
});

test('R-02 unsolicited requests: prompts before a click are issues, silent reads are not', () => {
  const run = (timeline: object[]) => b.unsolicitedRequests({ timeline }).status;
  const early = { clicks_before: 0, ms_since_click: null };
  assert.equal(run([ev('eth_requestAccounts', early)]), 'ISSUE');
  assert.equal(run([ev('personal_sign', early)]), 'ISSUE');
  assert.equal(run([ev('eth_accounts', early), ev('eth_chainId', early), connect]), 'PASS');
  assert.equal(run([connect, ev('personal_sign', { outcome: 'rejected' })]), 'OBSERVATION');
  assert.equal(run([connect, ev('personal_sign', { clicks_before: 2 })]), 'PASS');
  assert.equal(run([ev('eth_requestAccounts', { ...early, source: 'harness' })]), 'UNKNOWN');
  assert.equal(run([]), 'UNKNOWN');
});

const row = (extra: object = {}) => ({ method: 'eth_call', endpoint: 'https://rpc.example', request_path: '/', result_kind: 'result', http_status: 200, params: [{ to: '0x1' }], fingerprint: Math.random().toString(), batch: false, batch_size: 1, started_ms: 0, ...extra });
const many = (n: number, extra: object = {}) => Array.from({ length: n }, () => row(extra));

test('R-03 failures: our own blocks and environment refusals are never an application issue', () => {
  const run = (rpc: object[]) => b.rpcFailures({ rpc });
  assert.equal(run([...many(5), ...many(40, { result_kind: 'failed', http_status: null, blocked_by_harness: true, method: 'net_listening' })]).status, 'PASS');
  assert.match(run([...many(5), row({ blocked_by_harness: true, method: 'net_listening' })]).limitations[0], /blocked by Demonstra/);
  for (const extra of [{ http_status: 401, result_kind: 'unknown' }, { http_status: 403, result_kind: 'unknown' }, { result_kind: 'failed', http_status: null, failure_text: 'net::ERR_FAILED' }]) assert.equal(run(many(10, extra)).status, 'OBSERVATION', JSON.stringify(extra));
  for (const extra of [{ http_status: 429, result_kind: 'unknown' }, { http_status: 503, result_kind: 'unknown' }, { result_kind: 'error', error_code: -32601 }]) assert.equal(run([...many(5), ...many(4, extra)]).status, 'ISSUE', JSON.stringify(extra));
  assert.equal(run([...many(8), ...many(8, { result_kind: 'error', error_code: 3 })]).status, 'PASS', 'reverts are answers');
  assert.equal(run([...many(30), ...many(3, { http_status: 429 })]).status, 'OBSERVATION', 'a small share is not an issue');
  assert.equal(run(many(3, { blocked_by_harness: true })).status, 'UNKNOWN');
});

test('R-04 public RPC: described, never judged, and no claim about missing fallbacks', () => {
  const pub = row({ endpoint: 'https://rpc.monad.xyz' });
  const found = b.publicRpc({ rpc: [pub, row({ endpoint: 'https://private.example', endpoint_chain_id: 143 })] });
  assert.equal(found.status, 'OBSERVATION');
  assert.match(found.evidence.join(' '), /public: rpc\.monad\.xyz.*also observed: private\.example/);
  assert.match(found.limitations[0], /absence is not claimed/);
  assert.equal(b.publicRpc({ rpc: [row({ endpoint_chain_id: 143 })] }).recommendation, null);
  assert.equal(b.publicRpc({ rpc: [pub], observed_chain_id: 1 }).status, 'NOT_APPLICABLE');
  assert.equal(b.publicRpc({ rpc: [row()] }).status, 'UNKNOWN');
});

test('R-05 unbatched reads: a burst is an opportunity without a promised gain', () => {
  const run = (rpc: object[]) => b.unbatchedReads({ rpc });
  const burst = run(many(6));
  assert.equal(burst.status, 'OBSERVATION');
  assert.match(burst.recommendation, /measure before and after.*not a measured defect/);
  assert.equal(run(many(6, { batch: true, batch_size: 6 })).status, 'UNKNOWN');
  assert.equal(run(many(3)).status, 'PASS');
  assert.equal(run(Array.from({ length: 6 }, (_, i) => row({ started_ms: i * 200 }))).status, 'PASS');
  assert.equal(run(many(6, { fingerprint: 'same' })).status, 'PASS', 'identical calls belong to the duplicate check');
  assert.equal(run(many(6, { params: [{ to: '0xca11bde05977b3631167028862be2a173976ca11' }] })).status, 'UNKNOWN');
});

test('in a real browser: click relation is recorded and policy blocks are told apart', { timeout: 60_000 }, async () => {
  const mods = await loadModules();
  const server = createServer((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<button id="c">Connect</button><script>
    ethereum.request({ method: 'eth_accounts' });
    setTimeout(() => ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x8f' }] }), 50);
    fetch('/rpc', { method: 'POST', body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'net_listening', params: [] }) }).catch(() => {});
    c.onclick = () => ethereum.request({ method: 'eth_requestAccounts' });
  </script>`)).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as any).port}/`;
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const context = await browser.newContext();
    const config = { ...mods.providerConfig(), initialChain: '0x1', chains: ['0x1', '0x8f'], readOnlyRpcEndpoint: null };
    await context.addInitScript(mods.fakeWalletInitScript(config), config);
    await context.addInitScript(WALLET_TIMELINE_SCRIPT);
    await mods.makePolicy(origin).install(context);
    const page = await context.newPage();
    const observer = createObserver(page, mods);
    await page.goto(origin); await page.waitForTimeout(500);
    await observer.walletProbe();
    const timeline = await observer.walletTimeline();
    const { initialRows } = await observer.build({ jobId: 'x', request: { url: origin }, snapshot: { dom: {}, accessibility: {} }, violation: false });
    assert.equal(timeline.find((e) => e.method === 'wallet_switchEthereumChain')!.clicks_before, 0);
    assert.equal(timeline.find((e) => e.method === 'eth_requestAccounts')!.clicks_before, 1);
    assert.equal(b.unsolicitedRequests({ timeline }).status, 'ISSUE');
    assert.equal(initialRows[0].blocked_by_harness, true);
  } finally { await browser.close(); server.close(); }
});
