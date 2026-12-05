import test from 'node:test';
import assert from 'node:assert/strict';
import { mapModules } from '../../src/engine/modules.mjs';

test('module mapper preserves positive, negative and missing evidence states', () => {
  const base = mapModules();
  assert.equal(base.web2_readiness.checks.find((c: any) => c.id === 'WR-01')!.status, 'NOT_EVALUATED');
  assert.equal(base.web2_readiness.checks.find((c: any) => c.id === 'WR-04')!.status, 'UNKNOWN');
  const mapped = mapModules({
    observation: { scenarios: { wrong_network: { attempted: true, fresh_context: true, status: 'ISSUE', summary: 'No warning or switch guidance was seen.' } } },
    behaviour: [{ id: 'R-01', status: 'ISSUE', summary: 'No network response.', evidence: ['wallet:1'], limitations: [] }],
    web3Metrics: [{ metric_id: 'W3-06', status: 'PASS', summary: 'Estimate wording was shown.', evidence_refs: ['dom:1'], details: {}, evidence: { availability: 'available' } }],
    monadMetrics: [], chainVerification: { monad_scope: 'NOT_APPLICABLE' },
  });
  assert.equal(mapped.web2_readiness.checks.find((c: any) => c.id === 'WR-05')!.status, 'ISSUE');
  assert.equal(mapped.web2_readiness.checks.find((c: any) => c.id === 'W3-06')!.status, 'PASS');
  assert.equal(mapped.monad_intelligence.checks.find((c: any) => c.id === 'MI-01')!.status, 'NOT_APPLICABLE');
  assert.equal(mapped.rpc_efficiency.checks.find((c: any) => c.id === 'RE-01')!.status, 'UNKNOWN');
});
