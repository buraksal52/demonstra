import test from 'node:test';
import assert from 'node:assert/strict';
import { mapModules } from '../../src/engine/modules.mjs';
import { buildReport } from '../../src/pipeline/report.ts';

const check = (modules: any, id: string) => Object.values(modules).flatMap((module: any) => module.checks).find((row: any) => row.id === id);
const report = (input: any = {}) => mapModules(input);
const rpc = (overrides: any = {}) => ({ endpoint: 'https://rpc.example', request_path: '/', method: 'eth_call', params: [{ to: '0x0000000000000000000000000000000000000001', data: '0x12345678' }, 'latest'], fingerprint: 'call-a', trace_request_id: 'http:1', batch: false, batch_size: 1, started_ms: 100, duration_ms: 200, http_status: 200, result_kind: 'result', phase: 'initial', ...overrides });
const completeTrace = { network: { initial_window_complete: true, rpc: [rpc()] }, dom: {} };

test('product module contract includes every documented check in stable order', () => {
  const modules = report();
  assert.deepEqual(Object.values(modules).map((m: any) => m.checks.length), [9, 8, 10]);
  assert.deepEqual(Object.values(modules).flatMap((m: any) => m.checks.map((c: any) => c.id)), [
    'WR-01', 'WR-02', 'WR-03', 'WR-04', 'WR-05', 'WR-06', 'WR-07', 'W3-06', 'R-02',
    'RE-01', 'RE-02', 'RE-03', 'RE-04', 'RE-05', 'RE-06', 'RE-07', 'RE-08',
    'MI-01', 'MI-02', 'MI-03', 'MI-04', 'MI-05', 'MI-06', 'MI-07', 'MI-08', 'MI-09', 'MI-10',
  ]);
  assert.equal(check(modules, 'WR-04').status, 'UNKNOWN', 'unreached signing transparency is not a pass');
  assert.equal(check(modules, 'WR-06').status, 'NOT_EVALUATED');
  assert.equal(check(modules, 'RE-01').status, 'NOT_EVALUATED');
  assert.deepEqual(modules, report(), 'same evidence produces the same module report');
});

test('every check distinguishes absent collection from attempted missing evidence', () => {
  const expected: Record<string, string> = {
    'WR-01': 'NOT_EVALUATED', 'WR-02': 'NOT_EVALUATED', 'WR-03': 'NOT_EVALUATED', 'WR-04': 'UNKNOWN', 'WR-05': 'NOT_EVALUATED', 'WR-06': 'NOT_EVALUATED', 'WR-07': 'NOT_EVALUATED',
    'W3-06': 'UNKNOWN', 'R-02': 'NOT_EVALUATED',
    'RE-01': 'NOT_EVALUATED', 'RE-02': 'NOT_EVALUATED', 'RE-03': 'NOT_EVALUATED', 'RE-04': 'NOT_EVALUATED', 'RE-05': 'NOT_EVALUATED', 'RE-06': 'NOT_EVALUATED', 'RE-07': 'NOT_EVALUATED', 'RE-08': 'NOT_EVALUATED',
    'MI-01': 'UNKNOWN', 'MI-02': 'UNKNOWN', 'MI-03': 'NOT_EVALUATED', 'MI-04': 'NOT_EVALUATED', 'MI-05': 'NOT_EVALUATED', 'MI-06': 'NOT_EVALUATED', 'MI-07': 'NOT_EVALUATED', 'MI-08': 'NOT_EVALUATED', 'MI-09': 'NOT_EVALUATED', 'MI-10': 'NOT_EVALUATED',
  };
  const base = report();
  for (const [id, status] of Object.entries(expected)) assert.equal(check(base, id).status, status, id);
  const attempted = report({ observation: { dom: {}, network: { rpc: [], initial_window_complete: false } }, chainVerification: { monad_scope: 'UNKNOWN' } });
  for (const id of ['WR-01', 'WR-02', 'WR-03', 'W3-06', 'R-02', 'RE-01', 'RE-02', 'RE-03', 'RE-04', 'RE-05', 'RE-06', 'RE-07', 'RE-08', 'MI-03', 'MI-04', 'MI-05']) assert.notEqual(check(attempted, id).status, 'NOT_EVALUATED', id);
});

