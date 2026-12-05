// The report uses the reference layout while keeping checks, evidence and presentation separate.
import { useState } from 'react';
import { useJob, isTerminal } from '../useJob.ts';
import { ReportSummary } from './ReportSummary.tsx';
import { Link, RecordedNotice, Shell, Stepper } from '../ui.tsx';
import { api, type ApiError } from '../api.ts';
import type { BehaviourCheck, EvidenceEntry, MetricStatus, ModuleCheck, ProductModules, Recommendation, Report as ReportData, ReportMetric } from '../../../src/contract.ts';

const STATUS_CLASS: Record<MetricStatus, string> = { PASS: 'success', ISSUE: 'warning', OBSERVATION: 'info', UNKNOWN: 'paper', NOT_APPLICABLE: 'paper', NOT_EVALUATED: 'paper' };
const STATUS_TEXT: Record<MetricStatus, string> = { PASS: 'Pass', ISSUE: 'Issue', OBSERVATION: 'Observation', UNKNOWN: 'Unknown', NOT_APPLICABLE: 'Not applicable', NOT_EVALUATED: 'Not evaluated' };
const SEVERITY: Record<string, string> = { critical: 'critical', high: 'warning', medium: 'warning', low: 'info' };
const SOURCE: Record<string, string> = { page_dom: 'page content', page_network: 'page network traffic', synthetic_wallet: 'synthetic wallet', not_collected: 'not collected', user_supplied: 'supplied by you', rpc_call_target: 'seen in page RPC calls', rpc_code_target: 'seen in page RPC calls', wallet_transaction_target: 'seen in a wallet request', wallet_calldata_target: 'seen in a wallet request', observed_transaction_target: 'seen in a transaction' };
const text = (key: string) => key.replaceAll('_', ' ');
const MODULES: { key: keyof ProductModules; title: string; description: string }[] = [
  { key: 'web2_readiness', title: 'Web2 Readiness', description: 'Onboarding, language, recovery and user feedback.' },
  { key: 'rpc_efficiency', title: 'RPC Efficiency', description: 'Observed application RPC requests, batching and polling.' },
  { key: 'monad_intelligence', title: 'Monad Intelligence', description: 'Chain identity, contract evidence and read-only endpoint capabilities.' },
];

const Badge = ({ status }: { status: MetricStatus }) => <span className={`badge ${STATUS_CLASS[status]}`}>{STATUS_TEXT[status]}</span>;
const Section = ({ id, title, children }: { id: string; title: string; children: React.ReactNode }) => <section id={id} className="section"><h2>{title}</h2>{children}</section>;

function Finding({ item }: { item: Recommendation }) {
  return (
    <article className="panel featured">
      <div className="row"><span className={`badge ${SEVERITY[item.severity] ?? 'info'}`}>{item.severity}</span><span className="mono">{item.metric_id} · {item.origin === 'chain_read' ? 'chain read' : 'page observation'}</span></div>
      <h3 style={{ marginTop: 12 }}>{item.what}</h3>
      <p><strong>Where:</strong> <span className="break">{item.where}</span></p>
      <p><strong>Why it matters:</strong> {item.why}</p>
      <details><summary>Inspect evidence</summary>
        {item.evidence_refs.map((ref) => <p className="mono break" key={ref}>{ref}</p>)}
        {item.limitations.map((line) => <p className="muted" key={line} style={{ fontSize: 14 }}>{line}</p>)}
      </details>
    </article>
  );
}

function NoFindings({ metrics, what }: { metrics: ReportMetric[]; what: string }) {
  const unknown = metrics.filter((m) => m.status === 'UNKNOWN').length, skipped = metrics.filter((m) => m.status === 'NOT_APPLICABLE').length;
  return <div className="panel"><h3>No {what} issue was measured</h3><p style={{ margin: 0 }}>This is not a pass. {unknown} of {metrics.length} checks are unknown{skipped ? ` and ${skipped} are not applicable` : ''}.</p></div>;
}

