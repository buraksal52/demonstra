import { performance } from 'node:perf_hooks';

export const MONAD_MAINNET_RPC = 'https://rpc.monad.xyz';
export const READ_ONLY_METHODS = Object.freeze(new Set([
  'eth_chainId', 'net_version', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getBlockByHash',
  'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_getCode', 'eth_getBalance',
  'eth_getTransactionCount', 'eth_call', 'eth_estimateGas', 'eth_gasPrice', 'eth_feeHistory',
  'eth_getLogs', 'eth_getStorageAt', 'web3_clientVersion'
]));

const hex = (value) => typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value) ? Number.parseInt(value, 16) : null;
const address = (value) => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null;
const selector = (data) => typeof data === 'string' && /^0x[0-9a-f]{8}/i.test(data) ? data.slice(0, 10).toLowerCase() : null;
function traceResult(method, result) {
  if (method === 'eth_getBlockByNumber' || method === 'eth_getBlockByHash') return result && typeof result === 'object' ? { block_number: result.number || null, hash: result.hash || null, transaction_count: Array.isArray(result.transactions) ? result.transactions.length : null } : null;
  if (Array.isArray(result)) return { result_count: result.length };
  if (result && typeof result === 'object') return { keys: Object.keys(result).sort().slice(0, 30) };
  if (typeof result === 'string') return result.length > 512 ? `${result.slice(0, 512)}…` : result;
  return result ?? null;
}

export class MonadRpcClient {
  constructor({ endpoint = MONAD_MAINNET_RPC, timeout_ms = 10000 } = {}) {
    this.endpoint = endpoint;
    this.timeout_ms = timeout_ms;
    this.next_id = 1;
    this.calls = [];
  }

  async request(method, params = []) {
    if (!READ_ONLY_METHODS.has(method)) throw new Error(`read-only policy rejected method: ${method}`);
    const id = this.next_id++;
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout_ms);
    try {
      const response = await fetch(this.endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: controller.signal });
      const body = await response.json().catch(() => null);
      const row = { id, method, ...(method === 'eth_getBlockByNumber' ? { params: [params[0]] } : {}), duration_ms: Math.round(performance.now() - started), http_status: response.status, result: traceResult(method, body?.result), error: body?.error ?? null };
      this.calls.push(row);
      if (!response.ok || body?.error) { const error = new Error(body?.error?.message || `RPC HTTP ${response.status}`); error.code = body?.error?.code || response.status; error.rpc = row; throw error; }
      return body.result;
    } finally { clearTimeout(timer); }
  }

  async batch(requests) {
    if (!Array.isArray(requests) || requests.some((item) => !READ_ONLY_METHODS.has(item.method))) throw new Error('read-only policy rejected batch');
    const payload = requests.map((item) => ({ jsonrpc: '2.0', id: item.id ?? this.next_id++, method: item.method, params: item.params || [] }));
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout_ms);
    let response;
    let body;
    try {
      response = await fetch(this.endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal });
      body = await response.json().catch((error) => { if (controller.signal.aborted) throw error; return null; });
    } finally { clearTimeout(timer); }
    const rows = Array.isArray(body) ? body : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const result = requests.map((item, index) => { const id = item.id ?? payload[index].id; const row = byId.get(id); return { id, method: item.method, result: row?.result ?? null, error: row?.error ?? null, matched_by_id: Boolean(row) }; });
    this.calls.push({ id: 'batch', method: 'batch', batch_size: requests.length, duration_ms: Math.round(performance.now() - started), http_status: response.status, result: result.map((row) => row.result), error: result.some((row) => row.error) ? result.map((row) => row.error) : null });
    if (!response.ok) throw new Error(`RPC batch HTTP ${response.status}`);
    return result;
  }
}

async function safeRequest(client, method, params, failures, diagnostics = null) {
  try { return await client.request(method, params); }
  catch (error) { const row = { method, code: error.code || null, message: String(error.message).slice(0, 240), rpc: error.rpc || null }; if (diagnostics && error.code === 3) diagnostics.push({ ...row, kind: 'expected_probe_revert' }); else failures.push(row); return null; }
}

// EIP-7702 delegation designator: 0xef0100 followed by the 20-byte delegate address.
function delegationDetected(code) { return typeof code === 'string' ? /^0xef0100[0-9a-f]{40}$/i.test(code) : null; }

const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'; // EIP-1967

