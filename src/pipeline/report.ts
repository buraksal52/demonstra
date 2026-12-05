import type { JobRequest, ModuleCheck, Recommendation, Report, ReportMetric } from '../contract.ts';
import { REPORT_SCHEMA } from '../contract.ts';
import { mapModules } from '../engine/modules.mjs';
import { buildEvidence } from './evidence.ts';
import { redact, collectSecrets } from '../security/redact.mjs';

const SOURCES: Record<string, string[]> = {
  terminology_context: ['page_dom'], onboarding_prerequisites: ['page_dom'], wallet_connection: ['synthetic_wallet'], network_switching: ['synthetic_wallet'],
  consent_steps: ['synthetic_wallet'], fee_transparency: ['page_dom'], progress_feedback: ['page_dom'], error_recovery: ['page_dom'],
  ui_transaction_match: ['not_collected'], journey_friction: ['not_collected'], network_identity: ['page_network'], rpc_provider_detection: ['page_network'],
  rpc_efficiency: ['page_network'], rpc_parallelism_batching: ['page_network'], observed_latency: ['page_network'], confirmation_lifecycle: ['not_collected'],
  monad_gas_limit_accounting: ['not_collected'], reserve_balance: ['not_collected'], execution_events: ['not_collected'], monad_optimization: ['not_collected'],
};

/** Metrics for which this version collects no input at all. The historical catalog keeps all twenty. */
const NOT_COLLECTED = new Set(['W3-01', 'W3-02', 'W3-05', 'W3-09', 'W3-10', 'M-06', 'M-08', 'M-09', 'M-10']);
const NOT_EVALUATED_NOTE = 'Not evaluated in this version: no input for this metric is collected.';
const MODULE_FIXES: Record<string, string> = {
  'WR-01': 'Keep informational and read-only views available without a wallet; require a wallet only for account-specific actions.',
  'WR-03': 'Add concise inline explanations or accessible help for each unexplained transaction term.',
  'WR-05': 'Show the observed network mismatch and clear switch guidance before the primary action.',
  'W3-06': 'Show the estimated network fee with its amount and unit before the user proceeds.',
  'R-02': 'Request wallet access only after an explicit user action; use silent account and chain reads for initial state.',
  'W3-03': 'Make the wallet connection control and its resulting state clear and accessible.',
  'W3-04': 'Explain the requested network change and its result before enabling network-dependent actions.',
  'RE-01': 'Deduplicate equivalent reads by endpoint, method, and canonical parameters; share an in-flight request where appropriate.',
  'RE-07': 'Handle 429 responses with backoff, investigate repeated 5xx or JSON-RPC errors, and surface endpoint failures clearly.',
};

export interface ReportInput {
  jobId: string; request: JobRequest; finalUrl: string; title: string; httpStatus: number | null;
  final: any; initialCalls: number; laterCalls: number; walletRequests: { method: string; outcome: string; source: string }[];
  exploration: Report['exploration']; safety: Report['safety']; replaySteps: number; analyzedAddresses: Set<string>; warnings: string[];
  tasks: Report['tasks']; endpoints: Report['rpc_endpoints']; gasReviews: Report['gas_reviews']; gasFindings: any[]; behaviour: Report['behaviour'];
  /** Where screenshots of this job are; without it evidence carries no images. */
  jobDir?: string;
}

