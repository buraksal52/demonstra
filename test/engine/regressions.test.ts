// One regression per correction made after the 2026-12-05 validation run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { redact } from '../../src/security/redact.mjs';
import { createStore } from '../../src/jobs/store.ts';
import { mapModules } from '../../src/engine/modules.mjs';
// @ts-expect-error untyped engine module
import { discoverContracts } from '../../src/engine/discovery.mjs';
// @ts-expect-error untyped engine module
import { analyzeMonadContracts, READ_ONLY_METHODS } from '../../src/engine/monad-rpc.mjs';
// @ts-expect-error untyped engine module
import { analyzeGasHeadroom } from '../../src/engine/monad-gas.mjs';
// @ts-expect-error untyped engine module
import { READONLY_RPC } from '../../src/agent/policy.mjs';
import { buildEvidence } from '../../src/pipeline/evidence.ts';
import { createObserver } from '../../src/pipeline/observer.ts';
import { loadModules } from '../../src/modules.ts';

const KEY = 'AbCdEf0123456789SecretKeyZz';
const SHORT = 'q7Hs9kLm';
const ADDRESS = `0x${'ab'.repeat(20)}`;
const check = (modules: any, id: string) => Object.values(modules).flatMap((m: any) => m.checks).find((c: any) => c.id === id) as any;

test('redaction removes credentials from URLs, paths, keys, bare copies and errors', () => {
  const dirty = {
    endpoint: `https://user:pass-${KEY}@rpc.example/rpc/${KEY}?token=${KEY}`, request_path: `/rpc/${KEY}`,
    ref: `rpc:idle:https://rpc.example/rpc/${KEY}:eth_blockNumber`, note: `provider said ${KEY} is invalid`,
    short: `https://rpc.example/v2/${SHORT}`, query: `wss://rpc.example/?apikey=${SHORT}x`,
    [`https://rpc.example/${KEY}|eth_call`]: 1, error: new Error(`fetch failed https://rpc.example/${KEY}`),
  };
  const clean = JSON.stringify(redact(dirty));
  assert.ok(!clean.includes(KEY) && !clean.includes(SHORT) && !clean.includes('pass-'), clean);
  assert.ok(clean.includes(':eth_blockNumber') && clean.includes('rpc.example/rpc/:key'));
  const keep = `rpc:https://rpc.monad.xyz:eth_getCode:${ADDRESS} http://127.0.0.1:5000/rpc`;
  assert.equal(redact(keep), keep, 'addresses and ordinary URLs stay');
  assert.deepEqual(redact(redact(dirty.ref)), redact(dirty.ref), 'redaction is stable');
});

test('stored job events never contain a credential', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'demonstra-redact-'));
  const store = createStore(dir, 5);
  const job = store.create({ url: 'https://site.example/' });
  store.addEvent(job.id, 'warning', { message: `GET https://rpc.example/rpc/${KEY} failed` });
  store.finish(job.id, 'failed', { code: 'x', message: `https://rpc.example/rpc/${KEY}` });
  assert.ok(!JSON.stringify([store.events(job.id), store.get(job.id)!.error]).includes(KEY));
  store.close();
  await rm(dir, { recursive: true, force: true });
});

test('WR-02: help text prevents the issue; unrecognised options are unknown', () => {
  const status = (chooser: any) => check(mapModules({ observation: { dom: { wallet_chooser: { attempted: true, complete: true, ...chooser } } } }), 'WR-02').status;
  const wallets = ['Backpack', 'Close', 'Demonstra Synthetic Wallet', 'MetaMask', 'WalletConnect'];
  assert.equal(status({ options: wallets, text: 'Connect a Wallet\nNew to Ethereum wallets?\nLearn More' }), 'OBSERVATION');
  assert.equal(status({ options: wallets, text: 'Connect a Wallet' }), 'ISSUE');
  assert.equal(status({ options: ['Continue with Google', 'MetaMask'] }), 'OBSERVATION');
  assert.equal(status({ options: wallets, has_credential_input: true }), 'OBSERVATION');
  assert.equal(status({ options: ['Close', 'Option A'] }), 'UNKNOWN');
});

