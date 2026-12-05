import { useEffect } from 'react';
import { Link, MON } from '../ui.tsx';

const grid = (min: number) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${min}px), 1fr))`, gap: 16, marginTop: 16 });
const section = { padding: '48px 0', scrollMarginTop: 20 };

export function Landing() {
  useEffect(() => { if (window.location.hash) document.querySelector(window.location.hash)?.scrollIntoView(); }, []);
  return (
    <div className="page landing"><div className="wrap">
      <header className="topbar">
        <span className="brand">◇ DEMONSTRA</span>
        <span className="mono">DETERMINISTIC DAPP EXPLORATION</span>
        <nav aria-label="Page sections" className="row" style={{ gap: 8 }}>
          <a className="nav-link" href="#how">How it works</a>
          <a className="nav-link" href="#modules">Modules</a>
          <a className="nav-link" href="#report">Sample report</a>
          <Link className="btn" to="/setup">Deploy Mon →</Link>
        </nav>
      </header>
      <section style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 32, padding: '64px 0 48px' }}>
        <div style={{ flex: '1 1 480px', minWidth: 0, maxWidth: 680 }}>
          <span className="badge purple">DAPP EXPLORATION</span>
          <h1 style={{ marginTop: 16 }}>Serious analysis.<br />Playful delivery.</h1>
          <p style={{ fontSize: 20, maxWidth: 560 }}>Mon explores a dApp with the same rules every time and reports what it observed. Summary first, then the journey, then the evidence.</p>
          <div className="row" style={{ gap: 16, marginTop: 24 }}>
            <Link className="btn" to="/setup">Deploy Mon →</Link>
            <a className="btn secondary" href="#report">See a sample report</a>
          </div>
          <p className="mono muted" style={{ marginTop: 24 }}>Local preview. Uses no real funds and signs no transactions.</p>
        </div>
        <div style={{ flex: '0 1 340px', minWidth: 0, width: '100%' }}>
          <div className="mon-stage" data-state="idle" style={{ width: 'min(320px, 100%)' }}><img className="mon-figure" src={MON} alt="Mon, the Demonstra mascot" /></div>
        </div>
      </section>
      <section id="how" style={section}>
        <h2>01 / How it works</h2>
        <div style={grid(280)}>
          <article className="panel"><span className="badge lime">STEP 1</span><h3 style={{ marginTop: 12 }}>Point Mon at a dApp</h3><p>Enter the target dApp URL. Network and contract hints are optional.</p><span className="mono">TARGET_URL · OPTIONAL HINTS</span></article>
          <article className="panel"><span className="badge lime">STEP 2</span><h3 style={{ marginTop: 12 }}>Mon explores</h3><p>Mon walks the dApp's flow step by step. What you see on screen follows what actually happens, never a guess.</p><span className="mono">STATUS · FROM REAL EVENTS</span></article>
          <article className="panel"><span className="badge lime">STEP 3</span><h3 style={{ marginTop: 12 }}>Read the report</h3><p>Start with the summary, follow the observed journey, then check the evidence behind each finding.</p><span className="mono">SUMMARY → JOURNEY → EVIDENCE</span></article>
        </div>
      </section>
      <section id="modules" style={section}>
        <h2>02 / Three analysis modules</h2>
        <div style={grid(280)}>
          <article className="panel"><span className="badge lime">WEB2 READINESS</span><h3 style={{ marginTop: 12 }}>Usability and recovery</h3><p>Checks observable onboarding, terminology, network handling, recovery and feedback.</p></article>
          <article className="panel"><span className="badge purple">RPC EFFICIENCY</span><h3 style={{ marginTop: 12 }}>Application RPC behaviour</h3><p>Measures eligible requests, duplication, batching and idle polling from the page.</p></article>
          <article className="panel"><span className="badge info">MONAD INTELLIGENCE</span><h3 style={{ marginTop: 12 }}>Chain and contract evidence</h3><p>Separates page observations, supplied hints and bounded read-only Monad RPC results.</p></article>
        </div>
        <p className="mono muted" style={{ marginTop: 12 }}>All three modules run for each investigation. Missing evidence remains unknown or not evaluated.</p>
      </section>
      <section id="report" style={section}>
        <div className="row"><h2 style={{ margin: 0 }}>03 / What a report looks like</h2><span className="badge info">DEMO DATA</span></div>
        <p className="muted" style={{ marginTop: 12 }}>Illustrative example. These values are not from a real scan.</p>
        <article className="panel" style={{ marginTop: 16 }}>
          <h3>Journey map</h3>
          <div className="row" style={{ gap: 8 }}><div className="step success">Connect ✓</div><span aria-hidden="true">→</span><div className="step warning">Approve !</div><span aria-hidden="true">→</span><div className="step">Confirm</div></div>
        </article>
        <div style={grid(340)}>
          <article className="panel">
            <h3>Observed step duration</h3>
            <div className="bar"><span>Connect</span><div className="track"><div className="fill" style={{ width: '25%' }} /></div><span className="mono">2.1 s</span></div>
            <div className="bar"><span>Approve</span><div className="track"><div className="fill" style={{ width: '100%', background: '#FFB347' }} /></div><span className="mono">8.4 s</span></div>
            <div className="bar"><span>Confirm</span><div className="track"><div className="fill" style={{ width: '14%' }} /></div><span className="mono">1.2 s</span></div>
          </article>
          <article className="panel featured"><span className="badge warning">Medium</span><h3 style={{ marginTop: 12 }}>Unclear approval context</h3><p>Illustrative finding. Evidence is required in a real report.</p><details><summary>Inspect evidence</summary><p className="mono">DEMO · approval step · no real trace attached.</p></details></article>
        </div>
      </section>
      <section style={{ padding: '48px 0' }}>
        <h2>04 / Honest by design</h2>
        <div style={grid(280)}>
          <article className="panel"><h3>No invented numbers</h3><p>No made-up drop-off, scores or completion percentages. When a duration is unknown, the progress bar says so.</p></article>
          <article className="panel"><h3>Evidence first</h3><p>A finding without evidence is not a finding. Each one points back to what Mon observed.</p></article>
          <article className="panel"><h3>Mon follows real events</h3><p>Scan and completion states come from the backend. Nothing is simulated to look busy.</p></article>
        </div>
      </section>
      <section style={{ padding: '48px 0 64px' }}>
        <div className="panel featured lime" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 24, padding: 32 }}>
          <div style={{ flex: '1 1 360px', minWidth: 0 }}>
            <span className="mono">READY WHEN YOU ARE</span>
            <h2 style={{ fontSize: 40, marginTop: 8 }}>Deploy Mon?</h2>
            <p style={{ maxWidth: 520 }}>Pick a dApp and let Mon explore it.</p>
            <Link className="btn secondary" to="/setup">Deploy Mon →</Link>
          </div>
          <div style={{ flex: '0 1 200px', width: '100%' }}><div className="mon-stage" data-state="still" style={{ width: 'min(180px, 100%)' }}><img className="mon-figure" src={MON} alt="" /></div></div>
        </div>
      </section>
      <footer className="bottombar"><span className="brand">◇ DEMONSTRA</span><span className="mono muted">LOCAL PREVIEW · THE SAMPLE REPORT ABOVE IS DEMO DATA</span></footer>
    </div></div>
  );
}
