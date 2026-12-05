// Integrated agent: scroll + hybrid perception + hit-tested click and verification + dynamic discovery.
// Browser discovery and perception helpers live beside the product agent.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { discover, scrollDiscover, settle, ctrlKey, trackNetwork } from './discover.mjs';
import { perceiveDOM, iou } from './perceive.mjs';
import { SENSOR_INIT, METHODS, resolveDOM, settleAfter, totalMut, collectClicks } from './actuate.mjs';

export const SCROLL_ENGINE = { maxStepsPerScroller: 40, maxControls: 400, budgetMs: 20000, stallK: 3, stepFrac: 0.8, quietMs: 200, netAware: true, probe: true, endWaitMs: 1500 };
export const CLICK_P = { actionTimeoutMs: 1500, stablePollMs: 80, postClickQuietMs: 1000, postClickMaxMs: 2500, visualFrac: 0.0005 };
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pctl = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };

export function startWorker(python, script) {
  const p = spawn(python, ['-I', script], { stdio: ['pipe', 'pipe', 'inherit'] }); const rl = createInterface({ input: p.stdout }); const q = []; let ready; const rp = new Promise((r) => (ready = r));
  rl.on('line', (l) => { const j = JSON.parse(l); if (j.ready) return ready(j); q.shift()(j); });
  return { ready: rp, pid: p.pid, call: (req) => new Promise((res) => { q.push(res); p.stdin.write(JSON.stringify(req) + '\n'); }), kill: () => p.kill() };
}

export class Agent {
  constructor({ page, context, policy, worker, shotDir, emit, params = {} }) {
    this.page = page; this.context = context; this.policy = policy; this.worker = worker; this.shotDir = shotDir; this.emit = emit || (() => {});
    this.P = { dpr: 2, maxInteractions: 14, sessionBudgetMs: 240000, ocrMode: 'always', stepPauseMs: 0, ...params }; this.ocrRuns = 0; this.domOnlyReads = 0; this.st = trackNetwork(page); this.requests = []; this.dialogs = 0; this.popups = 0; this.n = 0;
    page.on('request', (r) => this.requests.push(r.url())); page.on('dialog', (d) => { this.dialogs++; d.dismiss().catch(() => {}); }); context.on('page', (p) => { if (p !== page) this.popups++; });
    this.log = []; this.timings = { dom: [], hybrid: [], scroll: [], click: [] }; this.visited = new Map();
  }
  shot(name) { return `${this.shotDir}/${String(++this.n).padStart(3, '0')}-${name}.png`; }
  async stateKey() { const list = (await discover(this.page)).filter((c) => c.visible && !c.disabled); const keys = [...new Set(list.map(ctrlKey))].sort(); return { url: this.page.url(), path: new URL(this.page.url()).pathname, keys, hash: createHash('sha1').update(new URL(this.page.url()).pathname + keys.join('\n')).digest('hex').slice(0, 10) }; }

