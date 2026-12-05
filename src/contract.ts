// The single data contract between the job process, the API and the frontend.
export const REPORT_SCHEMA = 'demonstra.report.v2';
export const EVENT_SCHEMA = 'demonstra.event.v1';

/** NOT_EVALUATED: this version collects nothing for the metric. UNKNOWN: it was attempted and evidence was missing. */
export type MetricStatus = 'PASS' | 'ISSUE' | 'OBSERVATION' | 'UNKNOWN' | 'NOT_APPLICABLE' | 'NOT_EVALUATED';
export interface BehaviourCheck {
  id: string; key: string; title: string; scope: 'general' | 'monad'; status: Exclude<MetricStatus, 'NOT_EVALUATED'>;
  summary: string; evidence: string[]; recommendation: string | null; limitations: string[];
}
export type QualityDecision = 'GO' | 'REVISE' | 'NO-GO';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
export type Stage = 'validating' | 'starting' | 'loading' | 'observing' | 'wallet_probe' | 'exploring' | 'analyzing' | 'replay' | 'reporting';
export const TERMINAL: ReadonlySet<JobStatus> = new Set(['completed', 'failed', 'cancelled', 'timed_out']);

export interface JobRequest {
  url: string;
  chainId?: number;
  contractAddresses?: string[];
  applicationType?: 'web3' | 'web2' | 'unknown';
  networkFamily?: 'evm' | 'non_evm' | 'unknown';
}

export interface JobError { code: string; message: string }
/** Set only on imported backups. A job without it was run live by this service. */
export interface RecordedSource { kind: 'recorded_real' | 'recorded_controlled'; capturedAt: string }
export interface Job {
  id: string; status: JobStatus; stage: Stage | null; request: JobRequest;
  createdAt: string; startedAt: string | null; finishedAt: string | null; error: JobError | null;
  source: RecordedSource | null;
}
export type EventType = 'status' | 'stage' | 'progress' | 'action' | 'warning';
export interface JobEvent { schema_version: typeof EVENT_SCHEMA; job_id: string; seq: number; timestamp_ms: number; type: EventType; payload: Record<string, unknown> }

export interface ReportMetric {
  metric_id: string; key: string; category: string; status: MetricStatus; summary: string;
  evidence_refs: string[]; details: Record<string, unknown>;
  evidence: { kind: 'direct' | 'inference' | 'documentation'; availability: string; sources: string[] };
}
export interface TaskStep { action: string; label: string; outcome: 'done' | 'failed' }
/** A bounded user task. Only an observed effect counts as completed; length alone is never treated as friction. */
export interface TaskResult {
  task: 'connect_wallet' | 'select_network' | 'select_token' | 'enter_amount' | 'inspect_preview';
  status: 'completed' | 'blocked' | 'not_available' | 'failed'; reason: string; steps: TaskStep[];
  repeated_steps: number; user_interactions: number; blocked_requests: number; observations: Record<string, unknown>;
}
export interface RpcEndpointSummary { url: string; chain_id: number | null; calls: number; succeeded: number; failed: number; batched_calls: number; largest_batch: number }
export interface Recommendation {
  id: string; origin: 'page_metric' | 'chain_read'; metric_id: string; severity: string; what: string; where: string; why: string;
  fix: string; impact: Record<string, unknown>; evidence_refs: string[]; limitations: string[];
}
export interface ModuleCheck {
  id: string; title: string; module: 'web2_readiness' | 'rpc_efficiency' | 'monad_intelligence';
  scope: 'general' | 'monad'; status: MetricStatus; severity: 'critical' | 'high' | 'medium' | 'low' | null;
  summary: string; scenario: string; evidence_refs: string[]; details: Record<string, unknown>;
  legacy_ids: string[]; recommendation_id: string | null; limitations: string[];
}
export interface ProductModules {
  web2_readiness: { checks: ModuleCheck[] };
  rpc_efficiency: { checks: ModuleCheck[] };
  monad_intelligence: { checks: ModuleCheck[] };
}
export interface EvidenceEntry {
  ref: string; scenario: string; kind: 'direct' | 'inference' | 'documentation'; source: string; injected: boolean;
  summary: string; data?: unknown; image?: string;
}
export interface ReplayStep {
  order: number; label: string; outcome: string; image: string; sha256: string;
  bbox: { x: number; y: number; w: number; h: number };
  normalized_bbox: { x: number; y: number; w: number; h: number };
  state_before: string | null; state_after: string | null;
}
export interface ReplayArtifact {
  schema_version: 'demonstra.replay.v1'; job_id: string; recorded_not_live: true;
  viewport: { width: number; height: number }; device_scale_factor: number; steps: ReplayStep[];
}

