import { MONAD_CHAIN_IDS, MONAD_METRICS, STATUS, WEB3_METRICS, DECISIONS, MONAD_SOURCES } from './catalog.mjs';

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const ref = (e, fallback) => e?.evidence_ref || e?.evidence_id || fallback;
const validEvidence = (e) => e && typeof e === 'object' && typeof e.evidence_ref === 'string' && ['direct', 'inference', 'documentation'].includes(e.kind) && ['available', 'missing', 'unsupported', 'ambiguous', 'stale', 'failed'].includes(e.availability);
const result = (id, key, category, status, summary, evidence_refs, details = {}, basis = 'direct') => ({ metric_id: id, key, category, status, summary, evidence_refs: [...new Set(evidence_refs)].sort(), basis, details });
const measured = (e) => e?.availability === 'available' && e?.kind === 'direct';
export function adaptEvidenceRecords(records = []) {
  const out = {};
  for (const record of records) {
    const key = record?.payload?.metric_key;
    if (!key) continue;
    out[key] = {
      evidence_ref: record.evidence_id || record.evidence_ref || `${key}:unmapped`,
      kind: record.payload?.measurement_kind || 'inference',
      availability: record.availability,
      ...(record.payload || {})
    };
  }
  return out;
}
const boolMetric = (id, key, category, evidence, label) => {
  if (!evidence || evidence.availability !== 'available' || typeof evidence.value !== 'boolean') return result(id, key, category, STATUS.UNKNOWN, `${label} is not directly observable in the supplied evidence.`, [ref(evidence, `${key}:unknown`)], { availability: evidence?.availability || 'missing' });
  return result(id, key, category, evidence.value ? STATUS.PASS : STATUS.ISSUE, evidence.value ? `${label} is supported by direct evidence.` : `${label} is contradicted by direct evidence.`, [ref(evidence, `${key}:direct`)], { observed: evidence.value });
};

function web3Metric(row, evidence) {
  const [id, key, category, label] = row; const e = evidence[key];
  if (key === 'terminology_context') {
    if (!measured(e) || typeof e.explained !== 'boolean') return result(id, key, category, STATUS.UNKNOWN, 'Terminology and contextual explanation were not directly measured.', [ref(e, `${key}:unknown`)], { availability: e?.availability || 'missing' });
    return result(id, key, category, e.explained ? STATUS.PASS : STATUS.ISSUE, e.explained ? 'Detected terminology has contextual explanation.' : 'Detected terminology lacks contextual explanation.', [ref(e, `${key}:direct`)], { explained: e.explained, terms: e.terms || [] });
  }
  if (key === 'journey_friction') {
    if (!measured(e) || !Number.isInteger(e.repeated_events) || !Number.isInteger(e.avoidable_transitions)) return result(id, key, category, STATUS.UNKNOWN, 'Journey event evidence is incomplete.', [ref(e, `${key}:unknown`)], { availability: e?.availability || 'missing' });
    const issue = e.repeated_events > 0 || e.avoidable_transitions > 0;
    return result(id, key, category, issue ? STATUS.ISSUE : STATUS.PASS, issue ? 'Repeated or avoidable journey transitions were measured.' : 'No repeated or avoidable transitions were measured.', [ref(e, `${key}:direct`)], { repeated_events: e.repeated_events, avoidable_transitions: e.avoidable_transitions });
  }
  return boolMetric(id, key, category, e, label);
}

function classifyChain(chainId, networkFamily = 'unknown') {
  if (chainId === MONAD_CHAIN_IDS.mainnet) return { family: 'monad', network: 'mainnet', chain_id: chainId };
  if (chainId === MONAD_CHAIN_IDS.testnet) return { family: 'monad', network: 'testnet', chain_id: chainId };
  if (Number.isInteger(chainId)) return { family: 'other', network: 'other', chain_id: chainId };
  if (networkFamily === 'non_evm') return { family: 'other', network: 'non-evm', chain_id: null };
  return { family: 'unknown', network: 'unknown', chain_id: null };
}

