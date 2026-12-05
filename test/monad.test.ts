// CONTROLLED (stubbed RPC): chain attribution, Multicall3 targets, requested chain, proxy facts, gas evidence rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModules } from '../src/modules.ts';

const load = (f: string): Promise<any> => import(`../src/engine/${f}`);
const { decodeMulticall, MULTICALL3 } = await load('multicall.mjs');
const { judgeSamples, gasFinding } = await load('monad-gas.mjs');
const mods = await loadModules();

const addr = (c: string) => `0x${c.repeat(40)}`;
const word = (v: string | number) => (typeof v === 'number' ? v.toString(16) : v.replace(/^0x/, '')).padStart(64, '0');
/** aggregate3((address,bool,bytes)[]) calldata for the given targets, each with 4 bytes of calldata. */
function aggregate3(targets: string[]) {
  const tuple = (t: string) => word(t) + word(1) + word(96) + word(4) + '18160ddd'.padEnd(64, '0');
  const size = 5 * 32;
  return `0x82ad56cb${word(32)}${word(targets.length)}${targets.map((_, i) => word(targets.length * 32 + i * size)).join('')}${targets.map(tuple).join('')}`;
}

function stub(code: Record<string, string>, slots: Record<string, string> = {}) {
  const seen: string[] = [];
  globalThis.fetch = (async (_url: string, options: RequestInit) => {
    const { id, method, params } = JSON.parse(options.body as string);
    if (method === 'eth_getCode') seen.push(params[0]);
    const result = method === 'eth_chainId' ? '0x8f' : method === 'eth_getCode' ? code[params[0]] ?? '0x' : method === 'eth_getStorageAt' ? slots[params[0]] ?? `0x${'0'.repeat(64)}` : '0x1';
    return new Response(JSON.stringify({ id, result }));
  }) as typeof fetch;
  return seen;
}
const observation = (rpc: object[], wallet: object[] = [], chain_id: number | null = null) => ({ target_url: 'x', dom: {}, wallet: { requests: wallet }, network: { chain_id, rpc } });
const analyse = (o: object, userInput = {}) => mods.analyzeDiscoveredDapp({ observationReport: { target_url: 'x', observation: o }, userInput, endpoint: 'https://rpc.example' });
const call = (to: string, extra: object = {}, data = '0x18160ddd') => ({ method: 'eth_call', request_id: 1, params: [{ to, data }], endpoint: 'https://r.example', ...extra });

test('multicall targets are decoded; malformed data is rejected', () => {
  assert.deepEqual(decodeMulticall(aggregate3([addr('a'), addr('b')])).map((c: any) => [c.target, c.data, c.via]), [[addr('a'), '0x18160ddd', 'aggregate3'], [addr('b'), '0x18160ddd', 'aggregate3']]);
  assert.equal(decodeMulticall('0x82ad56cb' + word(32) + word(5000)), null);
  assert.equal(decodeMulticall(aggregate3([addr('a')]).slice(0, -10)), null);
  assert.equal(decodeMulticall('0x18160ddd'), null);
});

test('missing code is a finding only for a call target evidenced on Monad', async () => {
  const original = globalThis.fetch;
  try {
    const cases: [string, object, number][] = [
      ['unobserved chain', observation([call(addr('a'))]), 0],
      ['endpoint answered 143', observation([call(addr('a'), { endpoint_chain_id: 143 })]), 1],
      ['eth_getCode lookup only', observation([{ method: 'eth_getCode', params: [addr('a'), 'latest'], endpoint_chain_id: 143 }]), 0],
    ];
    for (const [name, o, expected] of cases) { stub({}); assert.equal((await analyse(o)).chain_findings.length, expected, name); }
    const seen = stub({});
    const other = await analyse(observation([call(addr('a'), { endpoint_chain_id: 56 })]));
    assert.equal(other.chain_findings.length, 0);
    assert.deepEqual(seen, [], 'an address from another chain is not even read on Monad');
  } finally { globalThis.fetch = original; }
});