function Behaviour({ item }: { item: BehaviourCheck }) {
  return (
    <article className={`panel ${item.status === 'ISSUE' ? 'featured' : ''}`} data-testid={`behaviour-${item.id}`}>
      <div className="row"><span className={`badge ${STATUS_CLASS[item.status]}`}>{STATUS_TEXT[item.status]}</span><span className={`badge ${item.scope === 'monad' ? 'purple' : 'paper'}`}>{item.scope === 'monad' ? 'Monad' : 'Any chain'}</span></div>
      <h3 style={{ marginTop: 12 }}>{item.title}</h3>
      <p>{item.summary}</p>
      {item.recommendation && <p><strong>{item.status === 'ISSUE' ? 'Suggested fix' : 'To consider'}:</strong> {item.recommendation}</p>}
      <details><summary>Inspect evidence</summary>
        {item.evidence.map((line) => <p className="mono break" key={line}>{line}</p>)}
        {item.limitations.map((line) => <p className="muted" key={line} style={{ fontSize: 14 }}>{line}</p>)}
      </details>
    </article>
  );
}

function EvidenceLinks({ refs, indices }: { refs: string[]; indices: Map<string, number> }) {
  if (!refs.length) return <span className="muted">No evidence reference is available.</span>;
  return <span className="evidence-links">{refs.map((ref, i) => {
    const index = indices.get(ref);
    return <span key={`${ref}-${i}`}>{i > 0 ? ', ' : ''}{index === undefined
      ? <span className="mono break">{ref} <span className="muted">(record unavailable)</span></span>
      : <a className="mono break" href={`#evidence-entry-${index}`}>{ref}</a>}</span>;
  })}</span>;
}

function ModuleCheckCard({ item, indices }: { item: ModuleCheck; indices: Map<string, number> }) {
  return <article className={`panel module-check ${item.status === 'ISSUE' ? 'featured' : ''}`} data-testid={`module-check-${item.id}`}>
    <div className="row"><span className={`badge ${STATUS_CLASS[item.status]}`}>{STATUS_TEXT[item.status]}</span>
      {item.severity && <span className={`badge ${SEVERITY[item.severity] ?? 'info'}`}>{item.severity}</span>}
      <span className="mono">{item.id}</span></div>
    <h3 style={{ marginTop: 12 }}>{item.title}</h3>
    <p>{item.summary}</p>
    <p className="mono muted">Scenario: {text(item.scenario)}{item.legacy_ids.length ? ` · related checks: ${item.legacy_ids.join(', ')}` : ''}</p>
    <p><strong>Evidence:</strong> <EvidenceLinks refs={item.evidence_refs} indices={indices} /></p>
    {item.limitations.length > 0 && <details><summary>Measurement limitations ({item.limitations.length})</summary>
      {item.limitations.map((line, index) => <p className="muted" key={`${index}-${line}`}>{line}</p>)}
    </details>}
    {Object.keys(item.details).length > 0 && <details><summary>Check details</summary><pre className="evidence-data">{JSON.stringify(item.details, null, 2)}</pre></details>}
  </article>;
}

function EvidenceRecord({ item, index, jobId }: { item: EvidenceEntry; index: number; jobId: string }) {
  const evidenceLabel = item.injected ? 'Injected evidence' : item.kind === 'direct' ? 'Direct evidence' : item.kind === 'inference' ? 'Inference' : 'Documentation';
  return <details className="evidence-record" id={`evidence-entry-${index}`} data-testid={`evidence-${index}`}>
    <summary><span className="mono">{item.ref}</span><span className="badge paper">{item.injected ? 'Injected scenario' : item.kind}</span></summary>
    <p>{item.summary}</p>
    <div className="row"><span className="badge paper">Scenario: {text(item.scenario)}</span><span className="badge paper">Source: {text(item.source)}</span><span className="badge paper">{evidenceLabel}</span></div>
    {item.data !== undefined && <pre className="evidence-data">{JSON.stringify(item.data, null, 2)}</pre>}
    {item.image && <a href={api.evidenceUrl(jobId, item.image)} target="_blank" rel="noreferrer"><img loading="lazy" src={api.evidenceUrl(jobId, item.image)} alt={`Evidence screenshot ${item.image}`} style={{ display: 'block', maxWidth: '100%', border: '2px solid #181818', borderRadius: 4 }} /></a>}
  </details>;
}

