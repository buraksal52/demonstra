// Mon on the landing page: laughs when hovered, jumps when poked. Decoration only.
import { useEffect, useState } from 'react';
import { MON } from '../ui.tsx';

const LAUGHING = '/mascot/mon-tickled.svg';

export function TicklishMon() {
  const [on, setOn] = useState(false);
  const [pokes, setPokes] = useState(0);
  useEffect(() => { new Image().src = LAUGHING; }, []); // no flash on the first hover
  return (
    <button type="button" className={`mon-stage tickle ${on ? 'on' : ''}`} data-state="idle" style={{ width: 'min(320px, 100%)' }} aria-label="Tickle Mon, the Demonstra mascot"
      onPointerEnter={() => setOn(true)} onPointerLeave={() => setOn(false)} onFocus={() => setOn(true)} onBlur={() => setOn(false)}
      onClick={() => { setPokes((n) => n + 1); setOn(true); }}>
      <span className={pokes ? 'tickle-jump' : ''} key={pokes}><img className="mon-figure" src={on ? LAUGHING : MON} alt="Mon, the Demonstra mascot" /></span>
    </button>
  );
}