/** Informational only: whether the address forwards to another contract. */
async function proxyFacts(client, target, code, failures) {
  const minimal = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/i.exec(code);
  let implementation = minimal ? `0x${minimal[1].toLowerCase()}` : null;
  let kind = minimal ? 'eip1167' : null;
  if (!implementation) {
    const slot = await safeRequest(client, 'eth_getStorageAt', [target, IMPLEMENTATION_SLOT, 'latest'], failures);
    if (typeof slot !== 'string' || !/^0x0{24}[0-9a-f]{40}$/i.test(slot) || /^0x0+$/.test(slot)) return typeof slot === 'string' ? { kind: 'none_detected' } : { kind: 'unknown' };
    implementation = `0x${slot.slice(-40).toLowerCase()}`;
    kind = 'eip1967';
  }
  const implementationCode = await safeRequest(client, 'eth_getCode', [implementation, 'latest'], failures);
  return { kind, implementation, implementation_code_bytes: typeof implementationCode === 'string' ? Math.max(0, (implementationCode.length - 2) / 2) : null };
}

function decodeUint256(result) { return typeof result === 'string' && /^0x[0-9a-f]+$/i.test(result) ? BigInt(result).toString() : null; }

async function findRecentTransaction(client, targets, latestBlock, failures) {
  const scanTargets = targets.filter((target) => target.transaction_scan !== false);
  const wanted = new Set(scanTargets.map((target) => target.address.toLowerCase()));
  const latest = hex(latestBlock);
  if (!Number.isInteger(latest)) return null;
  for (let offset = 0; offset <= 30; offset += 1) {
    const blockNumber = `0x${(latest - offset).toString(16)}`;
    const block = await safeRequest(client, 'eth_getBlockByNumber', [blockNumber, true], failures);
    if (!block?.transactions) continue;
    const tx = block.transactions.find((item) => wanted.has(String(item.to || '').toLowerCase()));
    if (tx) return { tx, block };
  }
  const fromBlock = `0x${Math.max(0, latest - 100).toString(16)}`;
  const toBlock = `0x${latest.toString(16)}`;
  for (const target of scanTargets) {
    const logs = await safeRequest(client, 'eth_getLogs', [{ address: target.address, fromBlock, toBlock }], failures);
    const log = Array.isArray(logs) ? logs.find((item) => item?.transactionHash) : null;
    if (log?.transactionHash) {
      const tx = await safeRequest(client, 'eth_getTransactionByHash', [log.transactionHash], failures);
      const block = await safeRequest(client, 'eth_getBlockByHash', [log.blockHash, false], failures);
      if (tx) return { tx, block: block || { number: log.blockNumber, timestamp: null }, source: 'event-log' };
    }
  }
  return null;
}