const impactDetail = (impact: Record<string, unknown>) => Object.entries(impact).filter(([key]) => key !== 'type').map(([key, value]) => `${text(key)}: ${String(value)}`).join(' · ');

export function ReportBody({ report, replayError = null, replayLoading = false }: { report: ReportData; replayError?: ApiError | null; replayLoading?: boolean }) {
  // Older reports without module checks have no summary to show, so they open in full.
  const [full, setFull] = useState(report.modules === undefined);
  const all = [...report.web3.metrics, ...report.monad.metrics];
  const metrics = all.filter((m) => m.status !== 'NOT_EVALUATED');
  const notEvaluated = all.filter((m) => m.status === 'NOT_EVALUATED');
  const behaviour = report.behaviour ?? []; // older recorded runs have none
  const evidence = report.evidence ?? [];
  const evidenceIndices = new Map<string, number>(evidence.map((item, index) => [item.ref, index] as const));
  const modules = MODULES.map((module) => ({ ...module, checks: report.modules?.[module.key]?.checks ?? [] }));
  const moduleChecks = modules.flatMap((module) => module.checks);
  const modulesAvailable = report.modules !== undefined;
  const count = (status: MetricStatus) => metrics.filter((m) => m.status === status).length;
  const measured = count('PASS') + count('ISSUE') + count('OBSERVATION');
  const web3Findings = report.recommendations.filter((r) => /^(W3|WR)-/.test(r.metric_id));
  const monadFindings = report.recommendations.filter((r) => /^(MI|M)-/.test(r.metric_id));
  const chain = report.chain_verification as { observed_chain_id: number | null; user_chain_id: number | null; rpc_chain_id: number | null; rpc_status: string; monad_scope: string; conflicts: string[] };
  const reads = report.chain_reads as { endpoint?: string; contracts?: { address: string; is_contract: boolean | null; code_bytes: number | null }[] } | null;
  const value = (v: unknown) => v === null || v === undefined ? 'Not available' : String(v);

  return (
    <>
      <div className="panel featured purple" style={{ marginTop: 16 }}>
        <span className="mono">ANALYSIS REPORT</span>
        <h2 className="break" style={{ marginTop: 4 }}>{report.target.title || report.target.requested_url}</h2>
        <p className="mono break">{report.target.final_url}</p>
        <div className="row">
          <span className="badge paper">Product acceptance: not assessed</span>
        </div>
      </div>

      {report.modules && <>
        <ReportSummary report={report} />
        <div className="row" style={{ marginTop: 24 }}><button className="btn" type="button" aria-expanded={full} onClick={() => setFull(!full)}>{full ? 'Hide the full report' : 'Show the full report'}</button></div>
      </>}
      {full && <>
      <nav aria-label="Report sections" className="row" style={{ gap: 4, marginTop: 16 }}>
        {[['modules', 'Modules'], ['journey', 'Journey'], ['web3', 'Web3 usability'], ['monad', 'Monad technical'], ['behaviour', 'Wallet and RPC'], ['recommendations', 'Recommendations'], ['coverage', 'Coverage'], ['evidence', 'Evidence'], ['contracts', 'Addresses'], ['limits', 'Limitations']].map(([id, name]) => <a className="nav-link" href={`#${id}`} key={id}>{name}</a>)}
      </nav>

      <div className="metrics" style={{ marginTop: 16 }}>
        <article className="panel"><h3>Measured metrics</h3><div className="metric">{measured}<small style={{ fontSize: 20 }}>/{metrics.length}</small></div></article>
        <article className="panel"><h3>Checks with issues</h3><div className="metric">{count('ISSUE')}</div><span className="mono">chain reads are listed separately</span></article>
        <article className="panel"><h3>Unknown</h3><div className="metric">{count('UNKNOWN')}</div><span className="mono">neither pass nor fail</span></article>
        <article className="panel"><h3>Not evaluated</h3><div className="metric">{notEvaluated.length}</div><span className="mono">missing evidence stays visible</span></article>
      </div>

      <Section id="modules" title="Analysis modules">
        {!modulesAvailable ? <div className="panel" role="note"><p style={{ margin: 0 }}>Module-level checks are not available in this report.</p></div> : <>
          <div className="metrics module-counts">
            {(['ISSUE', 'OBSERVATION', 'UNKNOWN', 'NOT_EVALUATED', 'NOT_APPLICABLE', 'PASS'] as MetricStatus[]).map((status) => <article className="panel" key={status}>
              <h3>{STATUS_TEXT[status]}</h3><div className="metric">{moduleChecks.filter((check) => check.status === status).length}</div><span className="mono">module checks</span>
            </article>)}
          </div>
          <div className="module-groups">
            {modules.map((module) => <section className="module-group" key={module.key}>
              <div className="module-heading"><div><h3>{module.title}</h3><p className="muted">{module.description}</p></div><span className="badge paper">{module.checks.length} checks</span></div>
              {module.checks.length ? <div className="cards">{module.checks.map((check) => <ModuleCheckCard item={check} indices={evidenceIndices} key={check.id} />)}</div>
                : <div className="panel"><p style={{ margin: 0 }}>No checks are available for this module in this report.</p></div>}
            </section>)}
          </div>
        </>}
      </Section>

      <Section id="journey" title="Observed journey">
        <div className="panel">
          <div className="steps">
            <div className="step">{report.exploration.controls_found} controls found</div>
            <div className="step">{report.exploration.interactions} actions</div>
            <div className="step">{report.exploration.unique_states} distinct states</div>
          </div>
          <p style={{ marginTop: 16 }}>{Object.entries(report.exploration.outcomes).map(([outcome, n]) => <span className="badge paper" key={outcome} style={{ marginRight: 8 }}>{outcome}: {n}</span>)}</p>
          {report.replay.available
            ? replayLoading
              ? <span className="mono" role="status">Loading recorded replay…</span>
              : replayError
              ? <div className="msg warning" role="status"><p>Replay unavailable: {replayError.message}</p><Link className="btn secondary" to={`/jobs/${report.job_id}`}>Open investigation</Link></div>
              : <Link className="btn secondary" to={`/jobs/${report.job_id}`}>Watch Mon’s replay ({report.replay.steps} steps)</Link>
            : <p style={{ margin: 0 }}>No replay was recorded for this investigation.</p>}
        </div>
      </Section>

      <Section id="web3" title="01 / Web3 usability findings">
        {web3Findings.length ? <div className="cards">{web3Findings.map((item) => <Finding item={item} key={item.id} />)}</div> : <NoFindings metrics={report.web3.metrics} what="Web3 usability" />}
      </Section>

      <Section id="monad" title="02 / Monad technical findings">
        {monadFindings.length ? <div className="cards">{monadFindings.map((item) => <Finding item={item} key={item.id} />)}</div> : <NoFindings metrics={report.monad.metrics} what="Monad technical" />}
        <article className="panel" style={{ marginTop: 16 }}>
          <h3>Network verification</h3>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Network verification"><table><tbody>
            <tr><th>Observed in the page</th><td className="mono">{value(chain.observed_chain_id)}</td></tr>
            <tr><th>Supplied by you</th><td className="mono">{value(chain.user_chain_id)}</td></tr>
            <tr><th>Reported by the Monad RPC</th><td className="mono">{value(chain.rpc_chain_id)} ({text(chain.rpc_status.toLowerCase())})</td></tr>
            <tr><th>Monad attribution</th><td>{chain.monad_scope === 'VERIFIED_CHAIN_ID' ? 'The page itself was observed on Monad.' : chain.monad_scope === 'NOT_APPLICABLE' ? 'Not applicable to this target.' : 'Unknown: the page was not observed on Monad.'}</td></tr>
            {chain.conflicts.length > 0 && <tr><th>Conflicts</th><td>{chain.conflicts.map(text).join(', ')}</td></tr>}
          </tbody></table></div>
          {reads?.contracts?.length ? <>
            <p className="muted" style={{ marginTop: 12 }}>Facts about these addresses on the Monad RPC. They do not describe how the application behaves.</p>
            {reads.contracts.map((c) => <p className="mono break" key={c.address}>{c.address} · {c.is_contract === null ? 'code unreadable' : c.is_contract ? `contract, ${c.code_bytes} bytes` : 'no bytecode'}</p>)}
          </> : null}
        </article>
      </Section>

      <Section id="behaviour" title="Wallet and RPC behaviour">
        {behaviour.length ? <div className="cards">{behaviour.map((item) => <Behaviour item={item} key={item.id} />)}</div>
          : <div className="panel"><p style={{ margin: 0 }}>This run did not include the wallet and RPC checks.</p></div>}
      </Section>

      <Section id="recommendations" title="03 / Recommendations">
        {report.recommendations.length === 0 && <div className="panel"><p style={{ margin: 0 }}>No recommendation: recommendations are only made for measured issues.</p></div>}
        {([['measured', 'Measured impact', 'The effect listed here was observed directly.'], ['potential', 'Potential improvements', 'The benefit is not measured. Verify it before relying on it.']] as const).map(([type, title, note]) => {
          const list = report.recommendations.filter((r) => (r.impact.type === 'measured') === (type === 'measured'));
          return list.length ? <div key={type} style={{ marginBottom: 16 }}><h3>{title}</h3><p className="muted">{note}</p>
            <div className="cards">{list.map((r) => <article className="panel" key={r.id}><span className="mono">{r.metric_id}</span><p style={{ marginTop: 8 }}><strong>{r.fix}</strong></p>
              <p style={{ margin: 0 }}>{type === 'measured' ? `Observed: ${impactDetail(r.impact)}` : `Potential: ${String(r.impact.claim ?? 'not measured')}`}</p></article>)}</div></div> : null;
        })}
      </Section>

      <Section id="coverage" title="04 / Metric coverage">
        <article className="panel"><div className="table-scroll" tabIndex={0} role="region" aria-label="Metric coverage"><table>
          <thead><tr><th>Check</th><th>Result</th><th>Evidence source</th><th>What it means</th></tr></thead>
          <tbody>{metrics.map((m) => <tr key={m.metric_id} data-testid={`metric-${m.metric_id}`}><td><span className="mono">{m.metric_id}</span><br />{text(m.key)}</td><td><Badge status={m.status} /></td><td>{m.evidence.sources.map((s) => SOURCE[s] ?? text(s)).join(', ')}</td><td>{m.summary}</td></tr>)}</tbody>
        </table></div></article>
        {notEvaluated.length > 0 && <article className="panel" style={{ marginTop: 16 }} data-testid="not-evaluated">
          <h3>Not evaluated in this version ({notEvaluated.length})</h3>
          <p className="muted">Nothing is collected for these, so they are neither passed, failed nor unknown.</p>
          <p style={{ margin: 0 }}>{notEvaluated.map((m) => <span className="badge paper" data-testid={`metric-${m.metric_id}`} key={m.metric_id} style={{ marginRight: 8 }}>{m.metric_id} {text(m.key)}</span>)}</p>
        </article>}
      </Section>

      <Section id="evidence" title="05 / Evidence">
        <article className="panel">
          <p>Page RPC calls: {report.observation.rpc_calls_initial} measured on first load, {report.observation.rpc_calls_later} more seen while exploring.</p>
          <p>Wallet requests (synthetic wallet): {report.observation.wallet_requests.length ? report.observation.wallet_requests.map((r) => `${r.method} → ${r.outcome}`).join(', ') : 'none'}</p>
          <p>Safety: {report.safety.signatures} signatures, {report.safety.broadcasts} broadcasts, {report.safety.blocked_requests} write requests blocked, {report.safety.denied_clicks} risky clicks refused, {report.safety.blocked_destinations} destinations blocked.</p>
          {metrics.filter((m) => m.status !== 'UNKNOWN' && m.status !== 'NOT_APPLICABLE').map((m) => (
            <details key={m.metric_id}><summary><span className="mono">{m.metric_id}</span>&nbsp;· {text(m.key)} · {m.evidence.kind} evidence</summary>
              {m.evidence_refs.map((ref) => <p className="mono break" key={ref}>{ref}</p>)}<p className="mono break">{JSON.stringify(m.details)}</p></details>
          ))}
          {measured === 0 && <p style={{ margin: 0 }}>No check produced measured evidence.</p>}
          <h3 style={{ marginTop: 24 }}>Evidence registry ({evidence.length})</h3>
          {evidence.length ? evidence.map((item, index) => <EvidenceRecord item={item} index={index} jobId={report.job_id} key={item.ref} />)
            : <p style={{ margin: 0 }}>This report has no evidence registry entries.</p>}
        </article>
      </Section>

      <Section id="contracts" title="06 / Contract provenance">
        <article className="panel">
          {report.contracts.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Contract provenance"><table>
            <thead><tr><th>Address</th><th>Where it came from</th><th>Read on RPC</th></tr></thead>
            <tbody>{report.contracts.map((c) => <tr key={c.address}><td className="mono break">{c.address}</td><td>{[...new Set(c.sources.map((s) => SOURCE[s] ?? text(s)))].join(', ')}</td><td>{c.analyzed ? 'Yes' : 'No'}</td></tr>)}</tbody>
          </table></div> : <p style={{ margin: 0 }}>No contract address was observed or supplied.</p>}
        </article>
      </Section>

      <Section id="limits" title="07 / Measurement limitations">
        <article className="panel"><ul>{report.limitations.map((line) => <li key={line}>{line}</li>)}</ul>
          <details><summary>What stayed unknown ({report.unknown_gaps.length})</summary>{report.unknown_gaps.map((gap) => <p key={gap.metric_id}><span className="mono">{gap.metric_id}</span> {gap.reason}</p>)}</details>
        </article>
      </Section>
      </>}
    </>
  );
}