  // hybrid perception: DOM over all frames + OCR/CV visual layer for what DOM cannot see
  async perceive({ visual = true, label = 'perceive' } = {}) {
    const t0 = performance.now(), dom = await perceiveDOM(this.page, {}), tDom = performance.now() - t0; this.timings.dom.push(tDom); if (!visual) return { items: dom.map((d) => ({ ...d, src: 'dom' })), ms: { dom: tDom }, ocr_dom_word_agreement: null, counts: { dom_controls: dom.filter((d) => d.kind === 'control').length, dom_text: dom.filter((d) => d.kind === 'text').length } };
    this.ocrRuns++;
    const png = this.shot(label), ts = performance.now(); await this.page.screenshot({ path: png }); const tShot = performance.now() - ts;
    const o = await this.worker.call({ cmd: 'rapid', png }), cv = await this.worker.call({ cmd: 'cv', png, dpr: this.P.dpr, ocr: (o.lines || []).map((l) => ({ text: l.text, x: l.x, y: l.y, w: l.w, h: l.h })) });
    const D = this.P.dpr, vtext = (o.lines || []).map((l) => ({ kind: 'text', text: l.text, rect: { x: l.x / D, y: l.y / D, w: l.w / D, h: l.h / D } })), vctl = (cv.controls || []).map((c) => ({ kind: 'control', ctype: c.ctype, text: c.text, rect: { x: c.x / D, y: c.y / D, w: c.w / D, h: c.h / D }, how: c.why }));
    const hy = dom.map((p) => ({ ...p, src: 'dom' }));
    for (const v of vctl) if (!dom.some((d) => d.kind === 'control' && iou(d.rect, v.rect) >= 0.3)) hy.push({ ...v, src: 'visual' });
    for (const v of vtext) { const cx = v.rect.x + v.rect.w / 2, cy = v.rect.y + v.rect.h / 2; if (!dom.some((d) => d.text && cx >= d.rect.x - 3 && cx <= d.rect.x + d.rect.w + 3 && cy >= d.rect.y - 3 && cy <= d.rect.y + d.rect.h + 3)) hy.push({ ...v, src: 'visual' }); }
    const total = performance.now() - t0; this.timings.hybrid.push(total);
    const dw = new Set(dom.filter((d) => d.kind === 'text').flatMap((d) => norm(d.text).split(' ').filter((w) => w.length > 3))), ow = new Set(vtext.flatMap((d) => norm(d.text).split(' ')));
    const agree = dw.size ? [...dw].filter((w) => ow.has(w)).length / dw.size : null;
    return { items: hy, ms: { dom: tDom, screenshot: tShot, ocr: o.ms, cv: cv.ms, total }, counts: { dom_controls: dom.filter((d) => d.kind === 'control').length, dom_text: dom.filter((d) => d.kind === 'text').length, visual_added_controls: hy.filter((h) => h.src === 'visual' && h.kind === 'control').length, ocr_lines: vtext.length }, ocr_dom_word_agreement: agree, png };
  }

  async scrollAll() { const t = performance.now(); const r = await scrollDiscover(this.page, { ...SCROLL_ENGINE, mode: 'wheel' }); const ms = performance.now() - t; this.timings.scroll.push(ms); await this.page.evaluate(() => window.scrollTo(0, 0)).catch(() => {}); await settle(this.page, 300, 1500, true); return { ms, stop: r.stop, scroll_actions: r.scroll_actions, controls: r.controls.length, reached: r.controls.filter((c) => c.everInViewport).length, scrollers: r.scrollers_found, scroller_stops: r.scroller_stops }; }

  // idle noise: how much a live dApp changes by itself (tickers, animations)
  async idleNoise() { const a = this.shot('noiseA'), b = this.shot('noiseB'), m0 = await totalMut(this.page); await this.page.screenshot({ path: a }); await sleep(1000); await this.page.screenshot({ path: b }); const m1 = await totalMut(this.page); const d = await this.worker.call({ cmd: 'diff', a, b }); return { mutations_per_s: m1 - m0, visual_fraction: d.changed_fraction }; }

