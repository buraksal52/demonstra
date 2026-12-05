import { analyzeMonadContracts, MONAD_MAINNET_RPC } from './monad-rpc.mjs';
import { discoverContracts } from './discovery.mjs';
import { reportFromObservation } from './observation.mjs';
import { MONAD_CHAIN_IDS } from './catalog.mjs';
import { MULTICALL3 } from './multicall.mjs';

const MONAD_IDS = Object.values(MONAD_CHAIN_IDS);

const CALL_SOURCES = new Set(['rpc_call_target', 'wallet_call_target', 'multicall_target', 'wallet_transaction_target', 'wallet_calldata_target', 'observed_transaction_target', 'user_supplied']);
const PRIORITY = ['user_supplied', 'wallet_transaction_target', 'multicall_target', 'rpc_call_target', 'wallet_call_target', 'observed_transaction_target', 'rpc_code_target'];

/** Why an address may be spoken of as a Monad address. */
function attribution(contract, observedChainId) {
  const chains = new Set(contract.evidence.map((item) => item.chain_id).filter(Number.isInteger));
  if (chains.has(MONAD_CHAIN_IDS.mainnet)) return 'monad_endpoint';
  if (chains.size) return 'other_chain';
  if (observedChainId === MONAD_CHAIN_IDS.mainnet) return 'monad_page';
  return contract.evidence.some((item) => item.source === 'user_supplied') ? 'user_supplied' : 'unattributed';
}

function chainFindings(deep, observedChainId) {
  const findings = new Map();
  for (const contract of deep.contracts || []) {
    // null means the code read failed: unmeasured, not a finding. Without Monad evidence, missing code is expected.
    const attributed = contract.attribution === 'monad_endpoint' || contract.attribution === 'monad_page' || (contract.attribution === 'user_supplied' && observedChainId === MONAD_CHAIN_IDS.mainnet);
    if (contract.is_contract !== false || !attributed) continue;
    // An eth_getCode lookup is how pages ask "is this a contract?"; it does not make the address a call target.
    if (!(contract.address_evidence || []).some((item) => CALL_SOURCES.has(item.source))) continue;
    findings.set(`chain:code:${contract.address}`, {
      finding_id: `chain:code:${contract.address}`, metric_id: 'M-02', severity: 'high',
      what: 'A call target on Monad has no contract bytecode at the latest state.',
      where: contract.address, why: 'The target may be an EOA, an unavailable deployment, or an incorrect address for the selected chain.',
      evidence: [`rpc:${deep.endpoint}:eth_getCode:${contract.address}`],
      fix: 'Check the application chain configuration and target deployment address before constructing the transaction.',
      impact: { type: 'measured', code_bytes: contract.code_bytes },
      measurement_limitations: ['Address provenance is recorded separately; RPC code presence alone does not identify protocol intent.']
    });
  }
  // gasUsed equal to the limit is NOT a finding: Monad receipts report the limit for every transaction.
  return [...findings.values()];
}