export function buildReport(input: ReportInput): Report {
  const { final, request } = input;
  const analysis = final.observation_report.analysis;
  const records = new Map<string, any>(final.observation_report.evidence.map((e: any) => [e.payload.metric_key, e]));
  // M-07 is attempted only when a gas review actually ran.
  const skipped = (m: any) => m.status === 'UNKNOWN' && (NOT_COLLECTED.has(m.metric_id) || (m.metric_id === 'M-07' && input.gasReviews.length === 0));
  const metrics = (list: any[]): ReportMetric[] => list.map((m) => ({
    metric_id: m.metric_id, key: m.key, category: m.category, status: skipped(m) ? 'NOT_EVALUATED' : m.status, summary: skipped(m) ? NOT_EVALUATED_NOTE : m.summary, evidence_refs: m.evidence_refs, details: m.details,
    evidence: { kind: records.get(m.key)?.kind ?? 'inference', availability: records.get(m.key)?.availability ?? 'missing', sources: SOURCES[m.key] ?? [] },
  }));
  const modules = mapModules({
    observation: final.observation_report.observation,
    behaviour: input.behaviour,
    web3Metrics: metrics(analysis.capabilities.web3_to_web2.metrics),
    monadMetrics: metrics(analysis.capabilities.monad.metrics),
    chainVerification: final.chain_verification,
    discovery: final.discovery,
    independentAnalysis: final.independent_monad_analysis,
    gasReviews: input.gasReviews,
  }) as NonNullable<Report['modules']>;
  const existingFindingIds = new Map<string, string>([...analysis.findings, ...final.chain_findings, ...input.gasFindings].map((finding: any) => [finding.metric_id, finding.finding_id]));
  for (const module of Object.values(modules)) for (const check of module.checks) {
    const existing = check.legacy_ids.map((id: string) => existingFindingIds.get(id)).find(Boolean);
    if (check.status === 'ISSUE' && existing) check.recommendation_id = existing;
  }
  const moduleRecommendations: Recommendation[] = Object.values(modules).flatMap((module) => module.checks.filter((check: ModuleCheck) => check.status === 'ISSUE' && check.recommendation_id === `recommendation:${check.id}`).map((check: ModuleCheck) => ({
    id: `recommendation:${check.id}`, origin: check.module === 'monad_intelligence' ? 'chain_read' : 'page_metric', metric_id: check.id,
    severity: check.severity ?? 'medium', what: check.title, where: check.evidence_refs.join(', '), why: check.summary,
    fix: MODULE_FIXES[check.id] ?? `Review the cited evidence and address the observed ${check.title.toLowerCase()} condition.`,
    impact: { type: 'potential', claim: 'User or performance impact was not independently measured.' }, evidence_refs: check.evidence_refs,
    limitations: check.limitations.length ? check.limitations : ['Automated evidence should be manually confirmed before release decisions.'],
  })));
  const recommendation = (origin: Recommendation['origin']) => (f: any): Recommendation => ({
    id: f.finding_id, origin, metric_id: f.metric_id, severity: f.severity, what: f.what, where: f.where, why: f.why, fix: f.fix,
    impact: f.impact, evidence_refs: f.evidence ?? [], limitations: f.measurement_limitations ?? [],
  });
  const limitations = [
    'Analysis Engine V1 is REVISE: metrics are not validated against independently labelled real-world data.',
    'The wallet is synthetic. Wallet results do not show compatibility with a real wallet.',
    'No transaction is signed or sent, so confirmation, finality and fee outcomes are not measured.',
    'Only a bounded set of safe controls is explored.',
    'Chain reads describe the queried address on the Monad RPC, not the application\'s runtime behaviour.',
    ...input.warnings,
  ];
  const report: Report = {
    schema_version: REPORT_SCHEMA,
    job_id: input.jobId,
    target: { requested_url: request.url, final_url: input.finalUrl, title: input.title, http_status: input.httpStatus },
    inputs: { chain_id: request.chainId ?? null, contract_addresses: request.contractAddresses ?? [], application_type: request.applicationType ?? 'unknown', network_family: request.networkFamily ?? 'unknown', provenance: 'user_supplied' },
    analysis_quality: { decision: final.decision, decision_scope: 'single_target_analysis_quality', reasons: final.decision_reasons.filter((r: string) => r !== 'chain_findings_present' || modules.monad_intelligence.checks.some((c) => c.id === 'MI-06' && c.status === 'ISSUE')) },
    product_acceptance: { status: 'NOT_ASSESSED', analysis_engine: 'REVISE', note: 'The analysis decision of one target is not a product or MVP acceptance decision.' },
    web3: { decision: analysis.capabilities.web3_to_web2.decision, metrics: metrics(analysis.capabilities.web3_to_web2.metrics) },
    monad: {
      decision: final.chain_verification.monad_scope === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : analysis.capabilities.monad.decision,
      network: analysis.capabilities.monad.network, metrics: metrics(analysis.capabilities.monad.metrics),
    },
    modules,
    chain_verification: final.chain_verification,
    contracts: final.discovery.contracts.slice(0, 60).map((c: any) => {
      const read = (final.independent_monad_analysis?.contracts ?? []).find((r: any) => r.address === c.address);
      return { address: c.address, sources: [...new Set<string>(c.evidence.map((e: any) => e.source))], analyzed: input.analyzedAddresses.has(c.address), attribution: read?.attribution ?? null, is_contract: read?.is_contract ?? null, proxy: read?.proxy ?? null };
    }).sort((a: any, b: any) => Number(b.analyzed) - Number(a.analyzed)),
    tasks: input.tasks,
    rpc_endpoints: input.endpoints,
    gas_reviews: input.gasReviews,
    behaviour: input.behaviour,
    chain_reads: final.independent_monad_analysis ? {
      ...final.independent_monad_analysis,
      // The engine states a fixed address provenance; the product reports the real one per contract.
      evidence_boundary: { address_provenance: 'see contracts[].sources', network_measurements_are_not_dapp_measurements: true, no_signing_or_broadcast: true },
    } : null,
    recommendations: [...analysis.findings.map(recommendation('page_metric')), ...final.chain_findings.map(recommendation('chain_read')), ...input.gasFindings.map(recommendation('chain_read')), ...moduleRecommendations].sort((a, b) => a.metric_id.localeCompare(b.metric_id)),
    unknown_gaps: analysis.unknown_gaps.filter((g: any) => !NOT_COLLECTED.has(g.metric_id) && !(g.metric_id === 'M-07' && input.gasReviews.length === 0)).map((g: any) => ({ metric_id: g.metric_id, reason: g.reason, limitations: g.measurement_limitations })),
    exploration: input.exploration,
    observation: { rpc_calls_initial: input.initialCalls, rpc_calls_later: input.laterCalls, wallet_requests: input.walletRequests, wallet: 'synthetic' },
    safety: input.safety,
    replay: { available: input.replaySteps > 0, steps: input.replaySteps },
    limitations,
  };
  const observation = final.observation_report.observation;
  const built = buildEvidence(modules, report.recommendations, {
    observation, records: final.observation_report.evidence, behaviour: input.behaviour, discovery: final.discovery,
    chainVerification: final.chain_verification, deep: final.independent_monad_analysis, gasReviews: input.gasReviews, jobDir: input.jobDir,
  });
  report.recommendations = built.recommendations;
  report.evidence = built.evidence;
  // The historical metric must not contradict the check that owns the same subject.
  const bytecode = modules.monad_intelligence.checks.find((c) => c.id === 'MI-06');
  if (bytecode?.status !== 'ISSUE') report.monad.metrics = report.monad.metrics.map((m) => m.metric_id === 'M-02' && m.status === 'ISSUE' ? { ...m, status: 'OBSERVATION', summary: `Not raised as a problem; see MI-06. ${m.summary}` } : m);
  return redact(report, collectSecrets(observation));
}