test('walletless gate needs supported direct evidence and excludes dismissible surfaces', () => {
  assert.equal(check(report({ observation: { dom: { walletless_gate: { surface_observed: true, blocked: true, language_supported: true } } } }), 'WR-01').status, 'ISSUE');
  assert.equal(check(report({ observation: { dom: { walletless_gate: { surface_observed: true, blocked: false, language_supported: true } } } }), 'WR-01').status, 'PASS');
  assert.equal(check(report({ observation: { dom: { walletless_gate: { surface_observed: true, blocked: true, language_supported: false } } } }), 'WR-01').status, 'UNKNOWN');
  assert.equal(check(report({ observation: { dom: { walletless_gate: { surface_observed: true, blocked: false, language_supported: true, dismissible: true } } } }), 'WR-01').status, 'PASS');
});

test('authentication alternatives distinguish a fully read wallet-only chooser from missing evidence', () => {
  assert.equal(check(report({ observation: { dom: { wallet_chooser: { attempted: true, complete: true, options: ['MetaMask', 'WalletConnect'] } } } }), 'WR-02').status, 'ISSUE');
  assert.equal(check(report({ observation: { dom: { wallet_chooser: { attempted: true, complete: true, options: ['Email', 'MetaMask'] } } } }), 'WR-02').status, 'OBSERVATION');
  assert.equal(check(report({ observation: { dom: { wallet_chooser: { attempted: true, complete: false, options: [] } } } }), 'WR-02').status, 'UNKNOWN');
  assert.equal(check(report(), 'WR-02').status, 'NOT_EVALUATED');
});

test('technical terminology applies its documented two-term threshold only on a supported transaction surface', () => {
  const evaluateTerms = (terms: any[]) => check(report({ observation: { dom: { transaction_terms: { surface_observed: true, supported_language: true, language: 'en', terms } } } }), 'WR-03').status;
  assert.equal(evaluateTerms([{ term: 'gas', explained: false }, { term: 'slippage', explained: false }]), 'ISSUE');
  assert.equal(evaluateTerms([{ term: 'gas', explained: false }]), 'OBSERVATION');
  assert.equal(evaluateTerms([{ term: 'gas', explained: true }, { term: 'bridge', explained: true }]), 'PASS');
  assert.equal(check(report({ observation: { dom: { transaction_terms: { surface_observed: false } } } }), 'WR-03').status, 'NOT_APPLICABLE');
  assert.equal(check(report({ observation: { dom: { transaction_terms: { surface_observed: true, supported_language: false, language: 'tr' } } } }), 'WR-03').status, 'UNKNOWN');
});

test('wrong-network result maps from its own behaviour rule only', () => {
  const modules = report({ observation: { scenarios: { wrong_network: { attempted: true, fresh_context: true, status: 'OBSERVATION', summary: 'No switch guidance was seen.' } } }, behaviour: [{ id: 'R-01', status: 'ISSUE', summary: 'No response.', evidence: ['wallet:1'], limitations: [] }] });
  assert.equal(check(modules, 'WR-05').status, 'OBSERVATION');
  assert.equal(check(report({ behaviour: [{ id: 'R-01', status: 'ISSUE', summary: 'No response.', evidence: ['wallet:1'], limitations: [] }] }), 'WR-05').status, 'NOT_EVALUATED');
});

