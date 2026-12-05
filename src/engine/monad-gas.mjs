// Gas-limit headroom on Monad. Monad charges the gas LIMIT, and receipts and traces report the limit as gasUsed,
// so actual consumption is not observable. The only available reference is a replayed estimate at the parent block,
// whose reliability is tested here. Nothing identifies who chose a limit (dApp, wallet or script).
export const GAS_CRITERIA = Object.freeze({ min_samples: 20, min_senders: 5, max_samples: 30, windows: 10, window_blocks: 100, stable_within: 0.1, min_reliable_share: 0.9, min_median_headroom: 0.3, min_p25_headroom: 0.2 });

const hex = (n) => `0x${n.toString(16)}`;
const num = (v) => (typeof v === 'string' && /^0x[0-9a-f]+$/i.test(v) ? Number.parseInt(v, 16) : null);
const quantile = (sorted, q) => sorted[Math.floor((sorted.length - 1) * q)];

export function judgeSamples(samples, criteria = GAS_CRITERIA) {
  const reliable = samples.filter((s) => s.reliable);
  const senders = new Set(reliable.map((s) => s.from)).size;
  const base = { samples: samples.length, reliable_samples: reliable.length, distinct_senders: senders };
  if (reliable.length < criteria.min_samples) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'too_few_reliable_samples', ...base };
  if (reliable.length / samples.length < criteria.min_reliable_share) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'estimates_not_reliable_enough', ...base };
  if (senders < criteria.min_senders) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'too_few_distinct_senders', ...base };
  const headroom = reliable.map((s) => s.limit / s.estimate - 1).sort((a, b) => a - b);
  const stats = { median_headroom: Math.round(quantile(headroom, 0.5) * 1000) / 1000, p25_headroom: Math.round(quantile(headroom, 0.25) * 1000) / 1000, p75_headroom: Math.round(quantile(headroom, 0.75) * 1000) / 1000 };
  const large = stats.median_headroom >= criteria.min_median_headroom && stats.p25_headroom >= criteria.min_p25_headroom;
  return { status: large ? 'REVIEW_SUGGESTED' : 'NO_RECOMMENDATION', ...base, ...stats };
}

export async function analyzeGasHeadroom({ client, address, criteria = GAS_CRITERIA, budget_ms = 30_000 }) {
  // A contract reached mostly through other contracts can need thousands of reads; the job has a deadline.
  const deadline = Date.now() + budget_ms;
  let cut = false;
  const late = () => { cut ||= Date.now() >= deadline; return cut; };
  const target = String(address).toLowerCase();
  const head = num(await client.request('eth_blockNumber', []));
  const hashes = new Map();
  for (let w = 0; w < criteria.windows && hashes.size < criteria.max_samples * 3 && !late(); w += 1) {
    const to = head - 5 - w * criteria.window_blocks;
    const logs = await client.request('eth_getLogs', [{ address: target, fromBlock: hex(to - criteria.window_blocks + 1), toBlock: hex(to) }]).catch(() => []);
    for (const log of logs) if (log.transactionHash) hashes.set(log.transactionHash, true);
  }
  const samples = [];
  for (const hash of hashes.keys()) {
    if (samples.length >= criteria.max_samples || late()) break;
    const tx = await client.request('eth_getTransactionByHash', [hash]).catch(() => null);
    if (!tx || String(tx.to).toLowerCase() !== target || !tx.input || tx.input === '0x') continue; // only direct calls
    const receipt = await client.request('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (num(receipt?.status) !== 1) continue;
    const parent = num(tx.blockNumber) - 1;
    const call = { from: tx.from, to: tx.to, data: tx.input, value: tx.value };
    const estimate = num(await client.request('eth_estimateGas', [call, hex(parent)]).catch(() => null));
    const limit = num(tx.gas);
    if (!estimate || !limit) { samples.push({ hash, from: tx.from, limit, estimate: null, reliable: false, why: 'no_estimate_at_parent' }); continue; }
    // Reliability: the estimate is stable a few blocks earlier, and the call really succeeds with that much gas.
    const earlier = num(await client.request('eth_estimateGas', [call, hex(parent - 3)]).catch(() => null));
    const stable = earlier !== null && Math.abs(earlier - estimate) / estimate <= criteria.stable_within;
    const replays = await client.request('eth_call', [{ ...call, gas: hex(estimate) }, hex(parent)]).then(() => true, () => false);
    // The transaction succeeded with `limit`: a larger estimate is demonstrably wrong for this sample.
    const plausible = estimate <= limit;
    samples.push({ hash, from: tx.from, limit, estimate, selector: tx.input.slice(0, 10), reliable: stable && replays && plausible, why: !plausible ? 'estimate_exceeds_successful_limit' : !stable ? 'estimate_unstable' : replays ? null : 'call_fails_at_estimate' });
  }
  const judged = judgeSamples(samples, criteria);
  if (cut && judged.status === 'INSUFFICIENT_EVIDENCE') judged.reason = 'time_budget_exhausted';
  return {
    schema_version: 'demonstra.gas-headroom.v1', address: target, scanned_blocks: criteria.windows * criteria.window_blocks, latest_block: head,
    criteria, ...judged, time_budget_exhausted: cut, examples: samples.filter((s) => s.reliable).slice(0, 5).map(({ hash, limit, estimate, selector }) => ({ hash, limit, estimate, selector })),
    limitations: [
      'Actual gas consumption is not observable on Monad: receipts and traces report the limit.',
      'The estimate replays each call on the state before its block; earlier transactions in the same block are not applied.',
      'It cannot be shown who set a limit: the application, the wallet or an automated sender.',
      'Only direct, successful calls to contracts that emit events in the scanned blocks are sampled.'
    ]
  };
}

export function gasFinding(review) {
  if (review.status !== 'REVIEW_SUGGESTED') return null;
  const pct = (v) => `${Math.round(v * 100)}%`;
  return {
    finding_id: `chain:gas-headroom:${review.address}`, metric_id: 'M-07', severity: 'medium',
    what: `Recent direct calls to this contract set a gas limit a median ${pct(review.median_headroom)} above a replayed estimate.`,
    where: review.address,
    why: 'Monad charges the gas limit, so unused headroom is paid by the sender. Whether the application, the wallet or another sender chose these limits is not shown.',
    evidence: review.examples.map((e) => `tx:${e.hash} limit=${e.limit} estimate=${e.estimate}`),
    fix: 'Check how your client sets the gas limit for these calls. If your application sets it, derive it from eth_estimateGas with a deliberately chosen, smaller buffer and test it against reverting cases. If wallets set it, no change in your application is implied.',
    impact: { type: 'potential', claim: 'Lower fees for senders if the limit is chosen by your application; savings are not measured.', samples: review.reliable_samples, senders: review.distinct_senders, median_headroom: review.median_headroom },
    measurement_limitations: review.limitations
  };
}