export function Report({ id }: { id: string }) {
  const view = useJob(id);
  const shell = { label: 'ANALYSIS REPORT', footer: 'ANALYSIS REPORT · LOCAL PREVIEW' };
  const state = view.error ? { title: 'This report could not be opened.', text: view.error.message }
    : view.resultsError ? { title: 'The report is unavailable.', text: view.resultsError }
    : view.status && isTerminal(view.status) && view.status !== 'completed' ? { title: 'There is no report for this investigation.', text: view.job?.error?.message ?? `The job was ${text(view.status)}.` }
    : view.report ? null : { title: view.status && !isTerminal(view.status) ? 'The investigation is still running.' : 'Loading the report…', text: '' };
  return (
    <Shell {...shell}>
      <div style={{ paddingTop: 24 }}><Stepper current={3} /></div>
      <RecordedNotice source={view.job?.source} />
      {state ? <div className="panel" role="status" style={{ margin: '24px 0' }}><h3>{state.title}</h3><p>{state.text}</p><Link className="btn secondary" to={`/jobs/${id}`}>Back to the investigation</Link></div>
        : <ReportBody report={view.report!} replayError={view.replayError} replayLoading={view.replayLoading} />}
      <div className="row" style={{ padding: '32px 0 64px' }}><Link className="btn" to="/setup">Investigate another dApp →</Link></div>
    </Shell>
  );
}
