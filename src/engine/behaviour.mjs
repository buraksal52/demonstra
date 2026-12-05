// Wallet and RPC behaviour checks (2026-12-04). They are separate from the historical 20-metric catalog.
// Deterministic, evidence-quoting, and silent where the evidence does not carry a judgement.
import { MULTICALL3 } from './multicall.mjs';

// Documented Monad mainnet public endpoints (docs.monad.xyz: network information, RPC limits, RPC providers).
export const MONAD_PUBLIC_HOSTS = Object.freeze(['rpc.monad.xyz', 'rpc1.monad.xyz', 'rpc2.monad.xyz', 'rpc3.monad.xyz', 'rpc-mainnet.monadinfra.com']);
export const BURST = Object.freeze({ window_ms: 50, min_reads: 4 });
export const FAILURE_RULE = Object.freeze({ min_failures: 3, min_share: 0.2 });

const PROMPTING = new Set(['eth_requestAccounts', 'wallet_requestPermissions', 'personal_sign', 'eth_sign', 'eth_signTypedData_v4', 'eth_sendTransaction', 'wallet_switchEthereumChain', 'wallet_addEthereumChain']);
const SIGNING = new Set(['personal_sign', 'eth_sign', 'eth_signTypedData_v4', 'eth_sendTransaction']);
const SWITCHING = new Set(['wallet_switchEthereumChain', 'wallet_addEthereumChain']);
const WRONG_NETWORK = /\b(wrong|unsupported|incorrect) (network|chain)\b|\bswitch (your )?(wallet )?(network|chain)\b|\b(switch|connect) to monad\b|\bnetwork mismatch\b/i;
const READS = new Set(['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_getStorageAt']);

const check = (id, key, title, scope, status, summary, extra = {}) => ({ id, key, title, scope, status, summary, evidence: [], recommendation: null, limitations: [], ...extra });
const hostOf = (row) => { try { return new URL(row.endpoint).host; } catch { return String(row.endpoint || ''); } };
const urlOf = (row) => `${row.endpoint || ''}${String(row.request_path || '').replace(/[A-Za-z0-9_-]{16,}/g, ':key')}`;
const succeeded = (row) => row.result_kind === 'result' && !(row.http_status >= 400);
const switchTarget = (event) => Number.parseInt(Array.isArray(event.params) ? event.params[0]?.chainId : undefined, 16);

export function wrongNetwork({ target, wallet_chain_id, timeline = [], after_connect }) {
  const make = (status, summary, extra) => check('R-01', 'wrong_network_handling', 'Wrong network handling', target?.chain_id === 143 ? 'monad' : 'general', status, summary, extra);
  if (!target) return make('UNKNOWN', 'The network this application expects is not reliably known, so no judgement is made. Supply a chain ID to evaluate it.');
  if (target.chain_id === wallet_chain_id) return make('NOT_APPLICABLE', 'The synthetic wallet was already on the target network.');
  const connected = timeline.some((e) => e.method === 'eth_requestAccounts' && e.outcome === 'returned');
  if (!connected || !after_connect) return make('UNKNOWN', 'No wallet connection completed, so the reaction to a wrong network was not exercised.');
  const requests = timeline.filter((e) => SWITCHING.has(e.method) && e.source !== 'harness');
  const wording = [after_connect.text, ...(after_connect.controls || [])].join('\n').split('\n').map((l) => l.trim()).filter((l) => l.length <= 120 && WRONG_NETWORK.test(l)).slice(0, 3);
  const evidence = [`wallet chain ${wallet_chain_id}, target chain ${target.chain_id} (${target.source === 'user_supplied' ? 'supplied by you' : 'seen in the page RPC replies'})`,
  ...requests.map((e) => `${e.method} → ${switchTarget(e) || '?'} (${e.outcome})`), ...wording.map((l) => `page text: "${l}"`)];
  const limitations = ['Checked after connecting and, where possible, after typing an amount; a warning shown only at confirmation would not be seen.', 'An application that also works on the wallet\'s network needs no warning.'];
  if (requests.some((e) => switchTarget(e) === target.chain_id)) return make('PASS', 'The application asked the wallet to switch to the target network.', { evidence, limitations });
  if (requests.length || wording.length) return make('PASS', 'The application reacted to the network (a switch request or a network warning was seen).', { evidence, limitations });
  if (target.source !== 'user_supplied') return make('OBSERVATION', 'No switch request or warning was seen. The target was inferred from RPC traffic, and the application may support several networks, so this is not called a problem.', { evidence, limitations });
  return make('ISSUE', 'Connected on a different network than the one you named, the application neither asked to switch nor showed a network warning.', {
    evidence, limitations,
    recommendation: `After connecting, compare the wallet chain ID with ${target.chain_id}; show a clear notice with a switch action (wallet_switchEthereumChain) before enabling the main action. Verify manually with a real wallet.`
  });
}

