import { analyze } from './engine.mjs';

const TERMS = ['wallet', 'network', 'chain', 'gas', 'fee', 'approval', 'approve', 'signature', 'sign', 'slippage', 'transaction', 'swap'];
const text = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const has = (value, re) => re.test(text(value));
const evidence = (metric_key, measurement_kind, availability, payload = {}, evidence_ref) => ({
  schema_version: 'evidence.v1',
  evidence_id: evidence_ref || `observation:${metric_key}`,
  evidence_ref: evidence_ref || `observation:${metric_key}`,
  kind: measurement_kind,
  availability,
  payload: { metric_key, measurement_kind, ...payload }
});

// W3-06: promotional wording is not fee information. Only a fee label followed by a non-zero amount, next to a
// transaction form, is evidence of how the interface presents a fee. English labels only.
const FEE_LINE = /\b(?:network fee|gas fee|transaction fee|network cost|gas cost|fee)s?\b\s*:?\s*((?:~|≈|<)?)\s*((?:[$€£₺]\s?\d[\d.,]*)|(?:\d[\d.,]*\s?(?:MON|ETH|BNB|SOL|MATIC|AVAX|USDC|USDT|USD|gwei)\b))/gi;
const ESTIMATE = /\b(estimate|estimated|est\.|max|maximum|up to|gas limit)\b/i;
const ACTION = /^(swap|send|confirm|approve|deposit|withdraw|bridge|stake|mint|buy|sell|review)\b/i;
function feePresentation(domText, controls) {
  // controls come from the same screen as the text (the initial page, or the preview after safe form input)
  const form = controls.some((c) => c.tag === 'input' || c.tag === 'textarea' || c.role === 'textbox') && controls.some((c) => (c.tag === 'button' || c.role === 'button') && ACTION.test(text(c.name)));
  const lines = [...domText.matchAll(FEE_LINE)].filter((m) => Number.parseFloat(m[2].replace(/[^\d.]/g, '')) > 0).map((m) => ({
    text: m[0], qualified: Boolean(m[1]) || ESTIMATE.test(domText.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60))
  }));
  return { form, lines, unqualified: lines.filter((l) => !l.qualified).map((l) => l.text).slice(0, 5) };
}

function direct(metric, value, details = {}) { return evidence(metric, 'direct', 'available', { value, ...details }); }
function unknown(metric, reason, details = {}) { return evidence(metric, 'inference', details.availability || 'missing', { reason, ...details }); }