test('WR-02: the chooser reader keeps footer text and screenshots the chooser', { timeout: 40_000 }, async () => {
  const mods = await loadModules();
  const dir = await mkdtemp(join(tmpdir(), 'demonstra-chooser-'));
  const server = createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(`<html lang="en"><button onclick="d.hidden=false">Connect Wallet</button>
    <div id="d" role="dialog" hidden><h2>Connect a Wallet</h2><button>MetaMask</button><p>New to Ethereum wallets?</p><a href="#">Learn More</a></div></html>`));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as any).port}/`);
    const observer = createObserver(page, mods, { shotDir: dir });
    await observer.walletProbe();
    const chooser = (await observer.snapshotDom()).dom.wallet_chooser;
    assert.match(chooser.text!, /New to Ethereum wallets/);
    assert.equal(check(mapModules({ observation: { dom: { wallet_chooser: chooser } } }), 'WR-02').status, 'OBSERVATION');
    assert.ok(existsSync(join(dir, 'chooser.png')));
  } finally { await browser.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

const trace = { network: { initial_window_complete: true, rpc: [{ method: 'eth_chainId', phase: 'initial', result_kind: 'result' }] } };

test('absence of a term, a Multicall3 call or a delegation designator is never a pass', () => {
  const modules = mapModules({
    observation: { ...trace, dom: { transaction_terms: { surface_observed: true, supported_language: true, terms: [] } } },
    discovery: { contracts: [{ address: ADDRESS, evidence: [{ source: 'rpc_call_target', evidence_ref: 'rpc:1' }] }], multicalls: [] },
    chainVerification: { monad_scope: 'VERIFIED_CHAIN_ID', conflicts: [] },
    independentAnalysis: { chain_id: 143, endpoint: 'https://rpc.monad.xyz', contracts: [{ address: ADDRESS, is_contract: true, code_prefix: '0x6000' }] },
  });
  assert.equal(check(modules, 'WR-03').status, 'UNKNOWN');
  assert.equal(check(modules, 'MI-04').status, 'OBSERVATION');
  assert.equal(check(modules, 'MI-08').status, 'OBSERVATION');
  const none = mapModules({ observation: { network: { initial_window_complete: true, rpc: [] } } });
  assert.equal(check(none, 'MI-04').status, 'UNKNOWN');
  assert.equal(check(none, 'MI-08').status, 'NOT_EVALUATED');
});

test('MI-06 to MI-08 draw no conclusion while the chain is not verified', () => {
  const modules = mapModules({
    discovery: { contracts: [{ address: ADDRESS, evidence: [{ source: 'rpc_call_target', evidence_ref: 'rpc:1' }] }] },
    chainVerification: { monad_scope: 'REQUESTED_NOT_OBSERVED', conflicts: [] },
    independentAnalysis: { chain_id: 143, endpoint: 'https://rpc.monad.xyz', contracts: [{ address: ADDRESS, is_contract: true, code_prefix: '0x6000', proxy: { kind: 'none_detected' } }] },
  });
  for (const id of ['MI-06', 'MI-07', 'MI-08']) assert.equal(check(modules, id).status, 'NOT_EVALUATED', id);
});

test('MI-05: a read routed through the wallet is not labelled a transaction target', () => {
  const sources = (method: string) => discoverContracts({ wallet: { requests: [{ method, request_id: 'r1', params: [{ to: ADDRESS, data: '0x18160ddd' }] }] } }).contracts[0]!.evidence.map((e: any) => e.source);
  assert.deepEqual(sources('eth_call'), ['wallet_call_target']);
  assert.deepEqual(sources('eth_sendTransaction').sort(), ['wallet_calldata_target', 'wallet_transaction_target']);
});

test('MI-10: block tag probes keep their tag and outcome', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => {
    const call = JSON.parse(init.body);
    const body = call.method === 'eth_getBlockByNumber' && call.params[0] === 'finalized' ? { error: { code: -32602, message: 'no' } } : { result: call.method === 'eth_chainId' ? '0x8f' : call.method === 'eth_getBlockByNumber' ? { number: '0x1' } : '0x1' };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: call.id, ...body }));
  }) as typeof fetch;
  try {
    const deep = await analyzeMonadContracts({ targets: [], scan_recent_blocks: false });
    const result = check(mapModules({ independentAnalysis: deep }), 'MI-10');
    assert.deepEqual(result.details.block_tags, { finalized: 'unsupported_or_failed', latest: 'supported', safe: 'supported' });
  } finally { globalThis.fetch = original; }
});

test('eth_getBlockByNumber is allowed as a read; sending is not', () => {
  for (const list of [READ_ONLY_METHODS, READONLY_RPC]) {
    assert.ok(list.has('eth_getBlockByNumber'));
    for (const write of ['eth_sendTransaction', 'eth_sendRawTransaction', 'personal_sign']) assert.ok(!list.has(write));
  }
});

test('evidence registry: refs resolve to observed data, and an issue without evidence is withdrawn', async () => {
  const jobDir = await mkdtemp(join(tmpdir(), 'demonstra-evidence-'));
  await mkdir(join(jobDir, 'shots'));
  await writeFile(join(jobDir, 'shots', 'chooser.png'), 'png');
  const make = (id: string, refs: string[]) => ({ id, status: 'ISSUE', severity: 'medium', summary: 's', evidence_refs: refs, legacy_ids: [], recommendation_id: `recommendation:${id}` });
  const modules: any = { web2_readiness: { checks: [make('WR-02', ['page_dom:wallet_chooser'])] }, rpc_efficiency: { checks: [make('RE-01', ['rpc:http:2'])] }, monad_intelligence: { checks: [make('MI-06', ['rpc:made-up'])] } };
  const recs: any = ['WR-02', 'RE-01', 'MI-06'].map((id) => ({ id: `recommendation:${id}`, metric_id: id, evidence_refs: [] }));
  const built = buildEvidence(modules, recs, { observation: { dom: { wallet_chooser: { attempted: true, options: ['MetaMask'] } }, network: { rpc: [{ trace_request_id: 'http:2', method: 'eth_call', phase: 'initial' }] } }, records: [], behaviour: [], discovery: {}, chainVerification: {}, deep: null, gasReviews: [], jobDir });
  assert.deepEqual(built.evidence.map((e) => e.ref), ['page_dom:wallet_chooser', 'rpc:http:2']);
  assert.equal(await readFile(join(jobDir, 'evidence', built.evidence[0]!.image!), 'utf8'), 'png');
  assert.equal((built.evidence[1]!.data as any).rows[0].method, 'eth_call');
  assert.equal(modules.monad_intelligence.checks[0].status, 'UNKNOWN');
  assert.deepEqual(built.recommendations.map((r) => r.id), ['recommendation:WR-02', 'recommendation:RE-01']);
  await rm(jobDir, { recursive: true, force: true });
});

test('gas review stops at its time budget and stays unknown', async () => {
  let calls = 0;
  const client = { request: async (method: string) => { calls += 1; await new Promise((done) => setTimeout(done, 5)); return method === 'eth_blockNumber' ? '0x10000' : method === 'eth_getLogs' ? Array.from({ length: 200 }, (_, i) => ({ transactionHash: `0x${i}` })) : { to: '0x0' }; } };
  const review = await analyzeGasHeadroom({ client, address: ADDRESS, budget_ms: 60 });
  assert.equal(review.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(review.reason, 'time_budget_exhausted');
  assert.ok(calls < 60, `${calls} calls`);
});

test('repository hygiene: dependencies, local data and build output are ignored and untracked', (t) => {
  const root = new URL('../..', import.meta.url).pathname;
  const ignore = readFileSync(join(root, '.gitignore'), 'utf8').split('\n');
  for (const entry of ['node_modules/', 'data/', 'web/dist/', '.venv/', '.env']) assert.ok(ignore.includes(entry), entry);
  if (!existsSync(join(root, '.git'))) return t.skip('not a git checkout');
  assert.equal(execFileSync('git', ['ls-files', 'node_modules', 'data', 'web/dist', '.venv'], { cwd: root, maxBuffer: 1 << 24 }).toString(), '');
});
