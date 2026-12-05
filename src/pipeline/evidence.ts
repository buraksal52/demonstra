// Turns the reference labels used by the checks into entries that carry the observed data.
// A reference that cannot be resolved is removed; an ISSUE left without evidence becomes UNKNOWN.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { EvidenceEntry, ProductModules, Recommendation } from '../contract.ts';

export interface EvidenceSources {
  observation: any; records: any[]; behaviour: any[]; discovery: any; chainVerification: any; deep: any; gasReviews: any[]; jobDir?: string;
}

const clip = (value: unknown, max = 300) => { const text = JSON.stringify(value ?? null); return text.length > max ? `${text.slice(0, max)}…` : text; };
const rpcRow = (row: any) => ({ method: row.method, url: `${row.endpoint ?? ''}${row.request_path ?? ''}`, params: clip(row.params, 200), phase: row.phase ?? null,
  started_ms: row.started_ms ?? null, duration_ms: row.duration_ms ?? null, http_status: row.http_status ?? null, result: row.result_kind ?? null });
const SCENARIO_SHOT: Record<string, string> = { wrong_network: 'scenario-wrong-network.png', error_recovery: 'scenario-error-recovery.png', waiting_feedback: 'scenario-waiting-feedback.png' };

type Found = Omit<EvidenceEntry, 'ref' | 'image'> & { shot?: string };
const entry = (scenario: string, source: string, summary: string, data: unknown, extra: Partial<Found> = {}): Found => ({ scenario, kind: 'direct', source, injected: false, summary, data, ...extra });

function resolve(ref: string, s: EvidenceSources): Found | null {
  const observation = s.observation ?? {};
  const rows: any[] = observation.network?.rpc ?? [];
  const rpcEntry = (matched: any[], summary: string) => matched.length ? entry('synthetic_wallet', 'page_network', summary, { count: matched.length, rows: matched.slice(0, 40).map(rpcRow) }) : null;

  if (ref === 'chain_verification') return s.chainVerification ? entry('chain_read', 'rpc_read', 'Chain identity from the page, the user hint and the fixed RPC.', s.chainVerification) : null;
  if (ref.startsWith('scenario:')) {
    const name = ref.slice('scenario:'.length), data = observation.scenarios?.[name];
    return data ? entry(name, 'synthetic_wallet', `Isolated ${name.replaceAll('_', ' ')} scenario.`, data, { injected: Boolean(data.injected_scenario), shot: SCENARIO_SHOT[name] }) : null;
  }
  if (ref === 'page_dom:wallet_chooser') { const data = observation.dom?.wallet_chooser; return data?.attempted ? entry('synthetic_wallet', 'page_dom', `Wallet chooser: ${(data.options ?? []).join(', ')}`.slice(0, 300), data, { shot: 'chooser.png' }) : null; }
  if (ref.startsWith('page_dom:')) {
    const key = ref.slice('page_dom:'.length);
    const data = key === 'walletless_gate' ? observation.dom?.walletless_gate : key === 'transaction_surface' ? observation.dom?.transaction_terms : observation.dom ? { title: observation.dom.title, controls: (observation.dom.controls ?? []).slice(0, 40) } : null;
    return data ? entry('synthetic_wallet', 'page_dom', `Page observation: ${key.replaceAll('_', ' ')}.`, data, { shot: 'initial.png' }) : null;
  }
  if (ref.startsWith('wallet:')) {
    const id = ref.slice('wallet:'.length);
    const found = (observation.wallet?.requests ?? []).filter((e: any, i: number) => String(e.request_id ?? i) === id);
    return found.length ? entry('synthetic_wallet', 'synthetic_wallet', `Wallet request ${found[0].method} (${found[0].outcome}).`, found.map((e: any) => ({ method: e.method, outcome: e.outcome, error_code: e.error_code ?? null, params: clip(e.params) }))) : null;
  }
  if (ref.startsWith('behaviour:')) {
    const found = s.behaviour.find((b) => b.id === ref.slice('behaviour:'.length));
    return found?.evidence?.length ? entry('synthetic_wallet', 'page_network', found.summary, { observed: found.evidence }) : null;
  }
  const initial = rows.filter((r) => r.phase === 'initial');
  if (ref === 'rpc:initial_window') return rpcEntry(initial, 'Application RPC calls in the initial window.');
  if (ref === 'rpc:idle_window') return observation.network?.idle_window_ms ? entry('synthetic_wallet', 'page_network', 'Untouched idle window.', { window_ms: observation.network.idle_window_ms, rows: rows.filter((r) => r.phase === 'idle').slice(0, 40).map(rpcRow) }) : null;
  if (ref.startsWith('rpc:gas-review:')) { const found = s.gasReviews.find((g) => g.address === ref.slice('rpc:gas-review:'.length)); return found ? entry('chain_read', 'rpc_read', 'Gas-limit review.', found) : null; }
  if (ref.startsWith('rpc:idle:')) return rpcEntry(rows.filter((r) => r.phase === 'idle' && ref === `rpc:idle:${r.endpoint ?? ''}${r.request_path ?? ''}:${r.method}`), 'Repeated call in the idle window.');
  if (ref.startsWith('rpc:capability:')) {
    const id = ref.slice(ref.lastIndexOf(':') + 1);
    const found = (s.deep?.rpc_trace ?? []).find((r: any) => String(r.id) === id);
    return found ? entry('chain_read', 'rpc_read', `Endpoint probe ${found.method}.`, { method: found.method, params: found.params ?? null, http_status: found.http_status, result: clip(found.result), error: found.error }) : null;
  }
  const read = /:(eth_getCode|proxy):(0x[0-9a-f]{40})$/i.exec(ref);
  if (read) {
    const found = (s.deep?.contracts ?? []).find((c: any) => c.address === read[2]);
    return found ? entry('chain_read', 'rpc_read', `Read of ${read[2]} on the fixed Monad RPC.`, { address: found.address, is_contract: found.is_contract, code_bytes: found.code_bytes, code_prefix: found.code_prefix, proxy: found.proxy }) : null;
  }
  if (ref.startsWith('rpc:')) {
    const id = ref.slice('rpc:'.length).replace(/:multicall(:\d+)?$/, '');
    return rpcEntry(rows.filter((r, i) => String(r.trace_request_id ?? r.request_id ?? i) === id || String(r.trace_request_id ?? r.request_id ?? r.started_ms) === id), `Observed RPC request ${id}.`);
  }
  // Records of the historical metric catalog; only records that really hold something count.
  const record = s.records.find((r) => r.evidence_ref === ref || r.evidence_id === ref);
  if (record && record.availability === 'available') return entry('synthetic_wallet', 'page_dom', `Recorded ${String(record.payload?.metric_key ?? ref).replaceAll('_', ' ')} evidence.`, record.payload, { kind: record.kind, shot: 'initial.png' });
  return null;
}

