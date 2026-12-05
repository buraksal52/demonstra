export const STATUS = Object.freeze({
  PASS: 'PASS',
  ISSUE: 'ISSUE',
  OBSERVATION: 'OBSERVATION',
  UNKNOWN: 'UNKNOWN',
  NOT_APPLICABLE: 'NOT_APPLICABLE'
});

export const DECISIONS = Object.freeze(['GO', 'REVISE', 'NO-GO']);

export const WEB3_METRICS = Object.freeze([
  ['W3-01', 'terminology_context', 'Clarity', 'Web3 terminology has contextual explanation'],
  ['W3-02', 'onboarding_prerequisites', 'Clarity', 'Wallet, network, balance and token prerequisites are disclosed'],
  ['W3-03', 'wallet_connection', 'Friction', 'Wallet connection and account state are observable'],
  ['W3-04', 'network_switching', 'Friction', 'Network mismatch and switching outcome are observable'],
  ['W3-05', 'consent_steps', 'Clarity', 'Signature, approval and transaction steps are distinguished'],
  ['W3-06', 'fee_transparency', 'Transparency', 'Fee, estimate, gas limit and actual fee are distinguished'],
  ['W3-07', 'progress_feedback', 'Clarity', 'Pending, success and failure states are observable'],
  ['W3-08', 'error_recovery', 'Clarity', 'Errors include a safe recovery path'],
  ['W3-09', 'ui_transaction_match', 'Transparency', 'Visible transaction intent matches available transaction evidence'],
  ['W3-10', 'journey_friction', 'Friction', 'Repeated or avoidable transitions are evidenced']
]);

export const MONAD_METRICS = Object.freeze([
  ['M-01', 'network_identity', 'Identity', 'Chain ID and provider/network identity agree'],
  ['M-02', 'rpc_provider_detection', 'RPC', 'RPC/provider is directly observed and attributable'],
  ['M-03', 'rpc_efficiency', 'RPC', 'Repeated or unnecessary RPC calls are measured'],
  ['M-04', 'rpc_parallelism_batching', 'Performance', 'Batching or parallelism opportunity is measured'],
  ['M-05', 'observed_latency', 'Performance', 'Observed request/interaction latency is measured'],
  ['M-06', 'confirmation_lifecycle', 'Performance', 'Inclusion/finality lifecycle timing is measured'],
  ['M-07', 'monad_gas_limit_accounting', 'Monad', 'Gas-limit-based fee accounting is evidenced'],
  ['M-08', 'reserve_balance', 'Monad', 'Reserve-balance/delegated-account constraints are evidenced'],
  ['M-09', 'execution_events', 'Monad', 'Full-node Execution Events integration is evidenced'],
  ['M-10', 'monad_optimization', 'Monad', 'Measured implementation uses a relevant Monad advantage']
]);

export const MONAD_CHAIN_IDS = Object.freeze({ mainnet: 143, testnet: 10143 });

export const MONAD_SOURCES = Object.freeze([
  'https://docs.monad.xyz/developer-essentials/network-information',
  'https://docs.monad.xyz/developer-essentials/gas-pricing',
  'https://docs.monad.xyz/developer-essentials/reserve-balance',
  'https://docs.monad.xyz/developer-essentials/eip-7702',
  'https://docs.monad.xyz/guides/execution-events/setup',
  'https://docs.monad.xyz/developer-essentials/historical-data',
  'https://docs.monad.xyz/developer-essentials/differences'
]);