function monadMetric(row, evidence, classification) {
  const [id, key, category, label] = row;
  const e = evidence[key];
  if (classification.family === 'other' && classification.network === 'non-evm') return result(id, key, category, STATUS.NOT_APPLICABLE, 'Monad/EVM metrics are not applicable to a non-EVM target.', ['network_family:non_evm'], { network: classification });
  if (key === 'network_identity') {
    if (classification.family === 'unknown') return result(id, key, category, STATUS.UNKNOWN, 'Network identity is unavailable; Monad-specific scoring is withheld.', ['chain_identity:unknown'], { network: classification });
    if (e?.chain_id !== undefined && e.chain_id !== classification.chain_id) return result(id, key, category, STATUS.ISSUE, 'Observed provider/RPC Chain ID conflicts with the classified network.', [ref(e, `${key}:direct`)], { network: classification, observed_chain_id: e.chain_id });
    return result(id, key, category, STATUS.PASS, classification.family === 'monad' ? `Monad ${classification.network} identity is directly classified from Chain ID ${classification.chain_id}.` : `Non-Monad network identity is directly classified from Chain ID ${classification.chain_id}.`, [ref(evidence.network_identity, 'chain_identity:direct')], { network: classification });
  }
  const generic = new Set(['rpc_provider_detection', 'rpc_efficiency', 'rpc_parallelism_batching', 'observed_latency', 'confirmation_lifecycle']);
  if (classification.family === 'other' && !generic.has(key)) return result(id, key, category, STATUS.NOT_APPLICABLE, 'Monad-specific scoring is not applicable to a non-Monad network.', ['chain_identity:direct'], { network: classification });
  if (classification.family === 'unknown' && !generic.has(key)) return result(id, key, category, STATUS.UNKNOWN, 'Network identity is unavailable; Monad-specific scoring is withheld.', ['chain_identity:unknown'], { network: classification });
  if (key === 'rpc_efficiency') {
    if (!measured(e) || !Number.isInteger(e.total_calls) || !Number.isInteger(e.duplicate_calls)) return result(id, key, category, STATUS.UNKNOWN, 'RPC call trace is unavailable or incomplete; efficiency is not inferred.', [ref(e, `${key}:unknown`)], { availability: e?.availability || 'missing' });
    const issue = e.duplicate_calls > 0;
    return result(id, key, category, issue ? STATUS.ISSUE : STATUS.PASS, issue ? 'Repeated RPC calls were directly measured.' : 'No repeated RPC calls were directly measured.', [ref(e, `${key}:direct`)], { total_calls: e.total_calls, duplicate_calls: e.duplicate_calls, ...(Array.isArray(e.repeats) && e.repeats.length ? { repeats: e.repeats } : {}) });
  }
  if (key === 'observed_latency') {
    if (!measured(e) || !Array.isArray(e.samples_ms) || !e.samples_ms.length || e.samples_ms.some((n) => !Number.isFinite(n) || n < 0)) return result(id, key, category, STATUS.UNKNOWN, 'Latency samples are unavailable; no latency claim is made.', [ref(e, `${key}:unknown`)], { availability: e?.availability || 'missing' });
    const sorted = [...e.samples_ms].sort((a, b) => a - b); const p50 = sorted[Math.floor((sorted.length - 1) * 0.5)]; const p95 = sorted[Math.floor((sorted.length - 1) * 0.95)];
    return result(id, key, category, STATUS.OBSERVATION, 'Latency is reported as an observation, not a Monad protocol guarantee.', [ref(e, `${key}:direct`)], { samples: sorted.length, p50_ms: p50, p95_ms: p95 });
  }
  if (key === 'rpc_provider_detection') {
    if (e?.value === false) return result(id, key, category, STATUS.ISSUE, 'RPC/provider evidence is contradicted by the direct observation.', [ref(e, `${key}:direct`)], { endpoint: e.endpoint || null });
    if (!measured(e) || typeof e.endpoint !== 'string') return result(id, key, category, STATUS.UNKNOWN, 'Provider identity is not directly evidenced.', [ref(e, `${key}:unknown`)], { availability: e?.availability || 'missing' });
    return result(id, key, category, STATUS.PASS, 'RPC endpoint/provider was directly observed.', [ref(e, `${key}:direct`)], { endpoint: e.endpoint });
  }
  return boolMetric(id, key, category, e, label);
}

