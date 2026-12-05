// Actuation methods, hit-testing and post-click verification sensors.
import { listFrames } from './discover.mjs';

export const SENSOR_INIT = `(() => { if (window.__demInit) return; window.__demInit = 1; window.__demMut = 0; window.__demClicks = [];
  const start = () => { try { new MutationObserver((m) => { window.__demMut += m.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); } catch (e) {} };
  start();
  addEventListener('click', (e) => { const p = e.composedPath(), el = p[0]; window.__demClicks.push({ tag: el && el.tagName, text: ((el && (el.innerText || el.textContent)) || '').trim().slice(0, 40), hitTarget: !!(window.__demTarget && p.includes(window.__demTarget)), x: e.clientX, y: e.clientY }); }, true); })();`;

const FIND = ({ label }) => {
  const n = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(), want = n(label), cands = [];
  const own = (el) => Array.from(el.childNodes).filter((c) => c.nodeType === 3).map((c) => c.nodeValue).join(' ');
  const walk = (root) => { for (const el of root.querySelectorAll('*')) { const t = n(own(el) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || (['button', 'submit'].includes(el.type) ? el.value : '')); if (t && (t === want || (el.tagName === 'LABEL' && t.includes(want)))) cands.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document);
  if (!cands.length) return null;
  const el = cands[0]; window.__demTarget = el; const r = el.getBoundingClientRect(), s = getComputedStyle(el);
  let vis = r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; let op = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
  return { tag: el.tagName.toLowerCase(), rect: { x: r.x, y: r.y, w: r.width, h: r.height }, visible: vis, opacity: op, pointerEvents: s.pointerEvents, disabled: !!el.disabled, ariaDisabled: el.getAttribute('aria-disabled') === 'true', inViewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth };
};
const HIT = ({ x, y }) => { let el = document.elementFromPoint(x, y); if (!el) return { none: true }; while (el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; } const T = window.__demTarget;
  return { tag: el.tagName.toLowerCase(), iframe: el.tagName === 'IFRAME', isTarget: !!T && (el === T || T.contains(el) || (el.getRootNode && el.getRootNode().host === T)) }; };
const SCROLL_TO = () => { window.__demTarget.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); };