  async click(control, noise) {
    const P = CLICK_P, label = control.text, t0 = performance.now(); const rec = { label, tag: control.tag, ctype: control.ctype };
    if (this.policy.denyClick(label, control.href)) return { ...rec, outcome: 'denied' };
    const h = await resolveDOM(this.page, label); if (!h) return { ...rec, outcome: 'unresolved' };
    const before = this.shot('before'), after = before.replace('before', 'after'); await this.page.screenshot({ path: before });
    const url0 = this.page.url(), mut0 = await totalMut(this.page), req0 = this.requests.length, pop0 = this.popups, dlg0 = this.dialogs, k0 = await this.stateKey();
    this.emit('action_selected', { name: label, tag: control.tag, rect: control.rect, step: this.n });
    const r = await METHODS['coord-hit-tested'](this.page, h, P); if (r.refused) { this.emit('action_finished', { name: label, outcome: 'refused:' + r.reason }); return { ...rec, outcome: 'refused', reason: r.reason }; }
    const quiet = await settleAfter(this.page, this.st, P); await this.page.screenshot({ path: after }).catch(() => {});
    const tb = h.page, mk = 8, D = this.P.dpr, mask = [[(tb.x - mk) * D, (tb.y - mk) * D, (tb.w + 2 * mk) * D, (tb.h + 2 * mk) * D]];
    const d = await this.worker.call({ cmd: 'diff', a: before, b: after, mask }); const k1 = await this.stateKey(); const clicks = await collectClicks(this.page).catch(() => []);
    const kb = new Set(k0.keys), ka = new Set(k1.keys), added = k1.keys.filter((k) => !kb.has(k)), removed = k0.keys.filter((k) => !ka.has(k));
    const mutDelta = (await totalMut(this.page).catch(() => 0)) - mut0, urlChanged = this.page.url() !== url0, requests = this.requests.length - req0;
    const noiseMut = noise ? noise.mutations_per_s * (quiet / 1000) : 0, noiseVis = noise ? noise.visual_fraction : 0;
    const sig = { url_changed: urlChanged, popup: this.popups > pop0, dialog: this.dialogs > dlg0, controls_added: added.length, controls_removed: removed.length, mutations: mutDelta, mutations_noise_expected: Math.round(noiseMut), requests, visual_outside: d.changed_fraction, visual_noise: noiseVis };
    const effect = urlChanged || sig.popup || sig.dialog || added.length + removed.length >= 2 || d.changed_fraction > Math.max(CLICK_P.visualFrac, 3 * noiseVis) + 0.002;
    const landedOk = clicks.length ? clicks.some((c) => c.hitTarget || norm(c.text).includes(norm(label))) : null; const ms = performance.now() - t0; this.timings.click.push(ms);
    const out = { ...rec, outcome: landedOk === false ? 'wrong-target' : effect ? 'effect' : 'no-effect', signals: sig, new_controls: added.slice(0, 12).map((k) => k.split('|')[1]), removed_n: removed.length, state_before: k0.hash, state_after: k1.hash, ms: Math.round(ms), quiet_ms: quiet, before, after };
    this.emit('action_finished', { name: label, outcome: out.outcome, new_controls: added.length }); this.log.push(out); return out;
  }