export async function analyzeMonadContracts({ endpoint = MONAD_MAINNET_RPC, targets, scan_recent_blocks = true } = {}) {
  const client = new MonadRpcClient({ endpoint });
  const failures = [];
  const probe_reverts = [];
  const chainIdHex = await safeRequest(client, 'eth_chainId', [], failures);
  const chain_id = hex(chainIdHex);
  const latestBlock = await safeRequest(client, 'eth_blockNumber', [], failures);
  // Bounded endpoint capability probes required by MI-10; these are independent of page traffic.
  for (const tag of ['latest', 'safe', 'finalized']) await safeRequest(client, 'eth_getBlockByNumber', [tag, false], failures);
  const gasPriceHex = await safeRequest(client, 'eth_gasPrice', [], failures);
  const gas_price_wei = decodeUint256(gasPriceHex);
  const normalizedTargets = [...new Map((targets || []).map((target) => [address(target.address), { ...target, address: address(target.address) }]).filter(([key]) => key)).values()];
  const contracts = [];
  for (const target of normalizedTargets) {
    const code = await safeRequest(client, 'eth_getCode', [target.address, 'latest'], failures);
    const balance = await safeRequest(client, 'eth_getBalance', [target.address, 'latest'], failures);
    const nonce = await safeRequest(client, 'eth_getTransactionCount', [target.address, 'latest'], failures);
    const totalSupply = await safeRequest(client, 'eth_call', [{ to: target.address, data: '0x18160ddd' }, 'latest'], failures, probe_reverts);
    const estimate = await safeRequest(client, 'eth_estimateGas', [{ from: '0x0000000000000000000000000000000000000001', to: target.address, data: '0x18160ddd' }], failures, probe_reverts);
    const codeHex = typeof code === 'string' ? code : null;
    const proxy = codeHex && codeHex !== '0x' ? await proxyFacts(client, target.address, codeHex, failures) : null;
    contracts.push({
      ...target,
      proxy,
      code_bytes: codeHex ? Math.max(0, (codeHex.length - 2) / 2) : null,
      code_prefix: codeHex ? codeHex.slice(0, 42) : null,
      is_contract: codeHex === null ? null : codeHex !== '0x',
      native_balance_wei: decodeUint256(balance),
      transaction_count: hex(nonce),
      total_supply_raw: decodeUint256(totalSupply),
      estimate_gas: hex(estimate),
      calldata_probe: { method: 'totalSupply()', selector: '0x18160ddd', result_kind: totalSupply ? 'result' : 'unavailable' }
    });
  }
  let recent = scan_recent_blocks ? await findRecentTransaction(client, normalizedTargets, latestBlock, failures) : null;
  if (!recent) {
    for (const target of normalizedTargets) {
      if (!target.known_transaction_hash) continue;
      const tx = await safeRequest(client, 'eth_getTransactionByHash', [target.known_transaction_hash], failures);
      const receipt = await safeRequest(client, 'eth_getTransactionReceipt', [target.known_transaction_hash], failures);
      if (tx) { recent = { tx, block: { number: receipt?.blockNumber || null, timestamp: null }, source: 'preserved-read-only-evidence' }; break; }
    }
  }
  let transaction = null;
  if (recent?.tx?.hash) {
    const receipt = await safeRequest(client, 'eth_getTransactionReceipt', [recent.tx.hash], failures);
    const tx = await safeRequest(client, 'eth_getTransactionByHash', [recent.tx.hash], failures);
    const gas_limit = hex(tx?.gas ?? recent.tx.gas);
    const gas_used = hex(receipt?.gasUsed);
    transaction = {
      hash: recent.tx.hash,
      from: recent.tx.from,
      to: recent.tx.to,
      value_wei: decodeUint256(tx?.value ?? recent.tx.value),
      gas_limit,
      gas_used,
      gas_utilization: gas_limit && gas_used !== null ? Math.round(gas_used / gas_limit * 10000) / 10000 : null,
      calldata: { selector: selector(tx?.input ?? recent.tx.input), bytes: typeof (tx?.input ?? recent.tx.input) === 'string' ? Math.max(0, ((tx?.input ?? recent.tx.input).length - 2) / 2) : null },
      receipt_status: hex(receipt?.status),
      receipt_block: hex(receipt?.blockNumber),
      inclusion_observed: Boolean(receipt?.blockNumber),
      finality_latency_ms: null,
      finality_status: 'UNKNOWN_NO_SUBMISSION_TIMESTAMP'
    };
    transaction.observation_source = recent.source || 'bounded-recent-chain-scan';
    const matchedTarget = normalizedTargets.find((target) => target.address === String(transaction.to || '').toLowerCase());
    transaction.target_provenance = matchedTarget ? { id: matchedTarget.id, address_source: matchedTarget.address_source, address_source_url: matchedTarget.address_source_url, dapp_runtime_address_observed: false } : null;
  }
  const historical = [];
  const latestNumber = hex(latestBlock);
  if (Number.isInteger(latestNumber)) {
    const historicalBlock = `0x${Math.max(0, latestNumber - 100).toString(16)}`;
    for (const target of normalizedTargets) {
      const historicCall = await safeRequest(client, 'eth_call', [{ to: target.address, data: '0x18160ddd' }, historicalBlock], failures, probe_reverts);
      historical.push({ block_tag: historicalBlock, target: target.address, method: 'eth_call(totalSupply)', result_available: Boolean(historicCall), result: decodeUint256(historicCall) });
    }
  }
  const reserve = transaction ? { sender: transaction.from, current_balance_wei: decodeUint256(await safeRequest(client, 'eth_getBalance', [transaction.from, 'latest'], failures)), gas_price_wei, gas_limit: transaction.gas_limit, value_wei: transaction.value_wei, consensus_reserve_observed: false, status: 'INFERENCE_ONLY' } : { status: 'UNKNOWN_NO_TRANSACTION' };
  let eip7702 = { status: 'UNKNOWN_NO_TRANSACTION' };
  if (transaction?.from) {
    const code = await safeRequest(client, 'eth_getCode', [transaction.from, 'latest'], failures);
    eip7702 = { sender: transaction.from, code, delegation_detected: delegationDetected(code), status: typeof code === 'string' ? 'DIRECT_CODE_CHECK_ONLY' : 'UNKNOWN_CODE_UNAVAILABLE' };
  }
  return {
    schema_version: 'demonstra.monad-analysis.v1',
    engine: 'deterministic-read-only-rpc',
    endpoint,
    chain_id,
    network_identity: chain_id === 143 ? 'monad-mainnet' : chain_id === 10143 ? 'monad-testnet' : 'UNKNOWN',
    latest_block: latestNumber,
    gas_price_wei,
    contracts,
    transaction,
    historical,
    reserve_balance: reserve,
    eip7702,
    execution_events: { status: 'UNKNOWN_FULL_NODE_REQUIRED' },
    failures,
    probe_reverts,
    rpc_trace: client.calls,
    evidence_boundary: { dapp_contract_address_source: 'registry_or_documentation_metadata', dapp_runtime_address_observed: false, network_measurements_are_not_dapp_measurements: true, no_signing_or_broadcast: true }
  };
}
