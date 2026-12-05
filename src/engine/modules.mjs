const specs = {
  web2_readiness: [
    ['WR-01', 'Walletless accessibility', 'general', []],
    ['WR-02', 'Authentication alternatives', 'general', []],
    ['WR-03', 'Technical jargon', 'general', []],
    ['WR-04', 'Signature transparency', 'general', []],
    ['WR-05', 'Wrong network handling', 'general', ['R-01']],
    ['WR-06', 'Error recovery', 'general', []],
    ['WR-07', 'Waiting and feedback', 'general', []],
    ['W3-06', 'Fee transparency', 'general', ['W3-06']],
    ['R-02', 'Unsolicited wallet requests', 'general', ['R-02']],
    ['W3-03', 'Wallet connection', 'general', ['W3-03']],
    ['W3-04', 'Network switching', 'general', ['W3-04']],
  ],
  rpc_efficiency: [
    ['RE-01', 'Duplicate requests', 'general', ['M-03']],
    ['RE-02', 'In-flight duplication', 'general', ['M-03']],
    ['RE-03', 'Batch duplication', 'general', ['M-03']],
    ['RE-04', 'Batch utilization', 'general', ['M-04']],
    ['RE-05', 'Polling frequency', 'general', []],
    ['RE-06', 'RPC latency', 'general', ['M-05']],
    ['RE-07', 'RPC failure analysis', 'general', ['R-03']],
    ['RE-08', 'Unbatched reads', 'general', ['R-05']],
  ],
  monad_intelligence: [
    ['MI-01', 'Chain identity', 'monad', []],
    ['MI-02', 'Public RPC dependency', 'monad', ['R-04']],
    ['MI-03', 'Block tag usage', 'general', []],
    ['MI-04', 'Multicall3 decoding', 'general', []],
    ['MI-05', 'Contract discovery and provenance', 'general', []],
    ['MI-06', 'Bytecode at call targets', 'general', ['M-02']],
    ['MI-07', 'Proxy and implementation', 'general', []],
    ['MI-08', 'EIP-7702 delegation', 'general', []],
    ['MI-09', 'Gas-limit headroom', 'monad', ['M-07']],
    ['MI-10', 'Read-only RPC capabilities', 'monad', []],
  ],
};

const unevaluated = (id, title, module, scope, legacy_ids) => ({
  id, title, module, scope, status: 'NOT_EVALUATED', severity: null,
  summary: 'Not evaluated: this check has no collected evidence in this run.', scenario: 'synthetic_wallet',
  evidence_refs: [], details: {}, legacy_ids, recommendation_id: null, limitations: ['No check-specific evidence was collected.'],
});

function legacy(metrics, ids) { return metrics.find((item) => ids.includes(item.metric_id)); }
function fromMetric(check, metric) {
  if (!metric || metric.status === 'NOT_EVALUATED') return check;
  return { ...check, status: metric.status, summary: metric.summary, evidence_refs: metric.evidence_refs ?? [], details: metric.details ?? {}, limitations: metric.evidence?.availability === 'missing' ? ['Evidence was incomplete or unavailable.'] : [] };
}

/** Maps already collected deterministic results into the additive module contract. */
export function mapModules({ behaviour = [], web3Metrics = [], monadMetrics = [], chainVerification = {} } = {}) {
  const result = Object.fromEntries(Object.entries(specs).map(([module, rows]) => [module, { checks: rows.map(([id, title, scope, legacyIds]) => unevaluated(id, title, module, scope, legacyIds)) }]));
  const allMetrics = [...web3Metrics, ...monadMetrics];
  for (const { checks } of Object.values(result)) for (let i = 0; i < checks.length; i += 1) {
    const check = checks[i];
    if (check.id === 'MI-01') {
      const scope = chainVerification.monad_scope;
      const status = scope === 'VERIFIED_CHAIN_ID' ? 'PASS' : scope === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : scope === 'REQUESTED_NOT_OBSERVED' ? 'OBSERVATION' : 'UNKNOWN';
      checks[i] = { ...check, status, summary: `Chain verification: ${scope ?? 'UNKNOWN'}.`, details: { observed_chain_id: chainVerification.observed_chain_id ?? null, requested_chain_ids: chainVerification.requested_chain_ids ?? [], rpc_chain_id: chainVerification.rpc_chain_id ?? null, conflicts: chainVerification.conflicts ?? [] }, evidence_refs: scope === 'UNKNOWN' ? [] : ['chain_verification'] };
      continue;
    }
    if (check.id === 'WR-05') {
      const found = behaviour.find((item) => item.id === 'R-01');
      if (found) checks[i] = { ...check, status: found.status, summary: found.summary, evidence_refs: found.evidence ?? [], limitations: found.limitations ?? [] };
      continue;
    }
    const metric = legacy(allMetrics, check.legacy_ids);
    if (metric) checks[i] = fromMetric(check, metric);
  }
  return result;
}