test('isolated rejection and four-second delay scenarios require their measured outcomes', () => {
  const error = (scenario: any) => check(report({ observation: { scenarios: { error_recovery: scenario } } }), 'WR-06').status;
  assert.equal(error({ attempted: true, fresh_context: true, error_seen: true, recovery_available: true }), 'PASS');
  assert.equal(error({ attempted: true, fresh_context: true, error_seen: true, recovery_available: false }), 'ISSUE');
  assert.equal(error({ attempted: true, fresh_context: true, error_seen: false }), 'UNKNOWN');
  assert.equal(error({ attempted: false, fresh_context: true }), 'UNKNOWN');
  const waiting = (scenario: any) => check(report({ observation: { scenarios: { waiting_feedback: scenario } } }), 'WR-07').status;
  assert.equal(waiting({ attempted: true, user_action: 'click', observed_ms: 4_000, feedback_visible: true }), 'PASS');
  assert.equal(waiting({ attempted: true, user_action: 'click', observed_ms: 4_000, feedback_visible: false, changed_after_release: true }), 'ISSUE');
  assert.equal(waiting({ attempted: true, user_action: 'click', observed_ms: 4_000, feedback_visible: false, changed_after_release: false }), 'UNKNOWN');
  assert.equal(waiting({ attempted: true, user_action: null, observed_ms: 4_000, feedback_visible: false, changed_after_release: true }), 'UNKNOWN');
  assert.equal(waiting({ attempted: true, user_action: 'click', observed_ms: 3_999, feedback_visible: false, changed_after_release: true }), 'UNKNOWN');
  assert.equal(waiting({ attempted: false, fresh_context: true }), 'UNKNOWN');
});

test('RPC duplicate, in-flight and batch checks exclude failed, injected and harness rows', () => {
  const duplicate = rpc({ trace_request_id: 'http:2', started_ms: 150, duration_ms: 250 });
  const modules = report({ observation: { network: { ...completeTrace.network, rpc: [rpc(), duplicate] } } });
  assert.equal(check(modules, 'RE-01').status, 'ISSUE');
  assert.equal(check(modules, 'RE-02').status, 'OBSERVATION');
  assert.equal(check(report({ observation: { network: { ...completeTrace.network, rpc: [rpc(), { ...duplicate, result_kind: 'error' }] } } }), 'RE-01').status, 'PASS');
  assert.equal(check(report({ observation: { network: { ...completeTrace.network, rpc: [rpc(), { ...duplicate, injected_scenario: true }] } } }), 'RE-01').status, 'PASS');
  const batch = report({ observation: { network: { initial_window_complete: true, rpc: [rpc({ batch: true, batch_size: 2 }), rpc({ batch: true, batch_size: 2, request_id: 2 })] } } });
  assert.equal(check(batch, 'RE-03').status, 'OBSERVATION');
  assert.equal(check(batch, 'RE-01').status, 'ISSUE');
});

test('RPC timing, batch counts and idle polling remain descriptive and require their windows', () => {
  const calls = [rpc({ batch: true, batch_size: 2, trace_request_id: 'http:1' }), rpc({ batch: true, batch_size: 2, trace_request_id: 'http:1', request_id: 2, method: 'eth_getBalance', fingerprint: 'balance' })];
  const modules = report({ observation: { network: { initial_window_complete: true, rpc: calls, idle_window_ms: 20_000 } } });
  assert.equal(check(modules, 'RE-04').status, 'OBSERVATION');
  assert.equal(check(modules, 'RE-06').status, 'OBSERVATION');
  assert.equal(check(modules, 'RE-05').status, 'PASS');
  const idleRows = [1, 2, 3].map((n) => rpc({ phase: 'idle', started_ms: n * 7000, trace_request_id: `idle:${n}` }));
  assert.equal(check(report({ observation: { network: { rpc: idleRows, idle_window_ms: 20_000 } } }), 'RE-05').status, 'OBSERVATION');
  assert.equal(check(report({ observation: { network: { rpc: idleRows, idle_window_ms: 19_999 } } }), 'RE-05').status, 'OBSERVATION');
  assert.equal(check(report({ observation: { network: { rpc: [], idle_window_ms: 19_999 } } }), 'RE-05').status, 'UNKNOWN');
});