function decision(metrics, safety = {}) {
  if (safety.invalid_evidence || safety.safety_violation) return 'NO-GO';
  if (metrics.some((m) => m.status === STATUS.ISSUE)) return 'REVISE';
  if (metrics.some((m) => m.status === STATUS.UNKNOWN)) return 'REVISE';
  return 'GO';
}

export function analyze(input = {}) {
  const evidence = Array.isArray(input.evidence) ? adaptEvidenceRecords(input.evidence) : (input.evidence && typeof input.evidence === 'object' ? input.evidence : {});
  const evidenceList = Object.values(evidence);
  const invalid = evidenceList.filter((e) => !validEvidence(e)).map((e) => e?.evidence_ref || 'unknown');
  const chainId = Number.isInteger(input.chain_id) ? input.chain_id : null;
  const classification = classifyChain(chainId, input.network_family);
  const web3 = input.application_family === 'web2'
    ? WEB3_METRICS.map(([id, key, category]) => result(id, key, category, STATUS.NOT_APPLICABLE, 'Web3 interaction metrics are not applicable to a normal Web2 page.', ['application_family:web2'], { application_family: 'web2' }))
    : WEB3_METRICS.map((m) => web3Metric(m, evidence));
  const monad = MONAD_METRICS.map((m) => monadMetric(m, evidence, classification));
  const safety = { invalid_evidence: invalid.length > 0, safety_violation: input.safety_violation === true, invalid_evidence_refs: invalid };
  const capabilities = { web3_to_web2: { metrics: web3, decision: input.application_family === 'web2' ? 'NOT_APPLICABLE' : decision(web3, safety) }, monad: { network: classification, metrics: monad, decision: classification.family === 'other' ? 'NOT_APPLICABLE' : decision(monad, safety), score: classification.family === 'other' ? null : score(monad) } };
  const allMetrics = [...web3, ...monad];
  const findings = buildFindings(allMetrics);
  const unknown_gaps = allMetrics.filter((m) => m.status === STATUS.UNKNOWN).map((m) => ({ metric_id: m.metric_id, evidence_refs: m.evidence_refs, reason: m.summary, measurement_limitations: limitations(m) })).sort((a, b) => a.metric_id.localeCompare(b.metric_id));
  return { schema_version: 'demonstra.analysis.v1', engine: 'deterministic-no-llm', capabilities, safety, findings, unknown_gaps, recommendations: findings, sources: MONAD_SOURCES };
}

function score(metrics) { if (metrics.some((m) => m.status === STATUS.UNKNOWN || m.status === STATUS.NOT_APPLICABLE)) return null; const eligible = metrics.filter((m) => [STATUS.PASS, STATUS.ISSUE, STATUS.OBSERVATION].includes(m.status)); if (!eligible.length) return null; const pass = eligible.filter((m) => m.status === STATUS.PASS).length; return Math.round(pass / eligible.length * 1000) / 10; }

