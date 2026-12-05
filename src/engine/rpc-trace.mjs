export const POLLING_METHODS = Object.freeze(new Set(['eth_blockNumber', 'eth_getBlockByNumber', 'eth_feeHistory', 'eth_gasPrice']));

export function matchRpcPayload(payload, requestId) {
  const payloads = Array.isArray(payload) ? payload : [payload];
  return payloads.find((item) => item?.id !== undefined && item.id === requestId) || (payloads.length === 1 ? payloads[0] : null);
}

export function annotateRpcRows(rows) {
  const sorted = [...rows].sort((a, b) => a.started_ms - b.started_ms);
  const previous = new Map();
  for (const row of sorted) {
    const last = previous.get(row.fingerprint);
    const interval_ms = last ? Math.max(0, row.started_ms - last.started_ms) : null;
    row.polling = Boolean(last && POLLING_METHODS.has(row.method) && interval_ms >= 800);
    row.interval_ms = interval_ms;
    row.duplicate = Boolean(last && !row.polling && interval_ms < 800);
    row.parallel_group = null;
    row.independent = false;
    previous.set(row.fingerprint, row);
  }
  return sorted;
}
