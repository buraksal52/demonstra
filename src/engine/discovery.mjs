import { MONAD_CHAIN_IDS } from './catalog.mjs';
import { decodeMulticall, MULTICALL3 } from './multicall.mjs';

const ADDRESS_RE = /^0x[0-9a-f]{40}$/i;
const normalize = (value) => typeof value === 'string' && ADDRESS_RE.test(value) ? value.toLowerCase() : null;
const TRANSACTION_METHODS = new Set(['eth_sendTransaction', 'eth_signTransaction', 'wallet_sendTransaction']);
const CHAIN_METHODS = new Set(['eth_chainId', 'net_version']);

export function discoverContracts(observation, userInput = {}) {
  const found = new Map();
  const multicalls = [];
  const add = (value, source, evidence_ref, extra = {}) => {
    const address = normalize(value);
    if (!address) return;
    const existing = found.get(address) || { address, evidence: [] };
    existing.evidence.push({ source, evidence_ref, ...extra });
    found.set(address, existing);
  };
  const wallet = observation?.wallet?.requests || [];
  wallet.forEach((request, index) => {
    const params = request.params;
    const tx = Array.isArray(params) ? params.find((item) => item && typeof item === 'object') : null;
    const target = tx?.to || request.transaction_target;
    const data = tx?.data || tx?.input || null;
    if (!target) return;
    const ref = `wallet:${request.request_id || index}`;
    const callData = data ? { selector: /^0x[0-9a-f]{8}/i.test(data) ? data.slice(0, 10).toLowerCase() : null, calldata: data } : {};
    // Only a request to send or sign a transaction names a transaction target; a read routed through the wallet is a call.
    if (!TRANSACTION_METHODS.has(request.method)) { add(target, 'wallet_call_target', ref, { method: request.method, ...callData }); return; }
    add(target, 'wallet_transaction_target', ref, { method: request.method });
    if (data) add(target, 'wallet_calldata_target', ref, { method: request.method, ...callData });
    else if (request.transaction_selector) add(target, 'wallet_calldata_target', ref, { method: request.method, selector: request.transaction_selector });
  });
  for (const [index, call] of (observation?.network?.rpc || []).entries()) {
    const params = call.params;
    const object = Array.isArray(params) ? params.find((item) => item && typeof item === 'object') : null;
    // chain_id is attached only when that very endpoint answered eth_chainId to the page.
    const chain = Number.isInteger(call.endpoint_chain_id) ? { chain_id: call.endpoint_chain_id } : {};
    if (object?.to) add(object.to, 'rpc_call_target', `rpc:${call.trace_request_id ?? call.request_id ?? index}`, { method: call.method, calldata: object.data || object.input || null, endpoint: call.endpoint, ...chain });
    if (object?.to && String(object.to).toLowerCase() === MULTICALL3) {
      const data = object.data || object.input || null;
      const decoded = decodeMulticall(data);
      const evidence_ref = `rpc:${call.trace_request_id ?? call.request_id ?? index}:multicall`;
      multicalls.push({ status: decoded ? 'decoded' : 'unsupported', selector: typeof data === 'string' && /^0x[0-9a-f]{8}/i.test(data) ? data.slice(0, 10).toLowerCase() : null, targets: (decoded || []).map((item) => item.target), evidence_ref });
      for (const [n, inner] of (decoded || []).entries()) add(inner.target, 'multicall_target', `rpc:${call.trace_request_id ?? call.request_id ?? index}:multicall:${n}`, { method: call.method, via: inner.via, selector: inner.data.slice(0, 10), endpoint: call.endpoint, ...chain });
    }
    if (call.method === 'eth_getCode' && Array.isArray(params)) add(params[0], 'rpc_code_target', `rpc:${call.trace_request_id ?? call.request_id ?? index}`, { method: call.method, endpoint: call.endpoint, ...chain });
  }
  for (const [index, tx] of (observation?.network?.transactions || []).entries()) {
    if (tx?.to) add(tx.to, 'observed_transaction_target', `transaction:${tx.hash || index}`, { hash: tx.hash || null, input: tx.input || tx.data || null });
  }
  for (const [index, address] of (userInput.contract_addresses || []).entries()) add(address, 'user_supplied', `user:contract:${index}`, { provenance: 'user_supplied' });
  // A chain the page asks the wallet for is intent, not observation, and is kept apart.
  const requested = [];
  for (const request of wallet) {
    if (request.source === 'harness' || !['wallet_switchEthereumChain', 'wallet_addEthereumChain'].includes(request.method)) continue;
    const id = Number.parseInt(Array.isArray(request.params) ? request.params[0]?.chainId : undefined, 16);
    if (Number.isSafeInteger(id) && !requested.some((r) => r.chain_id === id)) requested.push({ chain_id: id, method: request.method, outcome: request.outcome ?? null });
  }
  const chainCandidates = [];
  if (Number.isInteger(observation?.network?.chain_id)) chainCandidates.push({ chain_id: observation.network.chain_id, source: 'browser_observation' });
  for (const id of observation?.network?.chain_ids || []) if (Number.isInteger(id)) chainCandidates.push({ chain_id: id, source: 'browser_observation' });
  for (const request of wallet) if (request.source !== 'harness' && CHAIN_METHODS.has(request.method) && Number.isInteger(request.chain_id)) chainCandidates.push({ chain_id: request.chain_id, source: 'wallet_observation' });
  const distinctChainIds = [...new Set(chainCandidates.map((candidate) => candidate.chain_id))];
  const chain_id = distinctChainIds.length === 1 ? distinctChainIds[0] : null;
  const observedNetwork = chain_id === MONAD_CHAIN_IDS.mainnet ? 'monad-mainnet' : chain_id === MONAD_CHAIN_IDS.testnet ? 'monad-testnet' : chain_id === null ? 'UNKNOWN' : 'non-monad-evm';
  return {
    schema_version: 'demonstra.discovery.v1',
    chain_id,
    network: observedNetwork,
    chain_hint: Number.isInteger(userInput.chain_id) ? { chain_id: userInput.chain_id, source: 'user_supplied' } : null,
    chain_evidence: chainCandidates,
    requested_chains: requested,
    chain_conflict: distinctChainIds.length > 1,
    multicalls: multicalls.sort((a, b) => a.evidence_ref.localeCompare(b.evidence_ref)),
    contracts: [...found.values()].map((contract) => ({ ...contract, evidence: contract.evidence.sort((a, b) => `${a.source}:${a.evidence_ref}`.localeCompare(`${b.source}:${b.evidence_ref}`)) })).sort((a, b) => a.address.localeCompare(b.address)),
    user_inputs: { chain_id: Number.isInteger(userInput.chain_id) ? userInput.chain_id : null, contract_addresses: (userInput.contract_addresses || []).map(normalize).filter(Boolean) }
  };
}