  // restore the state before a trigger: Escape -> close-like control -> history back -> reload
  async restore(baseKey, openedNew) {
    const same = async () => (await this.stateKey()).hash === baseKey.hash; const tried = [];
    if (await same()) return { how: 'none-needed', ok: true };
    if (this.page.url() !== baseKey.url) { tried.push('back'); await this.page.goBack({ timeout: 8000 }).catch(() => {}); await settle(this.page, 400, 3000, true); if (await same()) return { how: 'back', ok: true }; }
    tried.push('escape'); await this.page.keyboard.press('Escape'); await settle(this.page, 300, 1500, true); if (await same()) return { how: 'escape', ok: true };
    const items = await perceiveDOM(this.page, {}); const closer = items.find((i) => i.kind === 'control' && /^(close|dismiss|cancel|back|done|×|x|✕)$/i.test((i.text || '').trim()) || /close|dismiss/i.test(i.aria || ''));
    if (closer && !this.policy.denyClick(closer.text, closer.href)) { tried.push('close-control'); await this.click(closer, null); if (await same()) return { how: 'close-control', ok: true }; }
    if (openedNew && openedNew.text && !this.policy.denyClick(openedNew.text, openedNew.href)) { tried.push('retrigger'); await this.click(openedNew, null); await settle(this.page, 300, 1500, true); if (await same()) return { how: 'retrigger', ok: true }; }
    tried.push('reload'); await this.page.goto(baseKey.url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}); await settle(this.page, 500, 4000, true); return { how: 'reload', ok: await same(), tried };
  }

  // dynamic discovery: click candidate triggers, classify the change, read what opened, restore, never loop
  async explore({ priority = /(menu|more|setting|select|filter|explore|pool|portfolio|trade|language|currency|search|sort|tab|details|show|learn|info|help|notif)/i } = {}) {
    const results = [], t0 = performance.now(); const base = await this.stateKey(); this.visited.set(base.hash, 1); const noise = await this.idleNoise();
    const items = (await perceiveDOM(this.page, {})).filter((i) => i.kind === 'control' && i.text && i.text.length <= 40 && i.rect.w > 8 && i.rect.h > 8);
    const counts = new Map(); for (const i of items) counts.set(norm(i.text), (counts.get(norm(i.text)) || 0) + 1);
    let cands = items.filter((i) => counts.get(norm(i.text)) === 1); // unique labels only: resolution by text must be unambiguous
    cands.sort((a, b) => Number(priority.test(b.text)) - Number(priority.test(a.text)) || a.rect.y - b.rect.y);
    for (const c of cands) {
      if (results.length >= this.P.maxInteractions || performance.now() - t0 > this.P.sessionBudgetMs) break;
      if (this.policy.denyClick(c.text, c.href)) { results.push({ label: c.text, outcome: 'denied' }); continue; }
      const r = await this.click(c, noise);
      if (r.state_after) { const v = (this.visited.get(r.state_after) || 0) + 1; this.visited.set(r.state_after, v); if (v > 3 && r.state_after !== base.hash) { r.loop = true; results.push(r); results.push({ label: c.text, outcome: 'loop-stop', state: r.state_after }); break; } }
      if (r.outcome === 'effect' || r.outcome === 'wrong-target') {
        // 'on-demand' reads the DOM first and runs OCR only when the DOM cannot explain the screen (few text items, or a visible change with no DOM change).
        const sig = r.signals || {}; let read, ocrRan = true;
        if (this.P.ocrMode === 'always') read = await this.perceive({ visual: true, label: 'read' });
        else { read = await this.perceive({ visual: false, label: 'read' }); ocrRan = read.items.filter((i) => i.kind === 'text').length < 5 || (sig.visual_outside > 0.02 && (sig.controls_added + sig.controls_removed) < 2 && !sig.url_changed); if (ocrRan) read = await this.perceive({ visual: true, label: 'read' }); else this.domOnlyReads++; }
        r.read = { ocr_ran: ocrRan, ocr_text: read.items.filter((i) => i.kind === 'text' && i.src === 'visual').slice(0, 10).map((i) => i.text.slice(0, 60)), dom_text: read.items.filter((i) => i.kind === 'text' && i.src === 'dom').slice(0, 12).map((i) => i.text.slice(0, 50)), ocr_dom_word_agreement: read.ocr_dom_word_agreement, counts: read.counts };
        r.title = await this.page.title().catch(() => ''); r.url_after = this.page.url(); r.restore = await this.restore(base, c); } 
      results.push(r); if (r.restore && !r.restore.ok) break;
      if (this.P.stepPauseMs) await sleep(this.P.stepPauseMs);
    }
    return { results, base, noise, ms: performance.now() - t0 };
  }
  summary() { return { ocr_runs: this.ocrRuns, dom_only_reads: this.domOnlyReads, dom_ms_p50: pctl(this.timings.dom, 0.5), dom_ms_p95: pctl(this.timings.dom, 0.95), hybrid_ms_p50: pctl(this.timings.hybrid, 0.5), hybrid_ms_p95: pctl(this.timings.hybrid, 0.95), hybrid_n: this.timings.hybrid.length, click_ms_p50: pctl(this.timings.click, 0.5), click_ms_p95: pctl(this.timings.click, 0.95), click_n: this.timings.click.length, scroll_ms: this.timings.scroll }; }
}
export { SENSOR_INIT, sleep };