export async function resolveDOM(page, label) {
  for (const { i, frame, off } of await listFrames(page)) { let r; try { r = await frame.evaluate(FIND, { label }); } catch { continue; } if (r) return { ...r, frame, frameIndex: i, off, page: { x: r.rect.x + off.x, y: r.rect.y + off.y, w: r.rect.w, h: r.rect.h } }; }
  return null;
}
export async function hitTest(page, x, y) { // frame-aware elementFromPoint at page coordinates
  const frames = await listFrames(page); let cur = frames[0];
  for (let depth = 0; depth < 4; depth++) { const r = await cur.frame.evaluate(HIT, { x: x - cur.off.x, y: y - cur.off.y }).catch(() => ({ none: true })); if (!r.iframe) return r;
    const child = frames.find((f) => f.frame.parentFrame() === cur.frame && x >= f.off.x && y >= f.off.y && x <= f.off.x + f.off.w && y <= f.off.y + f.off.h); if (!child) return r; cur = child; }
  return { none: true };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function refreshRect(page, h) { const r = await h.frame.evaluate(() => { const el = window.__demTarget; if (!el) return null; const r = el.getBoundingClientRect(), s = getComputedStyle(el); let op = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) op *= Number(getComputedStyle(e).opacity); return { rect: { x: r.x, y: r.y, w: r.width, h: r.height }, visible: r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden', opacity: op, pointerEvents: s.pointerEvents, disabled: !!el.disabled, ariaDisabled: el.getAttribute('aria-disabled') === 'true', inViewport: r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth }; }); if (!r) return null; return { ...h, ...r, page: { x: r.rect.x + h.off.x, y: r.rect.y + h.off.y, w: r.rect.w, h: r.rect.h } }; }

// ---- methods: each returns { acted, refused, reason, point } ----
export const METHODS = {
  async 'dom-locator'(page, h, P) { const handle = await h.frame.evaluateHandle(() => window.__demTarget); try { await handle.asElement().click({ timeout: P.actionTimeoutMs }); return { acted: true }; } catch (e) { return { acted: false, refused: true, reason: /not visible|hidden/i.test(e.message) ? 'hidden' : /disabled/i.test(e.message) ? 'disabled' : /intercepts pointer/i.test(e.message) ? 'occluded' : /not stable/.test(e.message) ? 'unstable' : 'timeout' }; } },
  async 'dom-js'(page, h) { await h.frame.evaluate(() => window.__demTarget.click()); return { acted: true }; },
  async 'dom-force'(page, h, P) { const handle = await h.frame.evaluateHandle(() => window.__demTarget); try { await handle.asElement().click({ force: true, timeout: P.actionTimeoutMs }); return { acted: true }; } catch (e) { return { acted: false, refused: true, reason: 'error' }; } },
  async 'coord-center'(page, h) { const b = h.page; await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2); return { acted: true, point: [b.x + b.w / 2, b.y + b.h / 2] }; },
  async 'coord-hit-tested'(page, h0, P) {
    let h = h0; const t0 = performance.now();
    // wait for enabled + stable position
    let last = null, stable = 0; while (performance.now() - t0 < P.actionTimeoutMs) { h = (await refreshRect(page, h)) || h; if (h.visible && !h.disabled && !h.ariaDisabled) { const k = [h.rect.x, h.rect.y, h.rect.w, h.rect.h].map(Math.round).join(); stable = k === last ? stable + 1 : 0; last = k; if (stable >= 2) break; } else { stable = 0; last = null; } await sleep(P.stablePollMs); }
    if (!h.visible || h.opacity < 0.05) return { refused: true, reason: 'hidden' };
    if (h.disabled || h.ariaDisabled) return { refused: true, reason: 'disabled' };
    if (h.pointerEvents === 'none') return { refused: true, reason: 'not-clickable' };
    if (!h.inViewport) { await h.frame.evaluate(SCROLL_TO); await sleep(80); h = (await refreshRect(page, h)) || h; }
    const b = h.page, pts = [[0.5, 0.5], ...[0.15, 0.5, 0.85].flatMap((fy) => [0.15, 0.5, 0.85].map((fx) => [fx, fy])), [0.03, 0.03], [0.97, 0.97], [0.97, 0.03], [0.03, 0.97]];
    for (const [fx, fy] of pts) { const x = b.x + b.w * fx, y = b.y + b.h * fy; const r = await hitTest(page, x, y); if (r.isTarget) { await page.mouse.click(x, y); return { acted: true, point: [x, y], hit_probes: pts.indexOf(pts.find((q) => q[0] === fx && q[1] === fy)) + 1 }; } }
    return { refused: true, reason: 'occluded', hit_probes: pts.length };
  },
};
export const settleAfter = async (page, st, P) => { // wait until DOM is quiet and nothing is in flight
  const t0 = performance.now(); let lastMut = -1, quietSince = performance.now();
  while (performance.now() - t0 < P.postClickMaxMs) { const m = await totalMut(page); if (m !== lastMut || st.inflight > 0) { lastMut = m; quietSince = performance.now(); } if (performance.now() - quietSince >= P.postClickQuietMs) break; await sleep(40); }
  return Math.round(performance.now() - t0); };
export async function totalMut(page) { let s = 0; for (const f of page.frames()) s += await f.evaluate(() => window.__demMut || 0).catch(() => 0); return s; }
export async function collectFx(page) { const o = { target: 0, effect: 0, wrong: 0 }; for (const f of page.frames()) { const r = await f.evaluate(() => window.__fx || null).catch(() => null); if (r) { o.target += r.target || 0; o.effect += r.effect || 0; o.wrong += r.wrong || 0; } } return o; }
export async function collectClicks(page) { const all = []; for (const f of page.frames()) all.push(...(await f.evaluate(() => window.__demClicks || []).catch(() => []))); return all; }
