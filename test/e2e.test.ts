// CONTROLLED end-to-end: real agent, real sandboxed browser, real analysis engine; local page and stub RPC.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { startFixtures, CONTRACT } from './fixtures/site.ts';

const processes = () => execFileSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => /playwright_chromiumdev_profile|percept_worker\.py|pipeline\/worker\.ts/.test(l)).length;

const open: (() => Promise<unknown>)[] = [];
test.afterEach(async () => { for (const stop of open.splice(0)) await stop(); });

async function setup() {
  const fixtures = await startFixtures();
  const dataDir = await mkdtemp(join(tmpdir(), 'demonstra-e2e-'));
  const built = buildServer(loadConfig({ dataDir, port: 0, testAllowOrigins: [fixtures.site], testRpcEndpoint: fixtures.rpc, maxInteractions: 4, explorationBudgetMs: 40_000 }));
  const base = await built.app.listen({ host: '127.0.0.1', port: 0 });
  const post = (path: string, body?: unknown) => fetch(base + path, { method: 'POST', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const get = (path: string) => fetch(base + path);
  let stopped = false;
  const stop = async () => { if (stopped) return; stopped = true; await built.app.close(); await fixtures.close(); await rm(dataDir, { recursive: true, force: true }); };
  open.push(stop);
  return { fixtures, built, post, get, stop };
}

test('one API call runs URL → exploration → analysis → report → replay', { timeout: 180_000 }, async () => {
  const s = await setup();
  const created = await s.post('/api/v1/jobs', { url: `${s.fixtures.site}/` });
  assert.equal(created.status, 202);
  const { id } = await created.json() as { id: string };
  const events = (await (await s.get(`/api/v1/jobs/${id}/events`)).text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
  const job = await (await s.get(`/api/v1/jobs/${id}`)).json() as any;
  assert.equal(job.status, 'completed', JSON.stringify(job.error));
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  const stages = events.filter((e) => e.type === 'stage').map((e) => e.payload.stage);
  assert.deepEqual(stages, ['validating', 'starting', 'loading', 'observing', 'wallet_probe', 'exploring', 'analyzing', 'replay', 'reporting']);

  const report = await (await s.get(`/api/v1/jobs/${id}/report`)).json() as any;
  const status = Object.fromEntries([...report.web3.metrics, ...report.monad.metrics].map((m: any) => [m.metric_id, m.status]));
  assert.equal(Object.keys(status).length, 20);
  assert.equal(status['W3-03'], 'PASS');
  assert.equal(status['W3-06'], 'ISSUE');
  assert.equal(status['M-01'], 'PASS');
  assert.equal(status['M-03'], 'ISSUE');
  assert.equal(status['W3-05'], 'NOT_EVALUATED');
  assert.equal(status['M-09'], 'NOT_EVALUATED');
  assert.equal(status['W3-07'], 'UNKNOWN', 'attempted but without evidence stays unknown');
  const behaviour = Object.fromEntries(report.behaviour.map((b: any) => [b.id, b]));
  assert.deepEqual(Object.keys(behaviour), ['R-01', 'R-02', 'R-03', 'R-04', 'R-05']);
  assert.equal(behaviour['R-02'].status, 'PASS');
  assert.match(behaviour['R-02'].evidence.join(' '), /eth_requestAccounts \(returned\) \d+ ms after click 1/);
  assert.equal(report.web3.metrics.find((m: any) => m.metric_id === 'W3-03').evidence.sources[0], 'synthetic_wallet');
  assert.equal(report.chain_verification.observed_chain_id, 143);
  assert.equal(report.chain_verification.rpc_status, 'MATCH');
  assert.deepEqual(report.contracts, [{ address: CONTRACT, sources: ['rpc_call_target'], analyzed: true, attribution: 'monad_endpoint', is_contract: false, proxy: null }]);
  assert.equal(report.rpc_endpoints[0].chain_id, 143);
  const tasks = Object.fromEntries(report.tasks.map((t: any) => [t.task, t.status]));
  assert.deepEqual(Object.keys(tasks), ['connect_wallet', 'select_network', 'select_token', 'enter_amount', 'inspect_preview']);
  assert.equal(tasks.connect_wallet, 'completed');
  assert.equal(tasks.select_token, 'not_available', 'a missing control is never reported as success');
  assert.ok(report.recommendations.some((r: any) => r.origin === 'page_metric' && r.metric_id === 'M-03'));
  assert.ok(!report.recommendations.some((r: any) => r.metric_id === 'M-02'), 'no recommendation contradicts MI-06');
  assert.equal(report.modules.monad_intelligence.checks.find((c: any) => c.id === 'MI-06').status, 'OBSERVATION');
  const registry = new Set(report.evidence.map((e: any) => e.ref));
  for (const check of Object.values(report.modules).flatMap((m: any) => m.checks) as any[]) {
    for (const ref of check.evidence_refs) assert.ok(registry.has(ref), `${check.id}: ${ref}`);
    if (check.status === 'ISSUE') assert.ok(check.evidence_refs.length && report.recommendations.some((r: any) => r.id === check.recommendation_id), check.id);
  }
  for (const rec of report.recommendations) for (const ref of rec.evidence_refs) assert.ok(registry.has(ref), ref);
  assert.ok(report.evidence.some((e: any) => e.image), 'screenshots are kept with evidence');
  assert.equal((await s.get(`/api/v1/jobs/${id}/live`)).status, 404, 'no preview is kept after the run');
  const shot = await s.get(`/api/v1/jobs/${id}/evidence/${report.evidence.find((e: any) => e.image).image}`);
  assert.equal(shot.headers.get('content-type'), 'image/png');
  assert.ok((await shot.arrayBuffer()).byteLength > 1000);
  for (const bad of ['evidence-999.png', '..%2Freport.json', 'report.json']) assert.equal((await s.get(`/api/v1/jobs/${id}/evidence/${bad}`)).status, 404, bad);
  assert.equal(report.analysis_quality.decision, 'REVISE');
  assert.equal(report.product_acceptance.status, 'NOT_ASSESSED');

  assert.ok(report.safety.denied_clicks >= 1, 'signing click denied');
  assert.ok(!report.observation.wallet_requests.some((r: any) => r.method === 'personal_sign'));
  assert.equal(report.safety.violation, false);
  assert.deepEqual(s.fixtures.forbiddenHits, [], 'no request reached the non-allowed server');
  assert.ok(report.safety.blocked_destinations >= 2);
  assert.deepEqual(s.fixtures.writes, [], 'no write request reached the page server');
  assert.ok(s.fixtures.rpcMethods.every((m) => /^eth_(chainId|blockNumber|gasPrice|getBlockByNumber|getCode|getBalance|getTransactionCount|call|estimateGas)$/.test(m)));

  const replay = await (await s.get(`/api/v1/jobs/${id}/replay`)).json() as any;
  assert.equal(replay.recorded_not_live, true);
  assert.ok(replay.steps.length >= 1);
  const image = await s.get(`/api/v1/jobs/${id}/replay/${replay.steps[0].image}`);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal((await s.get(`/api/v1/jobs/${id}/replay/replay.json`)).status, 404);
  await s.stop();
});

test('cancelling a running job stops its browser and workers', { timeout: 120_000 }, async () => {
  const before = processes();
  const s = await setup();
  const { id } = await (await s.post('/api/v1/jobs', { url: `${s.fixtures.site}/` })).json() as { id: string };
  for (let i = 0; i < 300 && s.built.store.get(id)!.stage !== 'exploring'; i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal(s.built.store.get(id)!.stage, 'exploring');
  assert.ok(processes() > before);
  assert.equal((await s.post(`/api/v1/jobs/${id}/cancel`)).status, 202);
  for (let i = 0; i < 100 && (s.built.store.get(id)!.status !== 'cancelled' || processes() > before); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal(s.built.store.get(id)!.status, 'cancelled');
  assert.equal(processes(), before);
  await s.stop();
});
