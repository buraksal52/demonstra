import { useEffect, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { useJob, isTerminal } from '../useJob.ts';
import { Link, navigate, RecordedNotice, Shell, Stepper } from '../ui.tsx';
import { ReplayStage, type MonState } from './ReplayStage.tsx';
import { FindingsTour, tourStops } from './FindingsTour.tsx';
import { LiveView } from './LiveView.tsx';
import type { Stage } from '../../../src/contract.ts';

const STAGES: [Stage, string, string, string][] = [
  ['validating', 'Check the address', 'Checking the address', 'Making sure the URL is a public web address.'],
  ['starting', 'Get ready', 'Getting ready', 'Starting the isolated browser.'],
  ['loading', 'Open the page', 'Opening the page', 'Loading the target page.'],
  ['observing', 'Read the page', 'Reading the page', 'Collecting visible text and controls.'],
  ['wallet_probe', 'Look for a wallet connection', 'Looking for a wallet connection', 'Trying connect and network controls with a synthetic wallet.'],
  ['exploring', 'Explore the interface', 'Exploring the interface', 'Mon is scrolling and trying safe controls.'],
  ['analyzing', 'Analyse the evidence', 'Analysing the evidence', 'Deterministic rules are reading what was observed.'],
  ['replay', 'Prepare the replay', 'Preparing the replay', 'Putting recorded captures in order.'],
  ['reporting', 'Write the report', 'Writing the report', 'The report is being written.'],
];
const BUBBLE: Partial<Record<Stage, string>> = { loading: 'Opening the page…', observing: 'Let’s read this…', wallet_probe: 'Any wallet button here?', exploring: 'What does this do?', analyzing: 'Thinking it over…', replay: 'Sorting my captures…', reporting: 'Writing it all up…' };
const FAULTS = {
  failed: { cls: 'critical', badge: 'ANALYSIS FAILED', title: 'The analysis failed.', label: 'Failed', bubble: 'Something broke…' },
  timed_out: { cls: 'warning', badge: 'TIMED OUT', title: 'The investigation timed out.', label: 'Timed out', bubble: 'I lost the trail…' },
  cancelled: { cls: 'info', badge: 'CANCELLED', title: 'The investigation was cancelled.', label: 'Cancelled', bubble: 'Stopping here.' },
} as const;

export function Investigation({ id }: { id: string }) {
  const view = useJob(id);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const { job, status, stage, events, report, replay } = view;
  const [backup, setBackup] = useState<string | null>(null);
  const failed = status === 'failed' || status === 'timed_out';
  useEffect(() => {
    // Offered only after a live failure, and only a run recorded from a real site.
    if (failed) api.recorded().then(({ jobs }) => setBackup(jobs.find((j) => j.source?.kind === 'recorded_real')?.id ?? null)).catch(() => setBackup(null));
  }, [failed]);
  const shell = { label: 'INVESTIGATION', footer: 'INVESTIGATION · LOCAL PREVIEW · NO REAL TRANSACTIONS' };

  if (view.error && !job) return (
    <Shell {...shell}><div className="panel featured critical" role="alert" style={{ margin: '32px 0' }}>
      <span className="badge paper">{view.error.code.replaceAll('_', ' ')}</span><h3 style={{ margin: '8px 0 4px' }}>This investigation could not be opened.</h3>
      <p>{view.error.message}</p><Link className="btn secondary" to="/setup">Back to setup</Link>
    </div></Shell>
  );
  if (!job || !status) return <Shell {...shell}><div className="panel" style={{ margin: '32px 0' }} role="status"><h3>Loading the investigation…</h3><div className="ind" /></div></Shell>;

  const done = status === 'completed';
  const fault = status === 'failed' || status === 'timed_out' || status === 'cancelled' ? FAULTS[status] : null;
  const active = !isTerminal(status);
  const stageIndex = STAGES.findIndex(([name]) => name === stage);
  const info = STAGES[stageIndex];
  const actions = events.filter((e) => e.type === 'action');
  const controls = events.find((e) => e.type === 'progress' && typeof e.payload.controls === 'number')?.payload.controls as number | undefined;
  const noSteps = done && (!replay || replay.steps.length === 0);
  const monState: MonState = done ? 'victory' : fault ? 'idle'
    : stage === 'loading' || stage === 'observing' ? 'scrolling' : stage === 'wallet_probe' ? 'inspecting'
    : stage === 'exploring' ? (actions.length ? 'exploring' : 'scrolling') : stage === 'analyzing' || stage === 'replay' || stage === 'reporting' ? 'thinking' : 'idle';
  const lastAction = actions.at(-1)?.payload.label as string | undefined;
  const expectedNoReplay = view.replayError?.code === 'replay_not_available' && report?.replay.available === false;
  const overlay = done ? (view.replayLoading
    ? { title: 'Loading recorded replay', text: 'The report can be opened while the replay is loading.', busy: true }
    : view.replayError && !expectedNoReplay
      ? { title: 'Replay unavailable', text: view.replayError.message, busy: false }
      : noSteps ? { title: 'No replay for this investigation', text: replay ? 'No click with a usable capture was recorded. The report is still available.' : expectedNoReplay ? 'No replay was recorded for this investigation. The report is still available.' : 'The replay artifact was not returned. The report is still available.', busy: false } : null)
    : fault ? { title: 'No replay available', text: 'A replay is only produced when an investigation finishes.', busy: false }
    : { title: 'Waiting for the replay', text: 'Captures appear after the investigation finishes. This is not a live view.', busy: true };
  const say = done ? 'All done! Your report is ready.' : fault ? fault.bubble : stage === 'exploring' && lastAction ? `Tried "${lastAction.slice(0, 30)}"` : (stage && BUBBLE[stage]) || 'Getting my gear ready…';
  const observed = report?.chain_verification.observed_chain_id as number | null | undefined;

  async function cancel() {
    setCancelling(true); setActionError(null);
    try { await api.cancel(id); } catch (error) { setActionError((error as ApiError).message); setCancelling(false); }
  }
  async function retry() {
    setActionError(null);
    try { navigate(`/jobs/${(await api.create(job!.request)).id}`); } catch (error) { setActionError((error as ApiError).message); }
  }

  const tiles: [string, number | null, string][] = [
    ['Controls', report ? report.exploration.controls_found : controls ?? null, report ? 'found' : 'on first view'],
    ['Actions', report ? report.exploration.interactions : active || actions.length ? actions.length : null, 'recorded'],
    ['Recommendations', report ? report.recommendations.length : null, report ? 'in the report' : 'after analysis'],
  ];
  return (
    <Shell {...shell}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16, paddingTop: 24 }}>
        <Stepper current={done ? 3 : 2} />
        <div className="row" style={{ minWidth: 0 }}>
          <div className="urlchip"><span className="mono muted">TARGET</span><span className="mono url">{job.request.url}</span></div>
          <span className={`status ${done ? 'success' : fault ? fault.cls : 'lime'}`} role="status" data-testid="job-status">{done ? 'Report ready' : fault ? fault.label : status === 'queued' ? 'Queued' : 'Investigating'}</span>
          {active && <button className="btn secondary" type="button" onClick={cancel} disabled={cancelling}>{cancelling ? 'Cancelling…' : 'Cancel'}</button>}
        </div>
      </div>
      <RecordedNotice source={job.source} />
      {view.reconnecting && <div className="msg warning" role="status"><span className="badge paper">Reconnecting</span><p>The connection to the backend was interrupted. What you see may be out of date.</p></div>}
      {actionError && <div className="msg critical" role="alert"><span className="badge paper">Request failed</span><p>{actionError}</p></div>}
      {view.resultsError && <div className="msg critical" role="alert"><span className="badge paper">Report unavailable</span><p>{view.resultsError}</p></div>}

      {done && (
        <div className="panel featured lime" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16, marginTop: 24, padding: '24px 32px' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}><span className="mono">REPORT READY</span><h2 style={{ margin: '4px 0' }}>Mon finished investigating.</h2><p style={{ margin: 0 }}>Your analysis report is ready to read.</p></div>
          <Link className="btn secondary btn-big" to={`/jobs/${id}/report`}>View Analysis Report</Link>
        </div>
      )}
      {fault && (
        <div className={`panel featured ${fault.cls}`} role="alert" style={{ marginTop: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <span className="badge paper">{fault.badge}</span><h3 style={{ margin: '8px 0 4px' }}>{fault.title}</h3>
            <p style={{ margin: 0 }}>{job.error?.message ?? 'No report was produced.'}</p>
            {job.error && <p className="mono" style={{ margin: '8px 0 0' }}>{job.error.code}</p>}
          </div>
          <div className="row"><button className="btn" type="button" onClick={retry}>Try again</button><Link className="btn secondary" to="/setup">Back to setup</Link>{backup && <Link className="btn secondary" to={`/jobs/${backup}`}>Open a recorded earlier run</Link>}</div>
        </div>
      )}

      <div className="grid" style={{ marginTop: 24, paddingBottom: 64 }}>
        <div className="a-vp" style={{ display: 'grid', gap: 32, alignContent: 'start', minWidth: 0 }}>
        {done && report && <FindingsTour key={id} jobId={id} stops={tourStops(report)} />}
        <section aria-label="Investigation replay">
          <div className="row" style={{ marginBottom: 12 }}><h2 style={{ margin: 0 }}>{active ? 'Live Investigation' : 'Investigation Replay'}</h2></div>
          {active ? <LiveView jobId={id} url={job.request.url} monState={monState} bubble={say} />
            : <ReplayStage jobId={id} url={job.request.url} replay={done ? replay : null} monState={monState} bubble={say} overlay={overlay} />}
        </section>
        </div>

        <aside className="a-side" aria-label="Investigation details" style={{ display: 'grid', gap: 16 }}>
          <section className="panel">
            <span className="mono muted">CURRENT STAGE</span>
            <h3 style={{ margin: '4px 0' }}>{done ? 'Report ready' : fault ? `Stopped: ${fault.label.toLowerCase()}` : info?.[2] ?? 'Waiting in the queue'}</h3>
            <p style={{ margin: 0, fontSize: 15 }}>{done ? 'Mon finished investigating.' : fault ? job.error?.message ?? 'The job did not finish.' : info?.[3] ?? 'Waiting for the backend to start this job.'}</p>
          </section>
          <section className="panel">
            <div style={{ marginBottom: 12 }}><span className="mono muted">EVIDENCE SO FAR</span></div>
            <div className="tiles">{tiles.map(([label, value, sub]) => (
              <div className="tile" key={label}><div className={`v ${value === null ? 'na' : ''}`}>{value ?? 'Not available'}</div><span className="mono">{label}</span><span className="mono muted">{sub}</span></div>
            ))}</div>
            <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #181818' }}>
              <span className="mono muted">DETECTED NETWORK</span>
              <div style={{ marginTop: 4 }}><strong>{observed ? (observed === 143 ? 'Monad Mainnet (143)' : `Chain ID ${observed}`) : 'Not available'}</strong></div>
              <p className="mono muted" style={{ margin: '4px 0 0' }}>{observed ? 'Source: the page’s own network replies.' : 'No network evidence observed.'}</p>
            </div>
          </section>
        </aside>

        <section className="a-tl panel" aria-label="Investigation timeline">
          <div className="sec" style={{ marginBottom: 16 }}><h3 style={{ margin: 0 }}>Investigation timeline</h3><span className="mono muted">DONE · NOW · NEXT</span></div>
          <ol className="tl-list">
            {STAGES.map(([name, next, now], position) => {
              const reached = events.some((e) => e.type === 'stage' && e.payload.stage === name);
              const isNow = active && name === stage;
              const stopped = Boolean(fault) && name === stage;
              const finished = reached && !isNow && !stopped;
              const row = (
                <li className={`tl ${isNow ? 'now' : stopped ? 'stop' : finished ? 'done' : 'next'}`} key={name}>
                  <span className={`mark ${finished ? 'success' : stopped ? fault!.cls : 'paper'}`} aria-hidden="true">{finished ? '✓' : isNow ? '…' : stopped ? '!' : ''}</span>
                  <span className="tx">{finished || isNow || stopped ? now : next}</span>
                  <span className="mono">{isNow ? 'Now' : stopped ? fault!.label : finished ? 'Done' : fault ? 'Not run' : position > stageIndex ? 'Next' : ''}</span>
                </li>
              );
              if (name !== 'exploring' || !actions.length) return row;
              return [row, ...actions.map((event) => (
                <li className="tl done" key={event.seq} style={{ marginLeft: 24 }}>
                  <span className={`mark ${event.payload.outcome === 'effect' || event.payload.outcome === 'no-effect' ? 'success' : 'paper'}`} aria-hidden="true">→</span>
                  <span className="tx break">Tried “{String(event.payload.label)}”</span><span className="mono">{String(event.payload.outcome)}</span>
                </li>
              ))];
            })}
            {events.filter((e) => e.type === 'warning').map((e) => <li className="tl stop" key={e.seq}><span className="mark warning" aria-hidden="true">!</span><span className="tx">Warning: {String(e.payload.code).replaceAll('_', ' ')}</span></li>)}
          </ol>
        </section>
      </div>
    </Shell>
  );
}