export interface Report {
  schema_version: typeof REPORT_SCHEMA;
  job_id: string;
  target: { requested_url: string; final_url: string; title: string; http_status: number | null };
  inputs: { chain_id: number | null; contract_addresses: string[]; application_type: string; network_family: string; provenance: 'user_supplied' };
  analysis_quality: { decision: QualityDecision; decision_scope: 'single_target_analysis_quality'; reasons: string[] };
  product_acceptance: { status: 'NOT_ASSESSED'; analysis_engine: 'REVISE'; note: string };
  web3: { decision: string; metrics: ReportMetric[] };
  monad: { decision: string; score?: number | null; network: Record<string, unknown>; metrics: ReportMetric[] };
  modules?: ProductModules;
  /** Every evidence_ref of a module check or recommendation resolves to one entry here. */
  evidence?: EvidenceEntry[];
  chain_verification: Record<string, unknown>;
  contracts: { address: string; sources: string[]; analyzed: boolean; attribution: string | null; is_contract: boolean | null; proxy: { kind: string; implementation?: string } | null }[];
  tasks: TaskResult[];
  rpc_endpoints: RpcEndpointSummary[];
  gas_reviews: Record<string, unknown>[];
  behaviour: BehaviourCheck[];
  chain_reads: Record<string, unknown> | null;
  recommendations: Recommendation[];
  unknown_gaps: { metric_id: string; reason: string; limitations: string[] }[];
  exploration: { interactions: number; outcomes: Record<string, number>; unique_states: number; controls_found: number; scroll_stop: string | null };
  observation: { rpc_calls_initial: number; rpc_calls_later: number; wallet_requests: { method: string; outcome: string; source: string }[]; wallet: 'synthetic' };
  safety: { violation: boolean; blocked_requests: number; blocked_websockets: number; blocked_destinations: number; blocked_navigations: number; denied_clicks: number; signatures: 0; broadcasts: 0 };
  replay: { available: boolean; steps: number };
  limitations: string[];
}

export class InputError extends Error {}
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const KEYS = new Set(['url', 'chainId', 'contractAddresses', 'applicationType', 'networkFamily']);

export function parseJobRequest(body: unknown): JobRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('body must be a JSON object');
  const input = body as Record<string, unknown>;
  const extra = Object.keys(input).filter((key) => !KEYS.has(key));
  if (extra.length) throw new InputError(`unknown field: ${extra[0]!.slice(0, 40)}`);
  if (typeof input.url !== 'string' || !input.url || input.url.length > 2048) throw new InputError('url is required (max 2048 characters)');
  const request: JobRequest = { url: input.url };
  if (input.chainId !== undefined) {
    if (!Number.isSafeInteger(input.chainId) || (input.chainId as number) <= 0) throw new InputError('chainId must be a positive integer');
    request.chainId = input.chainId as number;
  }
  if (input.contractAddresses !== undefined) {
    const list = input.contractAddresses;
    if (!Array.isArray(list) || list.length > 5 || list.some((item) => typeof item !== 'string' || !ADDRESS.test(item))) throw new InputError('contractAddresses must be at most 5 addresses');
    request.contractAddresses = [...new Set((list as string[]).map((item) => item.toLowerCase()))];
  }
  for (const [key, allowed] of [['applicationType', ['web3', 'web2', 'unknown']], ['networkFamily', ['evm', 'non_evm', 'unknown']]] as const) {
    if (input[key] === undefined) continue;
    if (!(allowed as readonly string[]).includes(input[key] as string)) throw new InputError(`${key} must be one of ${allowed.join(', ')}`);
    (request as unknown as Record<string, unknown>)[key] = input[key];
  }
  return request;
}