export function buildEvidence(modules: ProductModules, recommendations: Recommendation[], sources: EvidenceSources): { evidence: EvidenceEntry[]; recommendations: Recommendation[] } {
  const registry = new Map<string, EvidenceEntry>();
  const images = new Map<string, string>();
  const image = (shot?: string) => {
    if (!shot || !sources.jobDir) return undefined;
    const from = join(sources.jobDir, 'shots', shot);
    if (!images.has(shot) && existsSync(from)) {
      const name = `evidence-${String(images.size + 1).padStart(3, '0')}.png`;
      mkdirSync(join(sources.jobDir, 'evidence'), { recursive: true });
      copyFileSync(from, join(sources.jobDir, 'evidence', name));
      images.set(shot, name);
    }
    return images.get(shot);
  };
  const keep = (ref: string) => {
    if (registry.has(ref)) return true;
    const found = resolve(ref, sources);
    if (!found) return false;
    const { shot, ...rest } = found;
    const name = image(shot);
    registry.set(ref, { ref, ...rest, ...(name ? { image: name } : {}) });
    return true;
  };
  for (const { checks } of Object.values(modules)) for (const check of checks) {
    check.evidence_refs = check.evidence_refs.filter(keep);
    if (check.status === 'ISSUE' && !check.evidence_refs.length) Object.assign(check, { status: 'UNKNOWN', severity: null, recommendation_id: null, summary: `Evidence for this result could not be resolved: ${check.summary}` });
  }
  const checks = Object.values(modules).flatMap((m) => m.checks);
  // A recommendation exists only for an ISSUE and cites that check's evidence.
  const kept = recommendations.flatMap((rec) => {
    const owners = checks.filter((c) => c.status === 'ISSUE' && c.recommendation_id === rec.id);
    if (owners.length) return [{ ...rec, evidence_refs: [...new Set(owners.flatMap((c) => c.evidence_refs))] }];
    const refs = rec.evidence_refs.filter(keep);
    const hasOwner = checks.some((c) => c.id === rec.metric_id || c.legacy_ids.includes(rec.metric_id));
    return !hasOwner && refs.length ? [{ ...rec, evidence_refs: refs }] : [];
  });
  return { evidence: [...registry.values()], recommendations: kept };
}