const FINDING_GUIDANCE = Object.freeze({
  'W3-01': ['Visible Web3 terms lack a deterministic contextual explanation.', 'The visible page text containing wallet/network/gas/transaction terms.', 'Users may not understand the action or risk represented by the term.', 'Add adjacent plain-language definitions and preserve the original protocol term.', 'Context comprehension improvement is potential until measured with a controlled usability study.', 'medium'],
  'W3-02': ['Required wallet, network, balance or token prerequisites are not disclosed.', 'Onboarding or transaction-entry UI.', 'Undisclosed prerequisites create avoidable failed attempts.', 'Show prerequisites before the primary action and validate them before opening the wallet.', 'Reduced failed starts is potential; no conversion gain is claimed without an experiment.', 'medium'],
  'W3-03': ['Wallet connection/account state is not handled as observed.', 'Connect-wallet control and provider request flow.', 'Unclear account state blocks safe continuation.', 'Expose connection state, account identity and a recoverable rejected/cancelled state.', 'Fewer dead-end connection attempts is potential.', 'high'],
  'W3-04': ['Network mismatch or switching flow is not handled as observed.', 'Network selector and wallet_switchEthereumChain request.', 'A wrong network can cause rejected or unsafe actions.', 'Detect the required Chain ID from trusted evidence and show switch outcome before continuing.', 'Fewer wrong-network failures is potential; Chain ID from URL alone is insufficient.', 'high'],
  'W3-05': ['Signature, approval and transaction consent steps are not clearly distinguished.', 'Wallet request sequence and transaction confirmation UI.', 'Users need to know whether they are signing data, approving tokens or sending a transaction.', 'Label each consent type and show the relevant target, amount and gas context.', 'Lower consent confusion is potential.', 'high'],
  'W3-06': ['Fee or gas information is incomplete or contradictory.', 'Fee estimate, gas limit and transaction confirmation UI.', 'Users cannot assess cost before consent.', 'Show fee components, estimate basis, limits and post-confirmation actuals where available.', 'Cost transparency improvement is potential unless before/after fee comprehension is measured.', 'high'],
  'W3-07': ['Pending, success or failure feedback is incomplete.', 'Transaction status region and wallet/RPC event timeline.', 'Users may retry or abandon while the first request is still unresolved.', 'Render explicit pending, submitted, confirmed and failed states with stable transaction references.', 'Reduced duplicate retries is potential.', 'medium'],
  'W3-08': ['An observed error lacks a safe recovery path.', 'Error message and retry/help controls.', 'Users can be stranded or repeat an unsafe action.', 'Map known rejection/network/RPC errors to actionable recovery without resubmitting automatically.', 'Recovery completion improvement is potential.', 'high'],
  'W3-09': ['Visible transaction intent does not match the available transaction evidence.', 'Action summary versus wallet transaction payload.', 'A mismatch can mislead users about what they authorize.', 'Display and validate the same recipient, value, calldata purpose and chain in both surfaces.', 'Risk reduction is potential; no security claim is made without payload evidence.', 'critical'],
  'W3-10': ['Repeated or avoidable journey transitions were measured.', 'Controlled browser journey event trace.', 'Extra transitions increase time and abandonment risk.', 'Remove redundant screens/requests and preserve a single recoverable state machine.', 'The measured transition count is direct; user impact remains to be validated in a controlled UX experiment.', 'medium'],
  'M-01': ['Provider/RPC Chain ID conflicts with the classified network.', 'Provider chainChanged/eth_chainId evidence and network classification.', 'Network-specific conclusions are unsafe when identity conflicts.', 'Fail closed, reconcile provider and RPC identity, and require an explicit supported Chain ID.', 'Prevents unsupported network scoring; no performance benefit is claimed.', 'critical'],
  'M-02': ['RPC/provider attribution is contradicted by direct evidence.', 'Observed RPC endpoint/provider trace.', 'Attribution errors invalidate downstream RPC findings.', 'Record endpoint, request path and response status; classify only from direct provider/RPC evidence.', 'Improves evidence traceability; no latency improvement is claimed.', 'high'],
  'M-03': ['Repeated RPC calls were directly measured.', 'RPC request fingerprint trace.', 'Duplicate reads add avoidable latency and load.', 'Deduplicate identical reads per state transition and cache only with an explicit freshness policy.', 'Duplicate count is measured; latency/load reduction must be benchmarked after the fix.', 'medium'],
  'M-04': ['A batching/parallelism opportunity was measured as ineffective.', 'RPC request grouping and batch/parallel trace.', 'Serial independent reads can extend interaction latency.', 'Batch compatible reads or schedule independent reads in parallel, then benchmark the same trace.', 'Any speedup is potential until the controlled before/after benchmark is run.', 'medium'],
  'M-05': ['Observed RPC/interaction latency exceeded the configured observation threshold.', 'Timed RPC response samples.', 'Slow dependencies can extend user-visible wait time.', 'Instrument p50/p95 by method and endpoint; optimize only after isolating provider, network and app wait.', 'The recorded samples are direct; improvement is not guaranteed.', 'medium'],
  'M-06': ['Confirmation lifecycle timing or state handling is deficient.', 'Transaction hash, receipt and confirmation/finality event trace.', 'Users need reliable inclusion/finality feedback before retrying.', 'Track submission, inclusion, receipt and supported finality events with timeout/recovery states.', 'No benefit is claimed without signed/submitted transaction evidence.', 'high'],
  'M-07': ['Monad gas-limit accounting evidence is inconsistent or missing in a claimed Monad flow.', 'Monad transaction fee/gas UI and RPC transaction evidence.', 'Monad-specific fee behavior must not be inferred from generic EVM UI.', 'Expose the gas-limit basis documented for the target network and validate it against transaction evidence.', 'Cost predictability improvement is potential.', 'high'],
  'M-08': ['Reserve-balance/delegated-account constraints are mishandled.', 'Monad account/balance state and relevant transaction flow.', 'Insufficient reserve can prevent otherwise valid actions.', 'Check and explain reserve requirements before submission where the account model applies.', 'Fewer rejected actions is potential; browser-only observation cannot measure reserve state.', 'high'],
  'M-09': ['Execution Events integration is absent or unsupported by available evidence.', 'Full-node Execution Events stream/configuration.', 'Execution-level observability requires node access and cannot be inferred from browser RPC.', 'Mark unsupported without full-node access; validate event stream separately before claiming support.', 'No performance or debugging benefit is claimed without full-node evidence.', 'medium'],
  'M-10': ['A Monad optimization claim lacks direct measured support.', 'Optimization-specific RPC/transaction trace and controlled benchmark.', 'Protocol-specific benefits should be separated from generic EVM behavior.', 'Tie each optimization to a reproducible trace and before/after benchmark.', 'Any gain is potential until measured in the same workload.', 'medium']
});

