// The short answer first. Everything it counts is shown in full below on request.
import { tourStops } from './FindingsTour.tsx';
import type { MetricStatus, ModuleCheck, Report } from '../../../src/contract.ts';

const MODULES = [['web2_readiness', 'Web2 Readiness'], ['rpc_efficiency', 'RPC Efficiency'], ['monad_intelligence', 'Monad Intelligence']] as const;
const STATES: [MetricStatus, string, string][] = [['ISSUE', 'issue', 'warning'], ['OBSERVATION', 'observation', 'info'], ['PASS', 'pass', 'success'], ['UNKNOWN', 'unknown', 'paper'], ['NOT_EVALUATED', 'not evaluated', 'paper'], ['NOT_APPLICABLE', 'not applicable', 'paper']];

function Counts({ checks }: { checks: ModuleCheck[] }) {
  return <div className="row">{STATES.map(([status, label, cls]) => {
    const n = checks.filter((c) => c.status === status).length;
    return n ? <span className={`badge ${cls}`} key={status}>{n} {label}</span> : null;
  })}</div>;
}

export function ReportSummary({ report }: { report: Report }) {
  const checks = MODULES.flatMap(([key]) => (report.modules?.[key]?.checks ?? []) as ModuleCheck[]);
  const stops = tourStops(report); // issues first, then observations with a screenshot
  const issues = stops.filter((s) => s.check.status === 'ISSUE');
  const first = [...issues, ...stops.filter((s) => s.check.status !== 'ISSUE').slice(0, 3)];
  return (
    <section data-testid="report-summary" style={{ display: 'grid', gap: 16, marginTop: 16 }}>
      <article className="panel"><h3 style={{ marginTop: 0 }}>{checks.length} checks</h3><Counts checks={checks} /></article>
      <h2 style={{ marginBottom: 0 }}>Look at these first</h2>
      {issues.length === 0 && <p style={{ margin: 0 }}>No issue was measured. That is not a pass: see what stayed unknown.</p>}
      {first.map(({ check }) => {
        const fix = report.recommendations.find((r) => r.id === check.recommendation_id)?.fix;
        return <article className={`panel ${check.status === 'ISSUE' ? 'featured' : ''}`} key={check.id}>
          <div className="row"><span className={`badge ${check.status === 'ISSUE' ? 'warning' : 'info'}`}>{check.status === 'ISSUE' ? 'Issue' : 'Observation'}</span><span className="mono">{check.id}</span><strong>{check.title}</strong></div>
          <p style={{ margin: '8px 0 0' }}>{check.summary}</p>
          {fix && <p style={{ margin: '8px 0 0' }}><strong>Suggested fix:</strong> {fix}</p>}
        </article>;
      })}
      <div className="metrics">{MODULES.map(([key, title]) => <article className="panel" key={key}><h3>{title}</h3><Counts checks={(report.modules?.[key]?.checks ?? []) as ModuleCheck[]} /></article>)}</div>
    </section>
  );
}