export function observationToEvidence(observation) {
  const domText = text(observation.dom?.visible_text);
  const controls = observation.dom?.controls || [];
  const walletRequests = (observation.wallet?.requests || []).filter((request) => request.source !== 'harness');
  // Rows marked discovery_only were seen while the page was being driven; they locate contracts but are not measurements.
  const rpc = (observation.network?.rpc || []).filter((r) => r.discovery_only !== true);
  const statuses = observation.dom?.status_text || [];
  const terms = TERMS.filter((term) => domText.toLowerCase().includes(term));
  const preview = observation.dom?.preview; // the form after a synthetic amount was typed, nothing submitted
  const initialFee = feePresentation(domText, controls);
  const fee = preview && !initialFee.unqualified.length ? feePresentation(text(preview.visible_text), preview.controls || []) : initialFee;
  const loadingShown = statuses.some((s) => /pending|loading|processing|confirm/i.test(s));
  const completionShown = statuses.some((s) => /success|completed|confirmed|submitted/i.test(s));
  const errorShown = statuses.some((s) => /error|failed|rejected|retry/i.test(s));
  const retryControl = controls.some((c) => /retry|try again|help|support/i.test(c.name || ''));
  const methods = new Set(walletRequests.map((r) => r.method));
  // A request alone is not an outcome: only a returned call counts as a measured success.
  const returned = new Set(walletRequests.filter((r) => r.outcome === 'returned').map((r) => r.method));
  const rpcDurations = rpc.map((r) => r.duration_ms).filter((n) => Number.isFinite(n) && n >= 0);
  // M-03: repeating a call that failed is a retry, not waste. Only a repeat of an evidenced success, that
  // itself succeeds, counts. A call whose outcome is unknown is neither.
  const succeeded = (r) => r.result_kind === 'result' && !(r.http_status >= 400);
  const failedCall = (r) => r.http_status >= 400 || r.result_kind === 'error' || r.result_kind === 'failed';
  // The same method and parameters sent to another URL (another chain or provider) is a different request.
  // A read of chain state can legitimately change between two calls (Monad blocks are shorter than the window), so
  // it counts only when sent while the first is still in flight. Answers that cannot change count either way.
  const CONSTANT_READS = new Set(['eth_chainId', 'net_version', 'web3_clientVersion']);
  const timed = rpc.some((r) => Object.prototype.hasOwnProperty.call(r, 'duplicate'));
  const previous = new Map();
  let duplicateCalls = 0;
  let failedRepeats = 0;
  // Keys embedded in provider paths must not reach reports.
  const safeUrl = (r) => `${r.endpoint || ''}${String(r.request_path || '').replace(/[A-Za-z0-9_-]{16,}/g, ':key')}`;
  const repeats = new Map();
  for (const r of rpc) {
    const key = `${r.endpoint || ''}${r.request_path || ''}|${r.fingerprint}`;
    const last = previous.get(key);
    const gap = last && Number.isFinite(r.started_ms) && Number.isFinite(last.started_ms) ? r.started_ms - last.started_ms : null;
    const repeat = Boolean(last) && (!timed || (r.duplicate === true && (gap === null || gap < 800)));
    const inFlight = gap !== null && Number.isFinite(last.duration_ms) && gap < last.duration_ms;
    if (repeat && succeeded(last) && succeeded(r) && (CONSTANT_READS.has(r.method) || inFlight)) {
      duplicateCalls += 1;
      const name = `${r.method} ${safeUrl(r)}`;
      const row = repeats.get(name) || { method: r.method, url: safeUrl(r), repeats: 0, while_first_in_flight: 0 };
      row.repeats += 1;
      if (inFlight) row.while_first_in_flight += 1;
      repeats.set(name, row);
    }
    if (repeat && (failedCall(last) || failedCall(r))) failedRepeats += 1;
    previous.set(key, r);
  }
  const successfulCalls = rpc.filter(succeeded).length;
  const failedCalls = rpc.filter(failedCall).length;
  const batchCalls = rpc.filter((r) => r.batch === true && !(r.batch_size < 2)).length;
  const independentCalls = rpc.filter((r) => r.independent === true).length;
  const parallelCalls = rpc.filter((r) => r.parallel_group !== null && r.parallel_group !== undefined).length;
  const endpoint = rpc.find((r) => r.endpoint)?.endpoint || observation.network?.rpc_endpoint || null;
  const chainId = observation.network?.chain_id ?? null;
  const journey = observation.browser_events?.journey || observation.journey || null;
  const prerequisites = observation.dom?.prerequisites;
  const consentMethods = [...methods].filter((method) => ['personal_sign', 'eth_sign', 'eth_signTypedData_v4', 'eth_sendTransaction', 'eth_sendRawTransaction'].includes(method));
  const transactionMatch = observation.wallet?.transaction_match;
  const lifecycle = observation.network?.transaction_lifecycle || observation.browser_events?.transaction_lifecycle;
  const monadEvidence = observation.network?.monad || {};
  const records = [
    unknown('terminology_context', 'Contextual explanation of Web3 terminology was not measured.', { terms, explained: null }),
    prerequisites && typeof prerequisites === 'object' && ['wallet', 'network', 'balance', 'token'].every((key) => typeof prerequisites[key] === 'boolean') ? direct('onboarding_prerequisites', Object.values(prerequisites).every(Boolean), { prerequisites }) : unknown('onboarding_prerequisites', 'DOM presence alone cannot prove prerequisite disclosure completeness.', { observed_terms: terms }),
    returned.has('eth_requestAccounts') ? direct('wallet_connection', true, { methods: [...methods], account_state_observed: true }) : unknown('wallet_connection', 'No successful account connection was observed; an account read or an unanswered request is not a connection.', { methods: [...methods], wallet_available: observation.wallet?.available === true }),
    returned.has('wallet_switchEthereumChain') ? direct('network_switching', true, { methods: [...methods] }) : unknown('network_switching', 'No completed network switch was observed.', { methods: [...methods] }),
    unknown('consent_steps', 'Whether the UI distinguishes consent steps was not measured.', { methods: [...methods], consent_methods: consentMethods }),
    fee.form && fee.unqualified.length ? direct('fee_transparency', false, { fee_lines: fee.unqualified, transaction_form: true }) : unknown('fee_transparency', !fee.lines.length ? 'No fee amount was shown; wording about fees is not fee information.' : !fee.form ? 'A fee amount is shown outside an observed transaction form.' : 'The fee amount carries an estimate or limit qualifier; the full distinction was not measured.', { fee_lines: fee.lines.map((l) => l.text).slice(0, 5), transaction_form: fee.form }),
    loadingShown && completionShown && errorShown ? direct('progress_feedback', true, { loading: true, completion: true, error_feedback: true }) : unknown('progress_feedback', 'Pending, success and failure states were not all observed.', { loading: loadingShown, completion: completionShown, error_feedback: errorShown }),
    errorShown && !retryControl ? direct('error_recovery', false, { error_visible: true, recovery_control: false }) : unknown('error_recovery', errorShown ? 'A help/retry control is visible, but its link to the error and its safety were not measured.' : 'No error state was observed.', { error_visible: errorShown, recovery_control: retryControl }),
    transactionMatch && typeof transactionMatch.value === 'boolean' ? direct('ui_transaction_match', transactionMatch.value, { compared_fields: transactionMatch.compared_fields || [] }) : unknown('ui_transaction_match', 'No safe transaction payload and UI intent pair was observed.'),
    journey?.measured === true && Array.isArray(journey.outcomes) && journey.outcomes.length > 0 && Number.isInteger(journey.repeated_events) && Number.isInteger(journey.avoidable_transitions) ? direct('journey_friction', journey.repeated_events === 0 && journey.avoidable_transitions === 0, { repeated_events: journey.repeated_events, avoidable_transitions: journey.avoidable_transitions, actions: journey.outcomes }) : unknown('journey_friction', 'Repeated or avoidable transitions were not measured.'),
    chainId !== null ? direct('network_identity', true, { chain_id: chainId }) : unknown('network_identity', 'No chain ID was observed from provider or RPC traffic.'),
    endpoint ? direct('rpc_provider_detection', true, { endpoint }) : unknown('rpc_provider_detection', 'No RPC endpoint was observed.'),
    duplicateCalls > 0 || successfulCalls > 1 ? direct('rpc_efficiency', duplicateCalls === 0, { total_calls: successfulCalls, duplicate_calls: duplicateCalls, failed_calls: failedCalls, failed_repeats: failedRepeats, repeats: [...repeats.values()].sort((a, b) => b.repeats - a.repeats || a.method.localeCompare(b.method)).slice(0, 8) }) : unknown('rpc_efficiency', !rpc.length ? 'No RPC trace was observed.' : failedCalls ? 'Too few successful calls: failed calls and their retries do not show unnecessary requests.' : 'Fewer than two successful calls were observed.', { successful_calls: successfulCalls, failed_calls: failedCalls, failed_repeats: failedRepeats }),
    rpc.length && (batchCalls > 0 || independentCalls > 0 || parallelCalls > 0) ? direct('rpc_parallelism_batching', batchCalls > 0 || parallelCalls > 0, { batch_calls: batchCalls, independent_calls: independentCalls, parallel_calls: parallelCalls }) : unknown('rpc_parallelism_batching', 'Insufficient RPC call trace to assess batching or parallelism.'),
    rpcDurations.length ? direct('observed_latency', true, { samples_ms: rpcDurations }) : unknown('observed_latency', 'No response timing samples were observed.'),
    Array.isArray(lifecycle?.samples_ms) && lifecycle.samples_ms.length && lifecycle.samples_ms.every((n) => Number.isFinite(n) && n >= 0) ? direct('confirmation_lifecycle', true, { samples_ms: lifecycle.samples_ms, stages: lifecycle.stages || [] }) : unknown('confirmation_lifecycle', 'No transaction was signed or submitted; confirmation/finality timing is unavailable.'),
    typeof monadEvidence.gas_limit_accounting === 'boolean' ? direct('monad_gas_limit_accounting', monadEvidence.gas_limit_accounting, { source: 'direct-monad-evidence' }) : unknown('monad_gas_limit_accounting', 'Gas-limit accounting was not directly evidenced for Monad.'),
    typeof monadEvidence.reserve_balance === 'boolean' ? direct('reserve_balance', monadEvidence.reserve_balance, { source: 'direct-monad-evidence' }) : unknown('reserve_balance', 'Reserve-balance state was not exposed by the browser observation.'),
    unknown('execution_events', 'Execution Events require full-node access and were not exposed by the browser.' , { availability: 'unsupported' }),
    monadEvidence.optimization && monadEvidence.optimization.monad_specific === true ? direct('monad_optimization', true, { optimization: monadEvidence.optimization }) : unknown('monad_optimization', 'No directly observed Monad-specific optimization.'),
  ];
  return records;
}

export function reportFromObservation(observation) {
  const evidenceRecords = observationToEvidence(observation);
  const chainId = observation.network?.chain_id ?? null;
  const networkFamily = observation.network?.network_family || 'unknown';
  const analysis = analyze({ chain_id: chainId, network_family: networkFamily, application_family: observation.application_family || 'web3', evidence: evidenceRecords, safety_violation: observation.safety?.violation === true });
  return { schema_version: 'demonstra.observation-report.v1', target_id: observation.target_id, target_url: observation.target_url, category: observation.category, observation, evidence: evidenceRecords, analysis };
}