test('Monad scope, provenance, Multicall and endpoint capability evidence are explicit', () => {
  const nonMonad = report({ chainVerification: { monad_scope: 'NOT_APPLICABLE', observed_chain_id: 1 } });
  assert.equal(check(nonMonad, 'MI-01').status, 'NOT_APPLICABLE');
  assert.equal(check(nonMonad, 'MI-02').status, 'NOT_APPLICABLE');
  assert.equal(check(nonMonad, 'MI-09').status, 'NOT_APPLICABLE');
  const modules = report({
    observation: completeTrace,
    chainVerification: { monad_scope: 'VERIFIED_CHAIN_ID', observed_chain_id: 143, rpc_chain_id: 143, conflicts: [] },
    discovery: {
      contracts: [{ address: '0x0000000000000000000000000000000000000001', evidence: [{ source: 'rpc_call_target', evidence_ref: 'rpc:1' }] }],
      multicalls: [{ status: 'decoded', targets: ['0x0000000000000000000000000000000000000002'], evidence_ref: 'rpc:2' }],
    },
    independentAnalysis: { chain_id: 143, endpoint: 'https://rpc.monad.xyz', contracts: [{ address: '0x0000000000000000000000000000000000000001', is_contract: true, proxy: { kind: 'none_detected' }, code_prefix: '0x6000' }], rpc_trace: [
      { id: 1, method: 'eth_getBlockByNumber', params: ['safe'], result: { block_number: '0x1' } },
      { id: 2, method: 'eth_getBlockByNumber', params: ['finalized'], error: { code: -32602 } },
    ] },
  });
  assert.equal(check(modules, 'MI-01').status, 'PASS');
  assert.equal(check(modules, 'MI-04').status, 'OBSERVATION');
  assert.equal(check(modules, 'MI-05').details.addresses[0].sources[0], 'rpc_call_target');
  assert.equal(check(modules, 'MI-06').status, 'PASS');
  assert.equal(check(modules, 'MI-07').status, 'OBSERVATION');
  assert.equal(check(modules, 'MI-10').status, 'OBSERVATION');
  assert.deepEqual(check(modules, 'MI-10').details.block_tags, { finalized: 'unsupported_or_failed', safe: 'supported' });
});

test('report links module issues to fixed recommendations and resolvable evidence references', () => {
  const behaviour = [{ id: 'R-01', key: 'wrong_network_handling', title: 'Wrong network handling', scope: 'monad' as const, status: 'ISSUE' as const, summary: 'Observed mismatch had no recovery path.', evidence: ['wallet chain 1, target chain 143'], recommendation: null, limitations: [] }];
  const final: any = {
    observation_report: { observation: { dom: { walletless_gate: { surface_observed: true, blocked: true, language_supported: true } } }, evidence: [], analysis: { capabilities: { web3_to_web2: { decision: 'REVISE', metrics: [] }, monad: { decision: 'NOT_APPLICABLE', network: {}, metrics: [] } }, findings: [], unknown_gaps: [] } },
    chain_verification: { monad_scope: 'NOT_APPLICABLE' }, discovery: { contracts: [], chain_findings: [] }, independent_monad_analysis: null, chain_findings: [], decision: 'REVISE', decision_reasons: [],
  };
  const result = buildReport({
    jobId: 'test-job', request: { url: 'https://site.example' }, finalUrl: 'https://site.example', title: 'Site', httpStatus: 200, final,
    initialCalls: 0, laterCalls: 0, walletRequests: [], exploration: { interactions: 0, outcomes: {}, unique_states: 0, controls_found: 0, scroll_stop: null },
    safety: { violation: false, blocked_requests: 0, blocked_websockets: 0, blocked_destinations: 0, blocked_navigations: 0, denied_clicks: 0, signatures: 0, broadcasts: 0 },
    replaySteps: 0, analyzedAddresses: new Set(), warnings: [], tasks: [], endpoints: [], gasReviews: [], gasFindings: [], behaviour,
  });
  const walletless = result.modules!.web2_readiness.checks.find((row: any) => row.id === 'WR-01')!;
  assert.equal(walletless.status, 'ISSUE');
  assert.equal(walletless.recommendation_id, 'recommendation:WR-01');
  const recommendation = result.recommendations.find((row) => row.id === walletless.recommendation_id)!;
  assert.deepEqual(recommendation.evidence_refs, walletless.evidence_refs);
  assert.ok(recommendation.fix.length > 0 && recommendation.impact.type === 'potential');
});