export function unsolicitedRequests({ timeline = [], observed_before_click_ms = null }) {
  const make = (status, summary, extra) => check('R-02', 'unsolicited_wallet_requests', 'Unsolicited wallet requests', 'general', status, summary, extra);
  const events = timeline.filter((e) => e.source !== 'harness');
  if (!events.length) return make('UNKNOWN', 'The page made no wallet request, so its prompting behaviour was not observed.');
  if (events.some((e) => !Number.isInteger(e.clicks_before))) return make('UNKNOWN', 'The link between clicks and wallet requests was not recorded.');
  const describe = (e) => `${e.method} (${e.outcome}) ${e.clicks_before ? `${Math.round(e.ms_since_click ?? 0)} ms after click ${e.clicks_before}` : `before any click, ${Math.round(e.at_ms ?? 0)} ms after load`}`;
  const limitations = ['Observed on a first visit with a wallet that had not authorised the site; returning visitors may differ.', ...(observed_before_click_ms ? [`The page was watched for about ${Math.round(observed_before_click_ms / 1000)} s before the first click.`] : [])];
  const early = events.filter((e) => PROMPTING.has(e.method) && e.clicks_before === 0);
  if (early.length) return make('ISSUE', 'The page asked the wallet to prompt the user before any interaction.', {
    evidence: early.slice(0, 5).map(describe), limitations,
    recommendation: 'Request accounts, signatures and network changes only in response to a user action; use eth_accounts and eth_chainId for silent state on load.'
  });
  const connect = events.find((e) => e.method === 'eth_requestAccounts');
  const signature = connect && events.find((e) => SIGNING.has(e.method) && e.clicks_before === connect.clicks_before);
  if (signature) return make('OBSERVATION', 'A signature was requested straight after connecting, without a further click.', { evidence: [describe(connect), describe(signature)], limitations });
  return make('PASS', 'No wallet prompt was requested before a user interaction. Silent reads are not counted.', { evidence: events.filter((e) => PROMPTING.has(e.method)).slice(0, 4).map(describe), limitations });
}

/** Why one call failed, as far as the evidence shows. */
export function failureKind(row) {
  if (row.blocked_by_harness) return 'harness';
  if (row.http_status === 429) return 'rate_limited';
  if (row.http_status >= 500) return 'server_error';
  if (row.http_status === 401 || row.http_status === 403) return 'access_refused';
  if (row.http_status >= 400) return 'http_error';
  if (row.result_kind === 'failed') return /ERR_ABORTED/.test(row.failure_text || '') ? 'cancelled' : 'network';
  if (row.result_kind === 'error') {
    // A reverting call or estimate is a normal answer about the call, not an RPC failure.
    if (row.error_code === 3 || /revert/i.test(row.error_message || '') || row.method === 'eth_estimateGas') return null;
    return 'rpc_error';
  }
  return null;
}

export function rpcFailures({ rpc = [] }) {
  const make = (status, summary, extra) => check('R-03', 'rpc_failures', 'RPC failures', 'general', status, summary, extra);
  const counted = rpc.map((row) => ({ row, kind: failureKind(row) }));
  const harness = counted.filter((c) => c.kind === 'harness');
  const app = counted.filter((c) => c.kind !== 'harness');
  const harnessNote = harness.length ? [`${harness.length} calls were blocked by Demonstra's own read-only policy (${[...new Set(harness.map((c) => c.row.method))].slice(0, 4).join(', ')}) and are excluded.`] : [];
  if (!app.length) return make('UNKNOWN', 'No RPC call reached a server.', { limitations: harnessNote });
  const endpoints = new Map();
  for (const { row, kind } of app) {
    const url = urlOf(row);
    const entry = endpoints.get(url) || { calls: 0, kinds: {}, methods: new Set() };
    entry.calls += 1;
    if (kind) { entry.kinds[kind] = (entry.kinds[kind] || 0) + 1; entry.methods.add(`${row.method}${row.error_code ? ` code ${row.error_code}` : ''}${row.http_status >= 400 ? ` HTTP ${row.http_status}` : ''}`); }
    endpoints.set(url, entry);
  }
  const list = [...endpoints].map(([url, e]) => ({ url, ...e, strong: (e.kinds.rate_limited || 0) + (e.kinds.server_error || 0) + (e.kinds.rpc_error || 0) }));
  const line = (e) => `${e.url}: ${Object.entries(e.kinds).map(([k, n]) => `${n} ${k.replaceAll('_', ' ')}`).join(', ')} of ${e.calls} calls (${[...e.methods].slice(0, 3).join('; ')})`;
  const failing = list.filter((e) => Object.keys(e.kinds).length);
  const limitations = [...harnessNote, 'Access refusals, network errors and cancelled requests can be caused by this headless, restricted browser, so they are not attributed to the application.', 'Rate limits can be triggered by repeated analysis runs.'];
  const issues = list.filter((e) => e.strong >= FAILURE_RULE.min_failures && e.strong / e.calls >= FAILURE_RULE.min_share);
  if (issues.length) return make('ISSUE', 'An endpoint repeatedly answered with rate limiting, server errors or JSON-RPC errors.', {
    evidence: issues.slice(0, 4).map(line), limitations,
    recommendation: 'Reproduce in the browser network panel. Handle these answers explicitly (backoff on 429, fix unsupported methods, surface the failure to the user).'
  });
  if (failing.length) return make('OBSERVATION', 'Some calls failed, but the cause cannot be attributed to the application with enough confidence.', { evidence: failing.slice(0, 4).map(line), limitations });
  const ok = app.filter((c) => succeeded(c.row)).length;
  return ok >= 5 ? make('PASS', `No failure among ${ok} answered calls.`, { limitations }) : make('UNKNOWN', 'Too few answered calls to say anything about failures.', { limitations });
}