test('requested chain stays separate from observed chain; proxies are described, not judged', async () => {
  const original = globalThis.fetch;
  try {
    const implementation = addr('c');
    stub({ [addr('b')]: '0x6001', [implementation]: '0x600160', [MULTICALL3]: '0x6001' }, { [addr('b')]: `0x${'0'.repeat(24)}${'c'.repeat(40)}` });
    const result = await analyse(observation([call(MULTICALL3, {}, aggregate3([addr('b')]))], [{ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x8f' }], outcome: 'returned', source: 'dapp' }]));
    assert.equal(result.chain_verification.observed_chain_id, null);
    assert.deepEqual(result.chain_verification.requested_chain_ids, [143]);
    assert.equal(result.chain_verification.monad_scope, 'REQUESTED_NOT_OBSERVED');
    assert.equal(result.decision, 'REVISE');
    assert.equal(result.chain_findings.length, 0);
    const target = result.independent_monad_analysis.contracts.find((c: any) => c.address === addr('b'));
    assert.deepEqual(target.proxy, { kind: 'eip1967', implementation, implementation_code_bytes: 3 });
    assert.equal(target.attribution, 'unattributed');
    assert.equal(result.discovery.contracts.find((c: any) => c.address === addr('b')).evidence[0].source, 'multicall_target');
  } finally { globalThis.fetch = original; }
});

test('gas headroom is reported only with enough reliable, diverse evidence, and blames nobody', () => {
  const samples = (n: number, senders: number, limit: number, reliable = n) => Array.from({ length: n }, (_, i) => ({ from: `s${i % senders}`, limit, estimate: 100_000, reliable: i < reliable }));
  assert.equal(judgeSamples(samples(19, 10, 200_000)).status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(judgeSamples(samples(30, 4, 200_000)).status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(judgeSamples(samples(30, 10, 200_000, 22)).status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(judgeSamples(samples(30, 10, 108_000)).status, 'NO_RECOMMENDATION');
  const review = { address: addr('d'), ...judgeSamples(samples(30, 10, 200_000)), examples: [], limitations: ['x'] };
  assert.equal(review.status, 'REVIEW_SUGGESTED');
  const finding = gasFinding(review);
  assert.match(finding.why, /Whether the application, the wallet or another sender chose these limits is not shown/);
  assert.equal(finding.impact.type, 'potential');
  assert.equal(gasFinding({ status: 'NO_RECOMMENDATION' }), null);
});

test('M-03 findings name the method, URL and concurrency, with keys redacted', () => {
  const row = (started_ms: number) => ({ method: 'eth_getCode', fingerprint: 'f', endpoint: 'https://r.example', request_path: '/v3/abcdef0123456789abcdef', result_kind: 'result', duration_ms: 300, started_ms, duplicate: started_ms > 0 });
  const [finding] = mods.reportFromObservation(observation([row(0), row(10)])).analysis.findings;
  assert.match(finding.what, /eth_getCode ×2/);
  assert.equal(finding.where, 'https://r.example/v3/:key');
  assert.match(finding.fix, /before the first answer/);
});

test('an estimate above the limit that actually succeeded is not a reliable reference', async () => {
  const { analyzeGasHeadroom } = await load('monad-gas.mjs');
  const client = { async request(method: string) {
    if (method === 'eth_blockNumber') return '0x2000';
    if (method === 'eth_getLogs') return Array.from({ length: 30 }, (_, i) => ({ transactionHash: `0x${i}` }));
    if (method === 'eth_getTransactionByHash') return { to: addr('e'), from: addr('1'), input: '0x12345678', gas: '0x186a0', value: '0x0', blockNumber: '0x1000' };
    if (method === 'eth_getTransactionReceipt') return { status: '0x1' };
    if (method === 'eth_estimateGas') return '0x1adb0'; // 110 000 > 100 000
    return '0x';
  } };
  const review = await analyzeGasHeadroom({ client, address: addr('e') });
  assert.equal(review.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(review.reliable_samples, 0);
});