export async function analyzeDiscoveredDapp({ observationReport, userInput = {}, endpoint = MONAD_MAINNET_RPC, scan_recent_blocks = false, max_contracts = 12 } = {}) {
  if (!observationReport?.observation) throw new TypeError('observationReport.observation is required');
  const observation = observationReport.observation;
  // Re-derive from the raw observation so a stored report cannot carry outdated statuses.
  const { evidence, analysis } = reportFromObservation(observation);
  const discovery = discoverContracts(observation, userInput);

  const observed = discovery.chain_id;
  const hint = discovery.chain_hint?.chain_id ?? null;
  const nonEvm = observation.network?.network_family === 'non_evm';
  const conflicts = [];
  if (discovery.chain_conflict) conflicts.push('observed_chain_conflict');
  if (observed !== null && hint !== null && observed !== hint) conflicts.push('observed_vs_user');
  if (nonEvm && discovery.chain_evidence.length) conflicts.push('observed_vs_network_family');
  const nonMonad = nonEvm || (observed !== null && !MONAD_IDS.includes(observed));

  let deep = null;
  let rpcStatus = 'NOT_RUN';
  const rank = (contract) => (contract.address === MULTICALL3 ? PRIORITY.length : Math.min(...contract.evidence.map((item) => PRIORITY.indexOf(item.source)).filter((i) => i >= 0), PRIORITY.length));
  // Addresses seen only on endpoints of another chain are not read on Monad.
  const candidates = discovery.contracts.filter((c) => attribution(c, observed) !== 'other_chain').sort((a, b) => rank(a) - rank(b) || a.address.localeCompare(b.address)).slice(0, max_contracts);
  if (!conflicts.length && !nonMonad) {
    deep = await analyzeMonadContracts({ endpoint, scan_recent_blocks: candidates.length ? scan_recent_blocks : false, targets: candidates.map((contract) => ({
      id: contract.address,
      address: contract.address,
      role: contract.evidence.map((item) => item.source).join(','),
      address_source: contract.evidence.some((item) => item.source === 'user_supplied') ? 'user_supplied' : 'browser_observed',
      address_evidence: contract.evidence,
      attribution: attribution(contract, observed)
    })) });
    const reference = observed ?? hint;
    if (deep.chain_id === null) rpcStatus = 'UNAVAILABLE';
    else if (reference !== null && deep.chain_id !== reference) {
      rpcStatus = 'MISMATCH';
      conflicts.push(observed !== null ? 'observed_vs_rpc' : 'user_vs_rpc');
    } else rpcStatus = reference === null ? 'NO_REFERENCE' : 'MATCH';
    if (rpcStatus === 'MISMATCH' || deep.chain_id !== MONAD_CHAIN_IDS.mainnet) {
      deep = { ...deep, network_identity: deep.chain_id === MONAD_CHAIN_IDS.mainnet ? deep.network_identity : 'NOT_MONAD_MAINNET', contracts: [], transaction: null, reserve_balance: { status: 'NOT_APPLICABLE' }, eip7702: { status: 'NOT_APPLICABLE' } };
    }
  }
  const usable = deep?.chain_id === MONAD_CHAIN_IDS.mainnet && !conflicts.length;
  const findings = usable ? chainFindings(deep, observed) : [];

  // `decision` is the analysis quality of this one target. It is never an MVP release decision.
  const requested = discovery.requested_chains.map((r) => r.chain_id);
  const web3 = analysis.capabilities.web3_to_web2.decision;
  const monad = nonMonad ? 'NOT_APPLICABLE' : analysis.capabilities.monad.decision;
  const reasons = [...conflicts];
  if (nonMonad) reasons.push('non_monad_observation');
  else if (observed === null) reasons.push('monad_chain_not_observed');
  else if (observed !== MONAD_CHAIN_IDS.mainnet) reasons.push('observed_chain_not_monad_mainnet');
  if (rpcStatus !== 'MATCH') reasons.push(`rpc_${rpcStatus.toLowerCase()}`);
  if (deep?.failures?.length) reasons.push('rpc_read_failures');
  if (usable && (!deep.contracts.length || deep.contracts.some((contract) => contract.is_contract !== true))) reasons.push('contract_code_not_confirmed');
  if (findings.length) reasons.push('chain_findings_present');
  if (!['GO', 'NOT_APPLICABLE'].includes(web3)) reasons.push(`web3_analysis_${web3.toLowerCase()}`);
  if (!['GO', 'NOT_APPLICABLE'].includes(monad)) reasons.push(`monad_analysis_${monad.toLowerCase()}`);
  const noGo = web3 === 'NO-GO' || analysis.capabilities.monad.decision === 'NO-GO';

  return {
    schema_version: 'demonstra.final-analysis.v1',
    engine: 'deterministic-no-llm',
    target_url: observationReport.target_url,
    observation_report: { ...observationReport, evidence, analysis },
    discovery,
    chain_verification: { observed_chain_id: observed, user_chain_id: hint, rpc_chain_id: deep?.chain_id ?? null, rpc_status: rpcStatus, conflicts, requested_chain_ids: requested, monad_scope: nonMonad ? 'NOT_APPLICABLE' : usable && observed === MONAD_CHAIN_IDS.mainnet && rpcStatus === 'MATCH' ? 'VERIFIED_CHAIN_ID' : requested.includes(MONAD_CHAIN_IDS.mainnet) ? 'REQUESTED_NOT_OBSERVED' : 'UNKNOWN' },
    independent_monad_analysis: deep,
    chain_findings: findings,
    decision: noGo ? 'NO-GO' : reasons.length ? 'REVISE' : 'GO',
    decision_scope: 'single_target_analysis_quality',
    decision_reasons: reasons,
    safety: { read_only_rpc_only: true, signing: false, broadcasting: false, real_funds_used: false }
  };
}
