// DOM-based control discovery + scroll-and-discover engine. Generic: no fixture ids or annotations are read.
export const ctrlKey = (c) => [c.tag, (c.name || '').toLowerCase(), c.href || '', (c.context || '').toLowerCase()].join('|');

const DISCOVER = () => {
  const SEL = 'button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=textbox],[role=option]';
  const nameOf = (el) => (el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') || ((el.tagName === 'INPUT' && ['button', 'submit'].includes(el.type)) ? el.value : '') || el.innerText || el.getAttribute('title') || el.getAttribute('alt') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const ctxOf = (el) => { const c = el.closest('li,article,section,tr,.card,.row'); if (!c) return ''; const h = c.querySelector('h1,h2,h3,h4,strong,b'); return ((h ? h.innerText : c.innerText) || '').trim().replace(/\s+/g, ' ').slice(0, 40); };
  const out = [], vw = innerWidth, vh = innerHeight;
  const visit = (root) => {
    for (const el of root.querySelectorAll(SEL)) {
      const s = getComputedStyle(el), r = el.getBoundingClientRect();
      const visible = s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0 && r.width > 0 && r.height > 0;
      out.push({ tag: el.tagName.toLowerCase(), role: el.getAttribute('role'), type: el.getAttribute('type'), name: nameOf(el), href: el.getAttribute('href') || '', context: ctxOf(el), visible, disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
        rect: { x: r.x, y: r.y, w: r.width, h: r.height }, inViewport: r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw });
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
  };
  visit(document);
  return out;
};
async function frameOffset(frame) { let x = 0, y = 0, w = 0, h = 0; for (let f = frame; f.parentFrame(); f = f.parentFrame()) { const el = await f.frameElement().catch(() => null); const b = el && await el.boundingBox().catch(() => null); if (!b) return null; x += b.x; y += b.y; if (f === frame) { w = b.width; h = b.height; } } return { x, y, w, h }; }
export async function listFrames(page) { const out = []; for (const [i, frame] of page.frames().entries()) { const off = frame === page.mainFrame() ? { x: 0, y: 0, w: 0, h: 0 } : await frameOffset(frame); if (off) out.push({ i, frame, off }); } return out; }
// all controls in all frames (incl. cross-origin via Playwright/CDP) with rects in main-viewport coordinates
export async function discover(page) {
  const vp = page.viewportSize() || { width: 1280, height: 800 }, all = [];
  for (const { i, frame, off } of await listFrames(page)) {
    let list; try { list = await frame.evaluate(DISCOVER); } catch { continue; }
    for (const c of list) { const r = { x: c.rect.x + off.x, y: c.rect.y + off.y, w: c.rect.w, h: c.rect.h }; all.push({ ...c, frame: i, rect: r, inViewport: c.inViewport && r.x + r.w > 0 && r.y + r.h > 0 && r.x < vp.width && r.y < vp.height }); }
  }
  return all;
}

const SCROLLERS = () => {
  const list = [], counts = {};
  const de = document.scrollingElement;
  if (de.scrollHeight > innerHeight + 2 || de.scrollWidth > innerWidth + 2) list.push({ el: null, sig: 'window' });
  for (const el of document.querySelectorAll('*')) {
    const s = getComputedStyle(el); if (!/(auto|scroll)/.test(s.overflowY + s.overflowX)) continue;
    const r = el.getBoundingClientRect(); if (r.width < 40 || r.height < 20 || s.display === 'none') continue;
    if (el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2) { const base = `${el.tagName}#${el.id}.${el.className}:${Math.round(r.width)}x${Math.round(r.height)}`; counts[base] = (counts[base] || 0) + 1; list.push({ el, sig: `${base}#${counts[base]}` }); }
  }
  window.__demScrollers = list.map((x) => x.el);
  return list.map((x, i) => ({ idx: i, sig: x.sig }));
};
const METRICS = (idx) => { const el = idx === null ? document.scrollingElement : window.__demScrollers[idx]; if (!el) return null; const r = idx === null ? { x: 0, y: 0, width: innerWidth, height: innerHeight } : el.getBoundingClientRect();
  return { top: el.scrollTop, left: el.scrollLeft, ch: el.clientHeight, cw: el.clientWidth, sh: el.scrollHeight, sw: el.scrollWidth, rect: { x: r.x, y: r.y, w: r.width, h: r.height } }; };
const JSSCROLL = ({ idx, dx, dy }) => { const el = idx === null ? document.scrollingElement : window.__demScrollers[idx]; el.scrollBy({ top: dy, left: dx, behavior: 'instant' }); };
// pick a point inside the window viewport that is NOT over an inner scroller (so a wheel event scrolls the page)
const WINDOW_POINT = () => { const vw = innerWidth, vh = innerHeight; for (const fx of [0.5, 0.2, 0.8, 0.05, 0.95]) for (const fy of [0.5, 0.3, 0.7, 0.15, 0.85]) { const x = vw * fx, y = vh * fy; let el = document.elementFromPoint(x, y), ok = true; while (el && el !== document.body && el !== document.documentElement) { const s = getComputedStyle(el); if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2) { ok = false; break; } el = el.parentElement; } if (ok) return { x, y }; } return { x: vw / 2, y: vh / 2 }; };

export function trackNetwork(page) { const st = { inflight: 0 }; page.on('request', () => st.inflight++); page.on('requestfinished', () => st.inflight--); page.on('requestfailed', () => st.inflight--); page.__net = st; return st; }
export async function settle(page, quietMs = 200, maxMs = 1500, netAware = false) {
  if (netAware && page.__net) { const t0 = performance.now(); while (page.__net.inflight > 0 && performance.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 25)); }
  await page.evaluate(([q, m]) => new Promise((resolve) => { let t = setTimeout(done, q); const start = performance.now();
    const mo = new MutationObserver(() => { clearTimeout(t); if (performance.now() - start > m) return done(); t = setTimeout(done, q); });
    mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    function done() { mo.disconnect(); resolve(); } setTimeout(done, m); }), [quietMs, maxMs]);
}