function limitations(metric) {
  const base = ['Only the supplied evidence package was evaluated.', 'Browser-visible observations do not prove hidden wallet, node or protocol state.'];
  if (metric.metric_id.startsWith('M-09')) base.push('Execution Events require full-node access and are unsupported in browser-only runs.');
  if (metric.metric_id === 'M-06') base.push('No transaction was signed or broadcast by this engine.');
  return base;
}

function buildFindings(metrics) {
  return metrics.filter((m) => m.status === STATUS.ISSUE).map((m) => {
    const guidance = FINDING_GUIDANCE[m.metric_id] || ['Measured issue.', 'Evidence package.', 'The issue may affect correctness or UX.', 'Review the cited evidence and implement a targeted fix.', 'Impact is unmeasured.', 'medium'];
    const measuredImpact = m.metric_id === 'M-03' && Number.isInteger(m.details?.duplicate_calls)
      ? { type: 'measured', duplicate_calls: m.details.duplicate_calls, total_calls: m.details.total_calls }
      : m.metric_id === 'W3-10' && Number.isInteger(m.details?.repeated_events)
        ? { type: 'measured', repeated_events: m.details.repeated_events, avoidable_transitions: m.details.avoidable_transitions }
        : { type: 'potential', claim: guidance[4] };
    const repeats = m.metric_id === 'M-03' ? m.details?.repeats : null;
    const specific = repeats?.length ? {
      what: `Identical RPC requests were repeated: ${repeats.slice(0, 3).map((r) => `${r.method} ×${r.repeats + 1}`).join(', ')}.`,
      where: [...new Set(repeats.slice(0, 3).map((r) => r.url))].join(', '),
      fix: repeats.some((r) => r.while_first_in_flight)
        ? `Share one pending promise per (URL, method, params): ${repeats.reduce((n, r) => n + r.while_first_in_flight, 0)} repeats were sent before the first answer arrived. Confirm in the browser network panel first.`
        : 'Reuse the previous answer for a short, explicit lifetime for reads that cannot change between calls. Confirm in the browser network panel first.'
    } : null;
    return { finding_id: `finding:${m.metric_id}`, metric_id: m.metric_id, what: specific?.what ?? guidance[0], where: specific?.where ?? guidance[1], why: guidance[2], evidence: m.evidence_refs, fix: specific?.fix ?? guidance[3], impact: measuredImpact, severity: guidance[5], measurement_limitations: limitations(m), status: 'proposed' };
  }).sort((a, b) => a.metric_id.localeCompare(b.metric_id));
}
