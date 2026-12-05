# Measurements

Normative measurement design, not a record of verified results. Each check requires available direct evidence for PASS or ISSUE. Thresholds are design criteria and require validation. OBSERVATION is a fact without a proven defect; UNKNOWN means attempted but insufficient; NOT_EVALUATED means not collected or not run; NOT_APPLICABLE means out of scope.

## Web2 Readiness

Use fresh contexts for walletless, synthetic wallet, wrong-network and isolated fault scenarios. Fault rejection (4001), read-only RPC errors and delayed responses are labelled induced and never count as application RPC traffic. Do not perform real sign-in or signing. Bot challenges, inaccessible screens and insufficient evidence yield UNKNOWN. Text-dependent rules require supported language.

| ID | Check | Measurement / decision |
|---|---|---|
| WR-01 | Walletless Accessibility | Detect an unavoidable wallet gate (blocking modal covering at least 60% or explicit gate with no usable controls); usable surface without gate supports PASS. Account-only pages and dismissible dialogs are not defects. |
| WR-02 | Authentication Alternatives | Classify visible chooser options: email, social, passkey, embedded wallet, external wallet, help. Fully read wallet-only chooser without help supports ISSUE; alternatives support presence only, not working authentication. |
| WR-03 | Technical Jargon | On transaction surfaces identify gas, slippage, approval, signature, nonce, RPC, price impact and bridge. Check inline explanations, accessible help and tooltips. Two distinct unexplained terms support ISSUE; one is OBSERVATION. Exclude navigation and brand names. |
| WR-04 | Signature Transparency | Capture request-time UI context and payload for signing requests arising from safe actions; reject the request. Record opaque hashes, unexplained payload and permit details where available. Missing request is UNKNOWN, not PASS. |
| WR-05 | Wrong Network Handling | With intended chain known and synthetic wallet on another chain, inspect warnings and switch guidance. Do not infer app chain from hints alone. |
| WR-06 | Error Recovery | Induce rejection or read-only RPC failure in isolated contexts; inspect understandable error feedback and recovery options. Label injected evidence. |
| WR-07 | Waiting & Feedback | Observe loading/disabled/status feedback during a controlled four-second delay; report only the observed window. |

Supplementary observations, reported with their own ids: `W3-06` fee estimate wording and `R-02` unsolicited wallet prompts. Wallet connection and network-switch results of the historical catalogue are not product checks. Evidence includes visible text, control state, screenshots, wallet timeline and scenario labels. No OCR-only ISSUE.

## RPC Efficiency

Measure only eligible application HTTP JSON-RPC traffic in the defined initial window. Use a separate 20-second idle window for polling. Exclude harness traffic, policy-blocked calls, independent RPC reads, injected scenarios and discovery-only reload/exploration traffic. Match requests and responses by HTTP request and JSON-RPC ID; canonicalize params and scope duplicates by endpoint. Preserve unresolved calls separately.

| ID | Check | Measurement / decision |
|---|---|---|
| RE-01 | Duplicate requests | Count successful equivalent reads by endpoint, method and canonical params; use only demonstrably redundant groups. Avoid treating mutable state as constant. |
| RE-02 | In-flight duplication | Identify equivalent reads sent before the previous response; classify within RE-01, not a second finding. |
| RE-03 | Batch duplication | Identify equivalent entries in one HTTP batch; classify within RE-01. |
| RE-04 | Batch utilization | Count batches, single calls and batch sizes; descriptive only. |
| RE-05 | Polling frequency | Count periodic reads and intervals in the untouched idle window; descriptive only. |
| RE-06 | RPC latency | Per-endpoint/method observed response durations and sample counts; no attribution to chain execution. |
| RE-07 | RPC failure analysis | Per endpoint, at least three strong failures (429, 5xx, RPC errors) and at least 20% failure rate supports ISSUE; fewer failures are observations; zero with at least five answered calls supports PASS. |
| RE-08 | Unbatched reads | Identify groups of distinct eligible single reads within a short window (e.g. 50 ms); observation and potential batching suggestion only. |

Report measured counts and timing only. Do not promise speed, savings or reduced provider load without a separate measurement of the proposed change.

## Monad Intelligence

Pin server-selected read-only Monad RPC; expected chain ID 143. Distinguish page-observed eth_chainId, wallet-requested network, user hint and independent RPC identity. Conflicts suppress unsupported chain-specific conclusions; observed non-Monad means Monad checks are not applicable. Independent reads alone cannot prove target chain identity or app contract ownership.

| ID | Check | Scope / measurement |
|---|---|---|
| MI-01 | Chain identity | Monad: reconcile separate sources; verified scope requires observed 143 and independent RPC 143 without conflict. |
| MI-02 | Public RPC dependency | Monad: observed endpoint host and documented public endpoints, with provenance; observation only. |
| MI-03 | Block tag usage | General EVM: classify explicit block numbers and tags; observation only. |
| MI-04 | Multicall3 decoding | General EVM: decode supported calldata and nested targets; unknown selectors remain unknown. |
| MI-05 | Contract discovery | General EVM: extract addresses with source and attribution; distinguish user hints and traffic targets from app ownership. |
| MI-06 | Bytecode | General EVM: read code at justified call targets; only raise missing-code issue after excluding EOAs, precompiles and delegated-account cases and verifying chain/context. |
| MI-07 | Proxy and implementation | General EVM: supported proxy patterns/storage evidence; avoid inferring upgradeability from missing data. |
| MI-08 | EIP-7702 | General EVM pattern with Monad context: detect delegation designator separately from ordinary contract bytecode; no claim of exercised delegation. |
| MI-09 | Gas-limit headroom | Monad: compare only comparable read-only estimates and observed gas limits when prerequisites hold; no actual consumption or savings claim. |
| MI-10 | Read-only RPC capabilities | Monad: bounded capability probes, supported block tags and errors; report endpoint capability, not app usage. |

Not evaluated externally: confirmation/finality timing, actual gas consumption/refunds, reserve-balance behaviour, execution events, parallel-execution benefits, and unobserved wallet-routed or WebSocket traffic.

## Findings and acceptance

One cause, one finding. Each ISSUE must cite resolvable direct evidence and one fixed-template recommendation (problem, why, evidence, impact, fix, limitations). Severity expresses consequence rather than certainty. Measured impact is an observed count/value; potential impact is explicitly unmeasured. Sort by severity, module and ID. Same evidence and rule version must produce identical results. Test positive, negative, missing and non-applicable conditions; manually confirm real-site issues before claiming them. Keep validation and provenance records separately and do not treat this specification as a test result.
