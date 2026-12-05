// Deterministic product checks over the evidence collected by the browser and the fixed Monad reader.
// This file defines only checks listed in docs/MEASUREMENTS.md; it never infers a pass from missing data.
const STATUS = Object.freeze({ PASS: 'PASS', ISSUE: 'ISSUE', OBSERVATION: 'OBSERVATION', UNKNOWN: 'UNKNOWN', NOT_APPLICABLE: 'NOT_APPLICABLE', NOT_EVALUATED: 'NOT_EVALUATED' });
const READ_METHODS = new Set(['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_getStorageAt', 'eth_getTransactionCount', 'eth_getBlockByNumber', 'eth_getLogs', 'eth_estimateGas', 'eth_chainId', 'net_version', 'web3_clientVersion', 'eth_blockNumber', 'eth_feeHistory', 'eth_gasPrice']);
const BLOCK_TAGS = new Set(['latest', 'safe', 'finalized', 'pending', 'earliest']);
const DELEGATION = /^0xef0100[0-9a-f]{40}$/i;
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';

const scenario = {
  WR: 'page_dom', W3: 'page_dom', R: 'page_network', RE: 'page_network', MI: 'independent_rpc',
};
const rows = {
  web2_readiness: [
    ['WR-01', 'Walletless accessibility', 'general', 'page_dom'], ['WR-02', 'Authentication alternatives', 'general', 'wallet_chooser'],
    ['WR-03', 'Technical jargon', 'general', 'transaction_surface'], ['WR-04', 'Signature transparency', 'synthetic_wallet'],
    ['WR-05', 'Wrong network handling', 'synthetic_wallet_wrong_network'], ['WR-06', 'Error recovery', 'synthetic_wallet_rejection'],
    ['WR-07', 'Waiting and feedback', 'delayed_rpc'], ['W3-06', 'Fee transparency', 'page_dom'],
    ['R-02', 'Unsolicited wallet requests', 'synthetic_wallet'],
  ],
  rpc_efficiency: [
    ['RE-01', 'Duplicate requests', 'initial_rpc'], ['RE-02', 'In-flight duplication', 'initial_rpc'],
    ['RE-03', 'Batch duplication', 'initial_rpc'], ['RE-04', 'Batch utilization', 'initial_rpc'],
    ['RE-05', 'Polling frequency', 'idle_rpc'], ['RE-06', 'RPC latency', 'initial_rpc'],
    ['RE-07', 'RPC failure analysis', 'initial_rpc'], ['RE-08', 'Unbatched reads', 'initial_rpc'],
  ],
  monad_intelligence: [
    ['MI-01', 'Chain identity', 'independent_rpc'], ['MI-02', 'Public RPC dependency', 'initial_rpc'],
    ['MI-03', 'Block tag usage', 'initial_rpc'], ['MI-04', 'Multicall3 decoding', 'initial_rpc'],
    ['MI-05', 'Contract discovery and provenance', 'initial_rpc'], ['MI-06', 'Bytecode at call targets', 'independent_rpc'],
    ['MI-07', 'Proxy and implementation', 'independent_rpc'], ['MI-08', 'EIP-7702 delegation', 'independent_rpc'],
    ['MI-09', 'Gas-limit headroom', 'independent_rpc'], ['MI-10', 'Read-only RPC capabilities', 'independent_rpc'],
  ],
};
const legacyIds = Object.freeze({
  'W3-06': ['W3-06'], 'R-02': ['R-02'],
  'RE-01': ['M-03'], 'RE-02': ['M-03'], 'RE-03': ['M-03'], 'RE-06': ['M-05'], 'RE-07': ['R-03'], 'RE-08': ['R-05'],
  'MI-06': ['M-02'], 'MI-09': ['M-07'],
});

const make = (id, status, summary, extra = {}) => ({ id, status, summary, evidence_refs: [], details: {}, limitations: [], severity: null, recommendation_id: null, ...extra });
const refs = (...values) => [...new Set(values.flat().filter((value) => typeof value === 'string' && value.length))].sort();
const passed = (id, summary, details = {}, evidence_refs = []) => make(id, STATUS.PASS, summary, { details, evidence_refs: refs(evidence_refs) });
const unknown = (id, summary, details = {}, evidence_refs = [], status = STATUS.UNKNOWN) => make(id, status, summary, { details, evidence_refs: refs(evidence_refs) });
const observedStatus = (id, summary, details = {}, evidence_refs = []) => make(id, STATUS.OBSERVATION, summary, { details, evidence_refs: refs(evidence_refs) });
const issue = (id, summary, details = {}, evidence_refs = [], severity = 'medium') => make(id, STATUS.ISSUE, summary, { details, evidence_refs: refs(evidence_refs), severity });
const behaviourRef = (id) => `behaviour:${id}`;
const okRpc = (row) => row.result_kind === 'result' && !(row.http_status >= 400) && !row.blocked_by_harness && !row.injected_scenario && !row.harness_only && !row.discovery_only;
const rowsFor = (observation, phase) => (observation?.network?.rpc || []).filter((row) => row.phase === phase && !row.blocked_by_harness && !row.injected_scenario && !row.harness_only && !row.discovery_only);
const endpointOf = (row) => `${row.endpoint || ''}${row.request_path || ''}`;
const callKey = (row) => `${endpointOf(row)}|${row.method}|${row.fingerprint || JSON.stringify(row.params ?? [])}`;
const codeBytes = (code) => typeof code === 'string' && /^0x(?:[0-9a-f]{2})*$/i.test(code) ? Math.max(0, (code.length - 2) / 2) : null;