export function publicRpc({ rpc = [], observed_chain_id = null }) {
  const make = (status, summary, extra) => check('R-04', 'public_rpc_dependency', 'Public RPC use', 'monad', status, summary, extra);
  if (observed_chain_id !== null && observed_chain_id !== 143) return make('NOT_APPLICABLE', 'The page was observed on another chain.');
  const answered = rpc.filter((row) => !row.blocked_by_harness);
  const isPublic = (row) => MONAD_PUBLIC_HOSTS.includes(hostOf(row));
  const monad = answered.filter((row) => isPublic(row) || row.endpoint_chain_id === 143);
  if (!monad.length) return make('UNKNOWN', 'No call to an endpoint known to serve Monad was observed.');
  const used = monad.filter(isPublic);
  const hosts = (rows) => [...new Set(rows.map(hostOf))];
  const others = hosts(monad.filter((row) => !isPublic(row)));
  const limitations = ['Only endpoints used during this session are visible. A fallback that was not exercised cannot be seen, and its absence is not claimed.', 'Using a public endpoint is not by itself a problem.'];
  if (!used.length) return make('OBSERVATION', 'No documented Monad public endpoint was observed.', { evidence: others.map((h) => `Monad endpoint: ${h}`), limitations });
  return make('OBSERVATION', `${used.length} of ${monad.length} Monad calls went to documented public endpoints.`, {
    evidence: [...hosts(used).map((h) => `public: ${h} (${used.filter((r) => hostOf(r) === h).length} calls)`), ...others.map((h) => `also observed: ${h}`)], limitations,
    recommendation: 'Public Monad endpoints are rate-limited. Check that production traffic is meant to rely on them and that behaviour on HTTP 429 is handled.'
  });
}

export function unbatchedReads({ rpc = [] }) {
  const make = (status, summary, extra) => check('R-05', 'unbatched_rpc_reads', 'Unbatched RPC reads', 'general', status, summary, extra);
  const target = (row) => String(row.params?.[0]?.to ?? '').toLowerCase();
  const reads = rpc.filter((row) => READS.has(row.method) && succeeded(row) && !(row.batch && row.batch_size > 1) && target(row) !== MULTICALL3 && Number.isFinite(row.started_ms));
  if (!reads.length) return make('UNKNOWN', 'No single successful read call was observed.');
  let best = [];
  for (const url of new Set(reads.map(urlOf))) {
    const rows = reads.filter((r) => urlOf(r) === url).sort((a, b) => a.started_ms - b.started_ms);
    for (let i = 0; i < rows.length; i += 1) {
      const burst = rows.slice(i).filter((r) => r.started_ms - rows[i].started_ms <= BURST.window_ms);
      const distinct = [...new Map(burst.map((r) => [r.fingerprint, r])).values()];
      if (distinct.length > best.length) best = distinct;
    }
  }
  const limitations = ['Calls may already share one HTTP/2 connection and run in parallel; no speed or cost gain was measured.', 'Independence of the calls is inferred from their timing; check that none needs another\'s result.'];
  if (best.length < BURST.min_reads) return make('PASS', `No group of ${BURST.min_reads} or more single reads was sent together.`, { limitations });
  const methods = Object.entries(best.reduce((n, r) => ({ ...n, [r.method]: (n[r.method] || 0) + 1 }), {})).map(([m, n]) => `${m} ×${n}`);
  const monad = best[0].endpoint_chain_id === 143 || MONAD_PUBLIC_HOSTS.includes(hostOf(best[0]));
  return {
    ...make('OBSERVATION', `${best.length} different read calls were sent separately within ${BURST.window_ms} ms to one endpoint.`, {
      evidence: [`${urlOf(best[0])}: ${methods.join(', ')}`], limitations,
      recommendation: `Consider a JSON-RPC batch, or Multicall3 (${MULTICALL3}) for the eth_call reads among them, and measure before and after. This is a possible improvement, not a measured defect.`
    }), scope: monad ? 'monad' : 'general'
  };
}

export function behaviourChecks(input) {
  return [wrongNetwork(input), unsolicitedRequests(input), rpcFailures(input), publicRpc(input), unbatchedReads(input)];
}
