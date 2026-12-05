// The page Mon is investigating, as periodic screenshots. Mon's wandering is decoration and points at nothing.
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { MON } from '../ui.tsx';
import type { MonState } from './ReplayStage.tsx';

const SPOTS = [[16, 94], [46, 62], [80, 40], [66, 92], [28, 48], [86, 78], [52, 96]] as const;

export function LiveView({ jobId, url, monState, bubble }: { jobId: string; url: string; monState: MonState; bubble: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((t) => t + 1), 2000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    // Load off screen first so a missing or half-written frame never replaces the last good one.
    const next = `${api.liveUrl(jobId)}?t=${tick}`;
    const image = new Image();
    image.onload = () => setSrc(next);
    image.src = next;
    return () => { image.onload = null; };
  }, [jobId, tick]);
  const [x, y] = SPOTS[Math.floor(tick / 2) % SPOTS.length]!;

  return (
    <div className="frame">
      <div className="frame-bar"><span className="dots" aria-hidden="true"><i /><i /><i /></span><span className="mono frame-url">{url}</span><span className="badge">LIVE PREVIEW</span></div>
      <div className="vp">
        {src ? <img className="capture" data-testid="live-capture" src={src} alt="Recent screenshot of the page being investigated" />
          : <div className="panel featured vp-overlay"><h3>Opening the page…</h3><p className="muted" style={{ fontSize: 15 }}>The first capture appears once the page loads.</p><div className="ind" role="progressbar" aria-label="Working, duration unknown" /></div>}
        <div className="walker" data-testid="mon" data-state={monState} style={{ left: `${x}%`, top: `${y}%`, transition: 'left 2.4s ease-in-out, top 2.4s ease-in-out' }}>
          <div className={`bubble ${x > 50 ? 'l' : 'r'}`}>{bubble}</div>
          <img src={MON} alt={`Mon, the Demonstra mascot, ${monState}`} />
        </div>
      </div>
      <div className="frame-foot mono">SCREENSHOTS EVERY FEW SECONDS · NOT AN INTERACTIVE BROWSER</div>
    </div>
  );
}