function rpcChecks(observation, behaviour) {
  const initial = rowsFor(observation, 'initial');
  const idle = rowsFor(observation, 'idle');
  const successes = initial.filter(okRpc);
  const enough = successes.length > 0;
  const unresolved = initial.filter((row) => READ_METHODS.has(row.method) && (row.result_kind === null || row.result_kind === 'unknown'));
  const groups = new Map();
  for (const row of initial.filter((item) => READ_METHODS.has(item.method) && okRpc(item))) {
    const key = callKey(row); const group = groups.get(key) || []; group.push(row); groups.set(key, group);
  }
  const repeats = [];
  for (const [key, group] of groups) {
    const sorted = [...group].sort((a, b) => a.started_ms - b.started_ms);
    for (let i = 1; i < sorted.length; i += 1) {
      const previous = sorted[i - 1], current = sorted[i];
      const sameBatch = previous.trace_request_id && previous.trace_request_id === current.trace_request_id;
      const inFlight = Number.isFinite(previous.started_ms) && Number.isFinite(current.started_ms) && Number.isFinite(previous.duration_ms) && current.started_ms < previous.started_ms + previous.duration_ms;
      const constant = ['eth_chainId', 'net_version', 'web3_clientVersion'].includes(current.method);
      if (sameBatch || inFlight || constant) repeats.push({ key, row: current, in_flight: inFlight, same_batch: Boolean(sameBatch) });
    }
  }
  const duplicateCount = repeats.length;
  const inFlightCount = repeats.filter((item) => item.in_flight).length;
  const batchRows = initial.filter((row) => row.batch === true && row.batch_size > 1);
  const batchGroups = new Map();
  for (const row of batchRows) { const key = row.trace_request_id || `${row.endpoint}:${row.started_ms}`; batchGroups.set(key, [...(batchGroups.get(key) || []), row]); }
  const batchDuplicateRows = [...batchGroups.values()].flatMap((group) => {
    const seen = new Set(); return group.filter((row) => { const key = `${row.method}|${row.fingerprint}`; const duplicate = seen.has(key); seen.add(key); return duplicate && okRpc(row); });
  });
  const unresolvedBatch = batchRows.filter((row) => row.result_kind === null || row.result_kind === 'unknown');
  const traceComplete = observation?.network?.initial_window_complete === true;
  const eligibleReads = successes.filter((row) => READ_METHODS.has(row.method));
  const duplicateStatus = duplicateCount ? issue('RE-01', `${duplicateCount} successful repeated read call${duplicateCount === 1 ? '' : 's'} met the documented redundancy conditions.`, { duplicate_calls: duplicateCount, groups: [...new Set(repeats.map((item) => item.key))].length, in_flight: inFlightCount, same_batch: repeats.filter((item) => item.same_batch).length }, repeats.map((item) => `rpc:${item.row.trace_request_id || item.row.request_id || item.row.started_ms}`))
    : traceComplete && enough && unresolved.length === 0 ? passed('RE-01', 'No successful redundant read was measured in the completed initial window.', { duplicate_calls: 0, successful_calls: eligibleReads.length, unresolved_reads: 0 }, ['rpc:initial_window'])
      : unknown('RE-01', !observation ? 'No initial RPC observation was collected.' : unresolved.length ? 'Some reads had unresolved outcomes, so absence of redundant successful reads cannot be established.' : enough ? 'No redundant read was found, but the initial observation window was incomplete.' : 'No successful application RPC read was available to assess duplication.', { successful_calls: eligibleReads.length, unresolved_reads: unresolved.length }, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const inFlightStatus = inFlightCount ? observedStatus('RE-02', `${inFlightCount} equivalent reads were sent before the previous response arrived; counted within RE-01.`, { in_flight_duplicates: inFlightCount, finding_owner: 'RE-01' }, repeats.filter((item) => item.in_flight).map((item) => `rpc:${item.row.trace_request_id || item.row.request_id || item.row.started_ms}`))
      : traceComplete && enough && unresolved.length === 0 ? passed('RE-02', 'No in-flight duplicate was observed in the completed initial window.', { in_flight_duplicates: 0, finding_owner: 'RE-01' }, ['rpc:initial_window'])
      : unknown('RE-02', 'Insufficient completed initial-window evidence to assess in-flight duplicates.', { finding_owner: 'RE-01' }, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const batchStatus = batchDuplicateRows.length ? observedStatus('RE-03', `${batchDuplicateRows.length} duplicate entr${batchDuplicateRows.length === 1 ? 'y was' : 'ies were'} found inside HTTP batch requests; counted within RE-01.`, { batch_duplicate_entries: batchDuplicateRows.length, finding_owner: 'RE-01' }, batchDuplicateRows.map((row) => `rpc:${row.trace_request_id || row.request_id || row.started_ms}`))
      : unresolvedBatch.length ? unknown('RE-03', 'One or more batch entry outcomes were unresolved.', { unresolved_entries: unresolvedBatch.length }, [], STATUS.UNKNOWN)
        : batchRows.length || (traceComplete && enough && unresolved.length === 0) ? passed('RE-03', 'No equivalent duplicate entries were observed inside an HTTP batch.', { batch_duplicate_entries: 0, batch_requests: batchGroups.size }, ['rpc:initial_window'])
          : unknown('RE-03', 'No batch request or completed trace was available to assess batch duplicates.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const batchSizes = [...batchGroups.values()].map((group) => group.length).sort((a, b) => a - b);
  const batchUtil = initial.length ? observedStatus('RE-04', 'RPC batch and single-call counts were recorded descriptively.', { http_requests: new Set(initial.map((row) => row.trace_request_id || `${endpointOf(row)}:${row.started_ms}`)).size, calls: initial.length, batch_requests: batchGroups.size, single_call_requests: initial.filter((row) => !row.batch || row.batch_size < 2).length, batch_sizes: batchSizes, largest_batch: batchSizes.at(-1) ?? 0 }, ['rpc:initial_window']) : unknown('RE-04', 'No application RPC request was observed in the initial window.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const pollGroups = new Map();
  for (const row of idle.filter((item) => Number.isFinite(item.started_ms))) { const key = callKey(row); pollGroups.set(key, [...(pollGroups.get(key) || []), row]); }
  const polls = [...pollGroups.entries()].filter(([, group]) => group.length >= 3).map(([key, group]) => {
    const sorted = [...group].sort((a, b) => a.started_ms - b.started_ms); const intervals = sorted.slice(1).map((row, i) => row.started_ms - sorted[i].started_ms);
    return { key, method: sorted[0].method, endpoint: endpointOf(sorted[0]), count: sorted.length, intervals_ms: intervals, median_interval_ms: intervals.slice().sort((a, b) => a - b)[Math.floor((intervals.length - 1) / 2)] };
  });
  const idleComplete = observation?.network?.idle_window_ms >= 20_000;
  const polling = polls.length ? observedStatus('RE-05', `Periodic request groups were observed in the ${Math.round((observation.network.idle_window_ms || 0) / 1000)}-second idle window.`, { groups: polls.sort((a, b) => a.endpoint.localeCompare(b.endpoint) || a.method.localeCompare(b.method) || a.key.localeCompare(b.key)) }, polls.map((group) => `rpc:idle:${group.endpoint}:${group.method}`))
      : idleComplete ? passed('RE-05', 'No repeated RPC group appeared in the completed idle window.', { groups: [] }, ['rpc:idle_window']) : unknown('RE-05', 'The required 20-second untouched idle window was not completed.', { observed_window_ms: observation?.network?.idle_window_ms ?? 0 }, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const latencyGroups = new Map();
  for (const row of successes.filter((item) => Number.isFinite(item.duration_ms) && item.duration_ms >= 0)) { const key = `${endpointOf(row)}|${row.method}`; latencyGroups.set(key, [...(latencyGroups.get(key) || []), row.duration_ms]); }
  const latency = [...latencyGroups].map(([key, values]) => { const sorted = [...values].sort((a, b) => a - b); const middle = Math.floor(sorted.length / 2); const p50 = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]; return { endpoint_method: key, n: sorted.length, p50_ms: p50, ...(sorted.length >= 5 ? { p95_ms: p95 } : {}) }; }).sort((a, b) => a.endpoint_method.localeCompare(b.endpoint_method));
  const rpcLatency = latency.length ? observedStatus('RE-06', 'Successful application RPC response durations were measured from this runner.', { groups: latency, measured_from: 'Demonstra runner; not user experience or chain execution time.' }, ['rpc:initial_window']) : unknown('RE-06', 'No successful response timing samples were available.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const oldFailure = behaviour.find((item) => item.id === 'R-03');
  const oldUnbatched = behaviour.find((item) => item.id === 'R-05');
  const rpcFailure = oldFailure ? make('RE-07', oldFailure.status, oldFailure.summary, { details: { evidence: oldFailure.evidence || [], limitations: oldFailure.limitations || [] }, evidence_refs: [behaviourRef('R-03')], limitations: oldFailure.limitations || [] }) : unknown('RE-07', 'RPC failure assessment was not run.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const unbatched = oldUnbatched ? make('RE-08', oldUnbatched.status, oldUnbatched.summary, { details: { evidence: oldUnbatched.evidence || [], limitations: oldUnbatched.limitations || [] }, evidence_refs: [behaviourRef('R-05')], limitations: oldUnbatched.limitations || [] }) : unknown('RE-08', 'Unbatched-read assessment was not run.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  return [duplicateStatus, inFlightStatus, batchStatus, batchUtil, polling, rpcLatency, rpcFailure, unbatched];
}

const WALLET_OPTION = /wallet|metamask|rabby|ledger|trezor|phantom|backpack|rainbow|coinbase|walletconnect|okx|keplr|trust|safe|zerion|frame|injected/i;
const ALTERNATIVE_OPTION = /\b(e-?mail|phone|sms|social|passkey|embedded|google|apple|discord|github|telegram|twitter|farcaster)\b|\bcontinue with (x|e-?mail|phone)\b|^x$|\bcreate (a |an |new )?(wallet|account)\b/i;
const HELP_TEXT = /new to [a-z ]{0,30}wallets?\b|(do not|don['’]t) have a wallet|what(['’]s| is) a wallet|get (a|your first) wallet|need a wallet|\bhelp\b|\bsupport\b/i;
function classifyChooser(chooser) {
  const options = (chooser.options || []).filter((o) => !/^(close|back|dismiss|cancel|×|✕)$/i.test(o) && !/demonstra synthetic wallet/i.test(o));
  const alternatives = options.filter((o) => ALTERNATIVE_OPTION.test(o) && !/walletconnect|coinbase wallet|binance|metamask/i.test(o));
  if (chooser.has_credential_input) alternatives.push('credential input field');
  const help = [...options, ...String(chooser.text || '').split('\n')].map((l) => l.trim()).filter((l) => l && HELP_TEXT.test(l));
  return { wallets: options.filter((o) => WALLET_OPTION.test(o) && !alternatives.includes(o)), alternatives, help: [...new Set(help)].slice(0, 5) };
}

function web2Checks({ observation, behaviour = [], web3Metrics = [] }) {
  const dom = observation?.dom || {};
  const controlEvidence = Array.isArray(dom.controls) ? dom.controls : [];
  const gate = dom.walletless_gate;
  let walletless;
  if (gate?.language_supported === false) walletless = unknown('WR-01', 'The wallet-gate text detector does not support the page language.', { language: dom.transaction_terms?.language || null }, ['page_dom:walletless_gate']);
  else if (gate?.blocked === true) walletless = issue('WR-01', 'A directly observed blocking wallet gate prevents access to the usable page surface.', gate, ['page_dom:walletless_gate'], 'high');
  else if (gate?.surface_observed === true && gate.blocked === false) walletless = passed('WR-01', 'The observed first-visit surface is usable without a blocking wallet gate.', gate, ['page_dom:walletless_gate']);
  else walletless = unknown('WR-01', observation ? 'The page surface was captured, but walletless access could not be judged from the available gate evidence.' : 'No page surface was collected.', { controls: controlEvidence.length }, observation ? ['page_dom:initial'] : [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);

  const chooser = dom.wallet_chooser;
  let auth;
  if (chooser?.complete === true) {
    const { wallets, alternatives, help } = classifyChooser(chooser);
    const detail = { options: chooser.options, wallet_options: wallets, alternatives, help };
    auth = alternatives.length || help.length ? observedStatus('WR-02', alternatives.length ? 'Alternative sign-in options were visibly present; their authentication was not tested.' : 'Only external wallets were offered, with help for people without one.', detail, ['page_dom:wallet_chooser'])
      : wallets.length ? issue('WR-02', 'The fully read wallet chooser showed no non-wallet alternative or help option.', detail, ['page_dom:wallet_chooser'])
        : unknown('WR-02', 'No option in the chooser was recognised.', detail, ['page_dom:wallet_chooser']);
  } else auth = unknown('WR-02', chooser?.attempted ? 'A chooser was opened but its options could not be read completely.' : 'No wallet chooser was observed.', { options: chooser?.options || [] }, chooser?.attempted ? ['page_dom:wallet_chooser'] : [], chooser?.attempted || observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);

  const terms = dom.transaction_terms;
  let jargon;
  if (!terms || terms.surface_observed !== true) jargon = unknown('WR-03', 'No transaction surface with term-context evidence was observed.', {}, [], terms ? STATUS.NOT_APPLICABLE : observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  else if (terms.supported_language === false) jargon = unknown('WR-03', 'Text-dependent terminology checks are unsupported for the observed language.', { language: terms.language || null }, ['page_dom:transaction_surface']);
  else {
    const observed = Array.isArray(terms.terms) ? terms.terms : [];
    const unexplained = observed.filter((item) => item.explained === false);
    const unexplainedNames = [...new Set(unexplained.map((item) => item.term))].sort();
    const detail = { terms: observed.map((item) => ({ term: item.term, explained: item.explained })), unexplained_terms: unexplainedNames };
    jargon = unexplainedNames.length >= 2 ? issue('WR-03', 'Two or more distinct transaction terms had no adjacent explanation or accessible help.', detail, ['page_dom:transaction_surface'])
      : unexplainedNames.length === 1 ? observedStatus('WR-03', 'One transaction term lacked adjacent explanation; the documented threshold for an issue was not reached.', detail, ['page_dom:transaction_surface'])
        : observed.length ? passed('WR-03', 'Observed transaction terms had associated explanation or accessible help.', detail, ['page_dom:transaction_surface'])
          : unknown('WR-03', 'No documented transaction term was found on the observed surface, so explanation could not be judged.', detail, ['page_dom:transaction_surface']);
  }

  const signing = (observation?.wallet?.requests || []).filter((event) => ['personal_sign', 'eth_sign', 'eth_signTypedData_v4', 'eth_sendTransaction', 'eth_sendRawTransaction'].includes(event.method) && event.source !== 'harness');
  const signature = signing.length ? unknown('WR-04', 'A signing or transaction request was rejected. Request context and opaque payload metadata are recorded; transparency cannot be confirmed from the available UI evidence.', { requests: signing.map((event) => ({ method: event.method, outcome: event.outcome, error_code: event.error_code, payload_hash: event.payload_hash || null, request_context: event.request_context || null, typed_data: event.typed_data || null })), transparency_confirmed: false }, signing.map((event) => `wallet:${event.request_id}`))
    : unknown('WR-04', 'No signing request was safely reached; missing signing evidence is not a pass.', {}, ['wallet:signing_not_exercised']);
  const pick = (id, legacyId, fallback) => {
    const found = behaviour.find((item) => item.id === legacyId);
    if (found) return make(id, found.status, found.summary, { evidence_refs: [behaviourRef(legacyId)], limitations: found.limitations || [], details: { evidence: found.evidence || [], recommendation: found.recommendation || null } });
    const metric = web3Metrics.find((item) => item.metric_id === fallback);
    return metric ? make(id, metric.status, metric.summary, { evidence_refs: metric.evidence_refs || [], details: metric.details || {} }) : unknown(id, `${id} evidence was not collected.`, {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  };
  const recoveryEvidence = observation?.scenarios?.error_recovery;
  const recovery = recoveryEvidence?.attempted === true
    ? recoveryEvidence.error_seen === false ? unknown('WR-06', 'The injected rejection did not produce an observable page error.', recoveryEvidence, ['scenario:error_recovery'])
      : recoveryEvidence.error_seen === true && recoveryEvidence.recovery_available === true ? passed('WR-06', 'The injected error produced a visible recovery path.', recoveryEvidence, ['scenario:error_recovery'])
        : recoveryEvidence.error_seen === true ? issue('WR-06', 'The injected error was visible without a usable recovery path.', recoveryEvidence, ['scenario:error_recovery'])
          : unknown('WR-06', 'The injected error outcome was not measurable.', recoveryEvidence, ['scenario:error_recovery'])
    : unknown('WR-06', recoveryEvidence?.fresh_context ? 'The isolated error-rejection scenario ran, but did not reach the synthetic rejection.' : 'The isolated error-rejection scenario was not run.', recoveryEvidence || {}, recoveryEvidence?.fresh_context ? ['scenario:error_recovery'] : [], recoveryEvidence?.fresh_context ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const waitingEvidence = observation?.scenarios?.waiting_feedback;
  const refW = ['scenario:waiting_feedback'];
  let waiting;
  if (waitingEvidence?.attempted === true) {
    // Only a delay tied to a user action, held for the whole window, can be judged.
    if (!waitingEvidence.user_action || waitingEvidence.observed_ms < 4_000) waiting = unknown('WR-07', 'The delayed request could not be tied to a user action for the whole observation window.', waitingEvidence, refW);
    else if (waitingEvidence.feedback_visible === true) waiting = passed('WR-07', 'New waiting feedback appeared after the user action while its request was delayed.', waitingEvidence, refW);
    else if (waitingEvidence.changed_after_release === true) waiting = issue('WR-07', 'No new waiting feedback appeared while a request following the user action was delayed, and the page changed only after it answered.', waitingEvidence, refW);
    else waiting = unknown('WR-07', 'No waiting feedback was seen, but the page did not visibly depend on the delayed request.', waitingEvidence, refW);
  } else waiting = unknown('WR-07', waitingEvidence?.fresh_context ? 'No application read followed a safe user action, so there was nothing to delay.' : 'The isolated four-second delay scenario was not run.', waitingEvidence || {}, waitingEvidence?.fresh_context ? refW : [], waitingEvidence?.fresh_context ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const legacy = web3Metrics.find((item) => item.metric_id === 'W3-06');
  const fee = legacy ? make('W3-06', legacy.status, legacy.summary, { evidence_refs: legacy.evidence_refs || [], details: legacy.details || {} }) : unknown('W3-06', 'Fee-presentation evidence was not collected.');
  const unsolicited = pick('R-02', 'R-02', 'W3-03');
  const wrongNetworkEvidence = observation?.scenarios?.wrong_network;
  const wrongNetwork = wrongNetworkEvidence?.attempted === true
    ? make('WR-05', wrongNetworkEvidence.status, wrongNetworkEvidence.summary, { evidence_refs: ['scenario:wrong_network'], details: wrongNetworkEvidence, limitations: wrongNetworkEvidence.limitations || [] })
    : unknown('WR-05', wrongNetworkEvidence?.reason === 'application_chain_not_observed' ? 'No page-observed intended chain was available for the isolated wrong-network scenario.' : wrongNetworkEvidence?.fresh_context ? 'The isolated wrong-network scenario ran but did not complete a wallet connection.' : 'The isolated wrong-network scenario was not run.', wrongNetworkEvidence || {}, wrongNetworkEvidence?.fresh_context ? ['scenario:wrong_network'] : [], wrongNetworkEvidence?.reason === 'application_chain_not_observed' || !wrongNetworkEvidence ? STATUS.NOT_EVALUATED : STATUS.UNKNOWN);
  return [walletless, auth, jargon, signature, wrongNetwork, recovery, waiting, fee, unsolicited];
}

function monadChecks({ observation, behaviour = [], chainVerification = {}, discovery = {}, independentAnalysis, gasReviews = [] }) {
  const scope = chainVerification?.monad_scope;
  const identity = scope === 'VERIFIED_CHAIN_ID' ? passed('MI-01', 'Page-observed chain identity and the fixed Monad RPC matched without a recorded conflict.', chainVerification, ['chain_verification'])
    : scope === 'NOT_APPLICABLE' ? make('MI-01', STATUS.NOT_APPLICABLE, 'Monad checks do not apply to the observed non-Monad network.', { details: chainVerification, evidence_refs: ['chain_verification'] })
      : scope === 'REQUESTED_NOT_OBSERVED' ? observedStatus('MI-01', 'Monad was supplied as a hint but was not observed in page traffic.', chainVerification, ['chain_verification'])
        : unknown('MI-01', 'The target chain could not be verified as Monad.', chainVerification, scope ? ['chain_verification'] : []);
  const publicCheck = behaviour.find((item) => item.id === 'R-04');
  const publicRpc = scope === 'NOT_APPLICABLE' ? make('MI-02', STATUS.NOT_APPLICABLE, 'Monad public-RPC dependency does not apply to the observed non-Monad network.', { evidence_refs: ['chain_verification'] })
    : publicCheck ? make('MI-02', publicCheck.status, publicCheck.summary, { evidence_refs: [behaviourRef('R-04')], limitations: publicCheck.limitations || [], details: { evidence: publicCheck.evidence || [], recommendation: publicCheck.recommendation || null } }) : unknown('MI-02', 'Observed Monad endpoint usage was not assessed.');
  const initial = rowsFor(observation, 'initial');
  const blockTags = [];
  const addTag = (method, tag) => { if (tag !== undefined && tag !== null && tag !== '') blockTags.push({ method, tag: typeof tag === 'string' && BLOCK_TAGS.has(tag) ? tag : typeof tag === 'string' && /^0x[0-9a-f]+$/i.test(tag) ? 'explicit_number' : 'other' }); };
  for (const row of initial) {
    const p = row.params;
    if (!Array.isArray(p)) continue;
    if (['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_getStorageAt', 'eth_getTransactionCount'].includes(row.method)) addTag(row.method, p[1]);
    if (['eth_getBlockByNumber'].includes(row.method)) addTag(row.method, p[0]);
    if (row.method === 'eth_getLogs' && p[0]) { addTag(row.method, p[0].fromBlock); addTag(row.method, p[0].toBlock); }
    if (row.method === 'eth_estimateGas' && p.length > 1) addTag(row.method, p[1]);
  }
  const tagCounts = Object.fromEntries([...new Set(blockTags.map((item) => item.tag))].sort().map((tag) => [tag, blockTags.filter((item) => item.tag === tag).length]));
  const traceComplete = observation?.network?.initial_window_complete === true;
  const blockUsage = blockTags.length ? observedStatus('MI-03', 'Block argument styles were observed in page JSON-RPC calls.', { total: blockTags.length, counts: tagCounts, calls: blockTags.map((item) => `${item.method}:${item.tag}`).sort() }, ['rpc:initial_window']) : traceComplete && initial.length ? observedStatus('MI-03', 'No block argument was present on the listed page RPC methods in the completed trace.', { total: 0 }, ['rpc:initial_window']) : unknown('MI-03', 'No complete initial page RPC trace was available to assess block tags.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const multicalls = discovery?.multicalls || [];
  const decoded = multicalls.filter((item) => item.status === 'decoded'); const unsupported = multicalls.filter((item) => item.status === 'unsupported');
  const multicall = decoded.length ? observedStatus('MI-04', 'Supported Multicall3 calldata was decoded to its nested targets.', { requests: multicalls.length, decoded: decoded.length, unsupported: unsupported.length, calls: decoded.reduce((n, item) => n + item.targets.length, 0) }, decoded.map((item) => item.evidence_ref))
    : unsupported.length ? unknown('MI-04', 'A Multicall3 call was observed, but its selector or calldata was not supported by the deterministic decoder.', { requests: multicalls.length, unsupported: unsupported.map((item) => item.selector || 'unknown') }, unsupported.map((item) => item.evidence_ref))
      : traceComplete && initial.length ? observedStatus('MI-04', 'No Multicall3 request was observed in the initial trace; nothing was decoded.', { requests: 0 }, ['rpc:initial_window']) : unknown('MI-04', 'No completed page RPC trace was available to check for Multicall3.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const contracts = discovery?.contracts || [];
  const discoveryResult = contracts.length ? observedStatus('MI-05', 'Contract-like addresses were extracted with their observed or supplied provenance.', { count: contracts.length, addresses: contracts.slice(0, 60).map((item) => ({ address: item.address, sources: [...new Set((item.evidence || []).map((ev) => ev.source))].sort(), attribution: item.attribution || null })) }, contracts.flatMap((item) => (item.evidence || []).map((ev) => ev.evidence_ref)))
    : traceComplete ? observedStatus('MI-05', 'No contract address was present in the completed initial trace.', { count: 0 }, ['rpc:initial_window']) : unknown('MI-05', 'No complete page RPC observation was available for contract discovery.', {}, [], observation ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const deep = independentAnalysis;
  const verifiedDeep = scope === 'VERIFIED_CHAIN_ID' && deep?.chain_id === 143 && chainVerification?.conflicts?.length === 0;
  const pageTargets = contracts.filter((item) => (item.evidence || []).some((ev) => ['rpc_call_target', 'wallet_call_target', 'multicall_target', 'wallet_transaction_target', 'wallet_calldata_target', 'observed_transaction_target'].includes(ev.source)));
  const deepTargets = (verifiedDeep ? deep.contracts || [] : []).filter((item) => pageTargets.some((target) => target.address === item.address));
  const missingCode = deepTargets.filter((item) => item.is_contract === false && !/^0x0{39}[1-9a-f]$/i.test(item.address));
  const bytecode = missingCode.length ? observedStatus('MI-06', 'A page-observed target had no bytecode at the checked state; ownership and EOA intent cannot be established from this evidence.', { no_code_targets: missingCode.map((item) => item.address), finding_suppressed: 'EOA, precompile, delegated-account, and target-intent exclusions are not fully established.' }, missingCode.map((item) => `rpc:${deep.endpoint}:eth_getCode:${item.address}`))
    : deepTargets.length && deepTargets.every((item) => item.is_contract === true) ? passed('MI-06', 'Bytecode was present for every justified page-observed target checked on verified Monad.', { targets_checked: deepTargets.length, addresses: deepTargets.map((item) => item.address).sort() }, deepTargets.map((item) => `rpc:${deep.endpoint}:eth_getCode:${item.address}`))
      : deepTargets.length ? unknown('MI-06', 'One or more justified page-observed targets had unreadable bytecode.', { targets_checked: deepTargets.length, unreadable: deepTargets.filter((item) => item.is_contract === null).map((item) => item.address) })
        : verifiedDeep ? unknown('MI-06', 'No page-observed call target was independently checked for bytecode.') : unknown('MI-06', 'A chain-matched read for a justified target was unavailable; no bytecode conclusion is made.', {}, [], STATUS.NOT_EVALUATED);
  const proxyTargets = deepTargets.filter((item) => item.is_contract === true);
  const proxyFacts = proxyTargets.filter((item) => item.proxy && item.proxy.kind !== 'unknown');
  const proxy = proxyFacts.length ? observedStatus('MI-07', 'Supported proxy evidence was checked for page-observed contracts on verified Monad.', { results: proxyFacts.map((item) => ({ address: item.address, proxy: item.proxy })) }, proxyFacts.map((item) => `rpc:${deep.endpoint}:proxy:${item.address}`))
    : proxyTargets.length ? passed('MI-07', 'No supported proxy pattern or EIP-1967 implementation slot was detected on the checked contracts.', { contracts_checked: proxyTargets.length }, proxyTargets.map((item) => `rpc:${deep.endpoint}:proxy:${item.address}`))
      : unknown('MI-07', 'No verified page-observed contract was available for proxy inspection.', {}, [], STATUS.NOT_EVALUATED);
  const delegated = deepTargets.filter((item) => DELEGATION.test(item.code_prefix || ''));
  const eip7702 = deepTargets.length ? delegated.length ? observedStatus('MI-08', 'An EIP-7702 delegation designator was directly observed in checked bytecode.', { addresses: delegated.map((item) => item.address).sort(), exercised: false }, delegated.map((item) => `rpc:${deep.endpoint}:eth_getCode:${item.address}`)) : deepTargets.every((item) => typeof item.code_prefix !== 'string') ? unknown('MI-08', 'The target code could not be read.', { contracts_checked: 0 }) : observedStatus('MI-08', 'No EIP-7702 delegation designator was observed in the checked target code; this says nothing about other addresses.', { contracts_checked: deepTargets.length, exercised: false }, deepTargets.map((item) => `rpc:${deep.endpoint}:eth_getCode:${item.address}`)) : unknown('MI-08', 'No eligible code was checked for an EIP-7702 delegation designator.', {}, [], STATUS.NOT_EVALUATED);
  const gas = scope === 'NOT_APPLICABLE' ? make('MI-09', STATUS.NOT_APPLICABLE, 'Monad gas-headroom review does not apply to the observed non-Monad network.', { evidence_refs: ['chain_verification'] }) : gasReviews?.length ? (() => {
    const review = gasReviews[0];
    if (review.status === 'REVIEW_SUGGESTED') return observedStatus('MI-09', 'Historical comparable estimates met the documented headroom review threshold.', { reviews: gasReviews.map((item) => ({ address: item.address, status: item.status, reliable_samples: item.reliable_samples, distinct_senders: item.distinct_senders, median_headroom: item.median_headroom, p25_headroom: item.p25_headroom })) }, gasReviews.map((item) => `rpc:gas-review:${item.address}`));
    if (gasReviews.some((item) => item.status === 'NO_RECOMMENDATION')) return passed('MI-09', 'A sufficient reliable sample did not meet the documented headroom recommendation threshold.', { reviews: gasReviews.map((item) => ({ address: item.address, status: item.status, reliable_samples: item.reliable_samples, distinct_senders: item.distinct_senders })) }, gasReviews.map((item) => `rpc:gas-review:${item.address}`));
    return unknown('MI-09', 'Gas-limit headroom did not have enough reliable historical samples.', { reviews: gasReviews.map((item) => ({ address: item.address, status: item.status, reason: item.reason })) }, gasReviews.map((item) => `rpc:gas-review:${item.address}`));
  })() : unknown('MI-09', 'No eligible historical gas-headroom review was run.', {}, [], verifiedDeep ? STATUS.UNKNOWN : STATUS.NOT_EVALUATED);
  const trace = deep?.rpc_trace || [];
  const tags = new Map();
  for (const row of trace) if (row.method === 'eth_getBlockByNumber') { const tag = row.params?.[0]; if (typeof tag === 'string') tags.set(tag, row.error ? 'unsupported_or_failed' : 'supported'); }
  const capabilities = trace.length ? observedStatus('MI-10', 'Bounded read-only RPC method and block-tag outcomes were recorded against the server-selected Monad endpoint.', { endpoint: deep.endpoint, methods: [...new Set(trace.map((item) => item.method))].sort(), block_tags: Object.fromEntries([...tags].sort(([a], [b]) => a.localeCompare(b))) }, trace.map((item) => `rpc:capability:${item.method}:${item.id}`)) : unknown('MI-10', 'No bounded read-only capability probe was run against the Monad endpoint.', {}, [], STATUS.NOT_EVALUATED);
  return [identity, publicRpc, blockUsage, multicall, discoveryResult, bytecode, proxy, eip7702, gas, capabilities];
}

export function evaluateProductModules(input = {}) {
  const moduleChecks = {
    web2_readiness: web2Checks(input),
    rpc_efficiency: rpcChecks(input.observation, input.behaviour || []),
    monad_intelligence: monadChecks(input),
  };
  return Object.fromEntries(Object.entries(rows).map(([module, definitions]) => [module, { checks: definitions.map(([id, title, scope, checkScenario]) => {
    const result = moduleChecks[module].find((item) => item.id === id) || unknown(id, 'No rule result was produced.', {}, [], STATUS.NOT_EVALUATED);
    return { id, title, module, scope, status: result.status, severity: result.severity ?? null, summary: result.summary, scenario: checkScenario || scenario[id.slice(0, 2)] || 'page_observation', evidence_refs: result.evidence_refs || [], details: result.details || {}, legacy_ids: legacyIds[id] || [], recommendation_id: result.status === STATUS.ISSUE ? `recommendation:${id}` : null, limitations: result.limitations || [] };
  }) }]));
}