// Scroll every scrollable area (page + inner containers), discovering controls after each step.
export async function scrollDiscover(page, o = {}) {
  const P = { mode: 'wheel', maxStepsPerScroller: 40, maxControls: 400, budgetMs: 20000, stallK: 3, stepFrac: 0.8, quietMs: 200, maxRounds: 6, netAware: false, probe: false, endWaitMs: 0, ...o };
  const t0 = performance.now(), seen = new Map(), steps = [], done = new Set(); let stop = 'complete', nScroll = 0;
  const add = (list) => { let n = 0; for (const c of list) { if (!c.visible || c.disabled) continue; const k = ctrlKey(c); const prev = seen.get(k); if (!prev) { seen.set(k, { ...c, everInViewport: c.inViewport }); n++; } else if (c.inViewport && !prev.everInViewport) { prev.everInViewport = true; n++; } } return n; };  // progress = a new control OR an already-known control brought on screen
  add(await discover(page));
  const over = () => (performance.now() - t0 > P.budgetMs ? 'time_budget' : seen.size >= P.maxControls ? 'control_cap' : null);
  outer: for (let round = 0; round < P.maxRounds; round++) {
    const scs = []; for (const f of await listFrames(page)) { try { for (const s of await f.frame.evaluate(SCROLLERS)) scs.push({ ...s, f, sig: `f${f.i}:${s.sig}` }); } catch { /* frame gone */ } }
    const todo = scs.filter((s) => !done.has(s.sig)); if (!todo.length) break;
    for (const s of todo) {
      done.add(s.sig); const idx = s.sig.endsWith(':window') ? null : s.idx, fr = s.f.frame, off = s.f.off;
      for (const axis of ['y', 'x']) {
        let stall = 0, extra = 0, prev = await fr.evaluate(METRICS, idx), visited = [prev[axis === 'y' ? 'top' : 'left']], reason = 'bottom';
        if (axis === 'x' && !(prev.sw > prev.cw + 2)) continue; if (axis === 'y' && !(prev.sh > prev.ch + 2)) continue;
        for (let i = 0; i < P.maxStepsPerScroller; i++) {
          const o2 = over(); if (o2) { stop = o2; break outer; }
          const px = Math.round((axis === 'y' ? prev.ch : prev.cw) * P.stepFrac), dx = axis === 'x' ? px : 0, dy = axis === 'y' ? px : 0;
          if (P.mode === 'js') await fr.evaluate(JSSCROLL, { idx, dx, dy });
          else { const lp = idx === null ? await fr.evaluate(WINDOW_POINT) : { x: prev.rect.x + prev.rect.w / 2, y: prev.rect.y + prev.rect.h / 2 }; const pt = { x: lp.x + off.x, y: lp.y + off.y }; await page.mouse.move(pt.x, pt.y); await page.mouse.wheel(dx, dy); }
          nScroll++; await settle(page, P.quietMs, 1500, P.netAware);
          const m = await fr.evaluate(METRICS, idx); const nNew = add(await discover(page));
          const pos = m[axis === 'y' ? 'top' : 'left'], was = prev[axis === 'y' ? 'top' : 'left'];
          steps.push({ scroller: s.sig, axis, pos: Math.round(pos), new_controls: nNew, grew: (axis === 'y' ? m.sh - prev.sh : m.sw - prev.sw) });
          const atEnd = axis === 'y' ? pos + m.ch >= m.sh - 1 : pos + m.cw >= m.sw - 1, grew = (axis === 'y' ? m.sh > prev.sh : m.sw > prev.sw);
          if (pos < was - 5 && visited.some((v) => Math.abs(v - pos) < 5)) { reason = 'wraparound'; prev = m; break; }
          visited.push(pos);
          if (Math.abs(pos - was) < 1 && !grew) { reason = 'stuck'; prev = m; break; }
          stall = nNew === 0 ? stall + 1 : 0; prev = m;
          if ((atEnd && !grew) || stall >= P.stallK) {
            if (P.endWaitMs > 0 && extra < 3) { extra++; await page.waitForTimeout(P.endWaitMs); await settle(page, P.quietMs, 1500, P.netAware); const m2 = await fr.evaluate(METRICS, idx), n2 = add(await discover(page)); if (m2.sh > m.sh || m2.sw > m.sw || n2 > 0) { prev = m2; stall = 0; steps.push({ scroller: s.sig, axis, late_content: true, new_controls: n2 }); continue; } }
            reason = atEnd && !grew ? 'bottom' : 'novelty_stall'; break; }
          if (i === P.maxStepsPerScroller - 1) reason = 'step_cap';
        }
        steps.push({ scroller: s.sig, axis, stop: reason }); if (reason === 'step_cap' && stop === 'complete') stop = 'step_cap';
      }
    }
  }
  // wheel probe: page has no detectable scroller (custom/transform scrolling) -> try blind wheel steps and watch for new controls
  if (P.probe && stop === 'complete' && done.size === 0) {
    const vp = page.viewportSize(); let stall = 0, i = 0;
    for (; i < P.maxStepsPerScroller && stall < P.stallK; i++) { const o2 = over(); if (o2) { stop = o2; break; }
      await page.mouse.move(vp.width / 2, vp.height / 2); await page.mouse.wheel(0, Math.round(vp.height * P.stepFrac)); nScroll++; await settle(page, P.quietMs, 1500, P.netAware);
      const nNew = add(await discover(page)); steps.push({ scroller: 'probe', axis: 'y', new_controls: nNew }); stall = nNew === 0 ? stall + 1 : 0; }
    steps.push({ scroller: 'probe', stop: i >= P.maxStepsPerScroller ? 'step_cap' : 'novelty_stall' }); if (i >= P.maxStepsPerScroller) stop = 'step_cap';
  }
  const reasons = steps.filter((s) => s.stop).map((s) => s.stop);
  if (stop === 'complete') stop = reasons.includes('step_cap') ? 'step_cap' : reasons.includes('wraparound') ? 'wraparound' : reasons.includes('novelty_stall') ? 'novelty_stall' : reasons.includes('stuck') ? 'stuck' : 'complete';
  return { controls: [...seen.values()], keys: [...seen.keys()], stop, scroller_stops: reasons, scrollers_found: done.size, scroll_actions: nScroll, steps, ms: Math.round(performance.now() - t0) };
}
