// Mon walks through what is worth a look. Screenshots carry no coordinates, so nothing on them is highlighted.
import { useState } from 'react';
import { api } from '../api.ts';
import { Link, MON } from '../ui.tsx';
import type { ModuleCheck, Report } from '../../../src/contract.ts';

export interface TourStop { check: ModuleCheck; image: string | null; injected: boolean }

/** Issues first, then observations that have a screenshot, then the rest. A picture is shown only if it is the check's own evidence. */
export function tourStops(report: Report): TourStop[] {
  const evidence = new Map((report.evidence ?? []).map((e) => [e.ref, e] as const));
  return Object.values(report.modules ?? {}).flatMap((module) => module.checks as ModuleCheck[])
    .filter((check) => check.status === 'ISSUE' || check.status === 'OBSERVATION')
    .map((check) => {
      const own = check.evidence_refs.map((ref) => evidence.get(ref)).filter((e) => e !== undefined);
      const shown = own.find((e) => e.image);
      return { check, image: shown?.image ?? null, injected: Boolean((shown ?? own[0])?.injected) };
    })
    .sort((a, b) => Number(b.check.status === 'ISSUE') - Number(a.check.status === 'ISSUE') || Number(Boolean(b.image)) - Number(Boolean(a.image)));
}

export function FindingsTour({ jobId, stops }: { jobId: string; stops: TourStop[] }) {
  const [index, setIndex] = useState(0);
  const [broken, setBroken] = useState<string | null>(null);
  const at = Math.min(index, stops.length - 1);
  const stop = stops[at];
  if (!stop) return null;
  const { check, image, injected } = stop;
  const issue = check.status === 'ISSUE';
  return (
    <section aria-label="Findings tour" data-testid="findings-tour">
      <div className="row" style={{ marginBottom: 12 }}><h2 style={{ margin: 0 }}>Mon’s findings</h2></div>
      <div className="frame">
        <div className="frame-bar">
          <span className={`badge ${issue ? 'warning' : 'info'}`}>{issue ? 'Issue' : 'Observation'}</span>
          <span className="mono">{check.id}</span>
          {injected && <span className="badge paper">Injected scenario</span>}
        </div>
        <div className="vp">
          {image && broken !== image
            ? <img className="capture" key={image} src={api.evidenceUrl(jobId, image)} alt={`Screenshot recorded as evidence for ${check.id}`} onError={() => setBroken(image)} />
            : <div className="panel vp-overlay"><h3>{check.title}</h3><p style={{ fontSize: 15 }}>{check.summary}</p><p className="muted" style={{ fontSize: 14 }}>{image ? 'The screenshot could not be loaded.' : 'This finding has no screenshot; its evidence is in the report.'}</p></div>}
          <div className="walker" data-testid="tour-mon" data-state="inspecting" style={{ left: '88%', top: '97%' }}>
            <div className="bubble l">{check.title}</div>
            <img src={MON} alt="Mon, the Demonstra mascot, presenting a finding" />
          </div>
        </div>
        <div className="frame-foot">
          <p style={{ margin: 0 }}>{check.summary}</p>
          {image && <p className="mono muted" style={{ margin: '6px 0 0' }}>Screenshot from this run. It does not mark an exact location.</p>}
        </div>
      </div>
      <div className="controls">
        <button className="btn secondary" type="button" disabled={at === 0} onClick={() => setIndex(at - 1)}>Previous finding</button>
        <button className="btn secondary" type="button" disabled={at >= stops.length - 1} onClick={() => setIndex(at + 1)}>Next finding</button>
        <span className="mono" role="status">{at + 1} / {stops.length}</span>
        <Link className="nav-link" to={`/jobs/${jobId}/report`}>See the evidence</Link>
      </div>
    </section>
  );
}
