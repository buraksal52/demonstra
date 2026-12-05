// CONTROLLED: calls made while exploring locate contracts but never count as measurements.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModules } from '../src/modules.ts';

test('discovery-only RPC rows do not create or change metric results', async () => {
  const mods = await loadModules();
  const call = (fingerprint: string, extra = {}) => ({ method: 'eth_call', fingerprint, params: [{ to: `0x${'bb'.repeat(20)}` }], duration_ms: 5, batch: false, batch_size: 1, endpoint: 'https://rpc.example', ...extra });
  const observation = { target_url: 'https://dapp.example', dom: {}, wallet: { requests: [] }, network: { rpc: [call('a'), call('b', { discovery_only: true, batch: true, batch_size: 3 })] } };
  const status = (id: string) => mods.reportFromObservation(observation).analysis.capabilities.monad.metrics.find((m: any) => m.metric_id === id).status;
  assert.equal(status('M-03'), 'UNKNOWN');
  assert.equal(status('M-04'), 'UNKNOWN');
  const final = await mods.analyzeDiscoveredDapp({ observationReport: { target_url: 'x', observation: { ...observation, network: { chain_id: 1, rpc: observation.network.rpc } } } });
  assert.equal(final.discovery.contracts.length, 1);
});
