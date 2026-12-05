import type { MouseEvent, ReactNode } from 'react';
import type { RecordedSource } from '../../src/contract.ts';

export function navigate(to: string) {
  window.history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}
export function Link({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  const click = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault(); navigate(to);
  };
  return <a href={to} className={className} onClick={click}>{children}</a>;
}

export function Shell({ label, footer, children }: { label: string; footer: string; children: ReactNode }) {
  return (
    <div className="page"><div className="wrap">
      <header className="topbar">
        <Link to="/" className="brand">◇ DEMONSTRA</Link>
        <span className="mono">{label}</span>
        <nav aria-label="Page sections" className="row" style={{ gap: 8 }}>
          <a className="nav-link" href="/#how">How it works</a>
          <a className="nav-link" href="/#report">Sample report</a>
        </nav>
      </header>
      {children}
      <footer className="bottombar">
        <span className="brand">◇ DEMONSTRA</span>
        <span className="mono muted">{footer}</span>
      </footer>
    </div></div>
  );
}

export function Stepper({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol className="stepper" aria-label={`Progress, step ${current} of 3`}>
      {['Setup', 'Investigation', 'Report'].map((name, index) => {
        const step = index + 1;
        return (
          <li className="stw" key={name}>
            <span className={`st ${step < current ? 'st-done' : step === current ? 'st-now' : ''}`} aria-current={step === current ? 'step' : undefined}>
              <span className="n">{step < current ? '✓' : step}</span>{name}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export const MON = '/mascot/mon-front.svg';

/** Says plainly that what follows was not produced by a live run just now. */
export function RecordedNotice({ source }: { source: RecordedSource | null | undefined }) {
  if (!source) return null;
  const when = new Date(source.capturedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const real = source.kind === 'recorded_real';
  return (
    <div className="msg info" role="note" data-testid="recorded-notice">
      <span className="badge paper">{real ? 'Recorded real run' : 'Controlled demo'}</span>
      <p>{real ? `Captured from a real site on ${when}. This is a saved earlier run, not a live analysis.` : `Recorded on ${when} against a local test page. It is not a real dApp and not a live analysis.`}</p>
    </div>
  );
}
