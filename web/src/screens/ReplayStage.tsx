import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { boxInContainer, containRect, monAnchor } from '../geometry.ts';
import { MON } from '../ui.tsx';
import type { ReplayArtifact } from '../../../src/contract.ts';

export type MonState = 'idle' | 'scrolling' | 'inspecting' | 'exploring' | 'thinking' | 'victory';
const OUTCOME: Record<string, string> = { effect: 'something changed', 'no-effect': 'nothing changed', 'wrong-target': 'the click landed elsewhere', refused: 'not clickable' };

function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Mon in a browser frame. With a replay it walks the recorded targets; without one it only reflects the job state. */
export function ReplayStage({ jobId, url, replay, monState, bubble, overlay }: { jobId: string; url: string; replay: ReplayArtifact | null; monState: MonState; bubble: string; overlay: { title: string; text: string; busy: boolean } | null }) {
  const [ref, size] = useSize();
  const steps = replay?.steps ?? [];
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [loaded, setLoaded] = useState<{ image: string; width: number; height: number } | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const [arrived, setArrived] = useState(false);
  const step = steps[Math.min(index, steps.length - 1)] ?? null;

  useEffect(() => { setIndex(0); setPlaying(true); }, [replay]);
  useEffect(() => {
    setArrived(false);
    const arrive = window.setTimeout(() => setArrived(true), 850); // matches the walker transition
    return () => window.clearTimeout(arrive);
  }, [index]);
  useEffect(() => {
    if (!playing || steps.length < 2) return;
    if (index >= steps.length - 1) { setPlaying(false); return; }
    const next = window.setTimeout(() => setIndex((i) => i + 1), 2800);
    return () => window.clearTimeout(next);
  }, [playing, index, steps.length]);

  const imageReady = Boolean(step && loaded?.image === step.image);
  const content = step && loaded && imageReady ? containRect(size.width, size.height, loaded.width, loaded.height) : null;
  const box = step && content ? boxInContainer(step.normalized_bbox, content) : null;
  const monWidth = Math.min(Math.max(size.width * 0.12, 64), 130);
  const anchor = box ? monAnchor(box, size.width, size.height, monWidth, 56) : { x: size.width / 2, y: size.height * 0.92 };
  const state: MonState = box ? (arrived ? 'inspecting' : 'exploring') : monState;
  const say = step && box ? `"${step.label.slice(0, 40)}": ${OUTCOME[step.outcome] ?? step.outcome}.` : bubble;

  return (
    <>
      <div className="frame">
        <div className="frame-bar"><span className="dots" aria-hidden="true"><i /><i /><i /></span><span className="mono frame-url">{url}</span><span className="badge">RECORDED CAPTURE</span></div>
        <div className="vp" ref={ref}>
          {step && broken !== step.image && <img key={step.image} className="capture" src={api.imageUrl(jobId, step.image)} alt={`Recorded screenshot before clicking ${step.label}`}
            onLoad={(e) => setLoaded({ image: step.image, width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })} onError={() => setBroken(step.image)} />}
          {step && broken === step.image && <div className="panel vp-overlay"><h3>This capture could not be loaded</h3></div>}
          {box && step && (
            <div className="hl" data-testid="target-box" style={{ left: box.x - 3, top: box.y - 3, width: box.width + 6, height: box.height + 6 }}>
              <span className={`hl-tag ${box.y + box.height + 40 > size.height ? 'above' : ''} ${box.x > size.width * 0.65 ? 'right' : ''}`}>INSPECTING · {step.label.slice(0, 24)}</span>
            </div>
          )}
          {overlay && (
            <div className="panel featured vp-overlay"><h3>{overlay.title}</h3><p className="muted" style={{ fontSize: 15 }}>{overlay.text}</p>
              {overlay.busy && <div className="ind" role="progressbar" aria-label="Working, duration unknown" />}</div>
          )}
          {size.width > 0 && <div className="walker" data-testid="mon" data-state={state} style={{ left: anchor.x, top: anchor.y, width: monWidth }}>
            {say && <div className={`bubble ${anchor.x > size.width / 2 ? 'l' : 'r'}`}>{say}</div>}
            <img src={MON} alt={`Mon, the Demonstra mascot, ${state}`} />
          </div>}
        </div>
        <div className="frame-foot mono">EVIDENCE-BASED REPLAY · NOT A LIVE BROWSER · {steps.length ? 'RECORDED SCREENSHOTS FROM THIS JOB' : 'NO RECORDED CAPTURE YET'}</div>
      </div>
      {steps.length > 0 && (
        <div className="controls">
          <button className="btn secondary" type="button" onClick={() => { if (!playing && index >= steps.length - 1) setIndex(0); setPlaying(!playing); }}>{playing ? 'Pause replay' : 'Play replay'}</button>
          <button className="btn secondary" type="button" disabled={index === 0} onClick={() => { setPlaying(false); setIndex(index - 1); }}>Back</button>
          <button className="btn secondary" type="button" disabled={index >= steps.length - 1} onClick={() => { setPlaying(false); setIndex(index + 1); }}>Next</button>
          <span className="mono" role="status">STEP {Math.min(index, steps.length - 1) + 1} / {steps.length}</span>
        </div>
      )}
    </>
  );
}
