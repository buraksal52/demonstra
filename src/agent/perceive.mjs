// Perception methods (DOM, CDP DOMSnapshot, accessibility tree) and scoring. All boxes are CSS px in main-viewport coordinates.
import { listFrames } from './discover.mjs';

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export const iou = (a, b) => { const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h); const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1); return i / (a.w * a.h + b.w * b.h - i + 1e-9); };
export function lev(a, b) { const m = a.length, n = b.length; if (!m) return n; if (!n) return m; let p = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[n]; }

// ---- in-page DOM perception (runs in every frame) ----
const PERCEIVE = (opts) => {
  const SEMANTIC = 'button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=textbox]';
  const vw = innerWidth, vh = innerHeight, items = [];
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return null; for (let e = el; e && e.nodeType === 1; e = e.parentElement || (e.getRootNode() && e.getRootNode().host)) { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return null; } if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) return null; return r; };
  const ctypeOf = (el) => { const t = el.tagName.toLowerCase(), role = el.getAttribute('role'), ty = (el.getAttribute('type') || '').toLowerCase();
    if (t === 'a' || role === 'link') return 'link'; if (t === 'select' || t === 'textarea' || role === 'textbox' || role === 'combobox') return 'field';
    if (t === 'input') return ['checkbox', 'radio'].includes(ty) ? 'checkbox' : ['button', 'submit', 'reset', 'image'].includes(ty) ? 'button' : 'field';
    if (['checkbox', 'radio', 'switch'].includes(role)) return 'checkbox'; return 'button'; };
  const nameOf = (el) => (el.tagName === 'SELECT' ? (el.selectedOptions[0] ? el.selectedOptions[0].text : '') : el.getAttribute('placeholder') || (el.tagName === 'INPUT' && ['button', 'submit'].includes(el.type) ? el.value : '') || el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || '').trim().replace(/\s+/g, ' ');
  const seen = new Set();
  const walk = (root) => {
    const sel = opts.semanticOnly ? SEMANTIC : SEMANTIC + ',[onclick]';
    for (const el of root.querySelectorAll(sel)) { const r = visible(el); if (!r) continue; seen.add(el); items.push({ kind: 'control', ctype: ctypeOf(el), text: nameOf(el), aria: el.getAttribute('aria-label') || '', tag: el.tagName.toLowerCase(), rect: { x: r.x, y: r.y, w: r.width, h: r.height }, how: el.matches(SEMANTIC) ? 'semantic' : 'onclick' }); }
    if (!opts.semanticOnly) for (const el of root.querySelectorAll('*')) { if (seen.has(el)) continue; const s = getComputedStyle(el); if (s.cursor === 'pointer' && !(el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer') && !el.closest(SEMANTIC)) { const r = visible(el); if (r && (el.innerText || '').trim()) { seen.add(el); items.push({ kind: 'control', ctype: s.textDecorationLine.includes('underline') ? 'link' : 'button', text: (el.innerText || '').trim(), tag: el.tagName.toLowerCase(), rect: { x: r.x, y: r.y, w: r.width, h: r.height }, how: 'cursor' }); } } }
    // text: elements that own a non-empty direct text node
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let nd;
    while ((nd = tw.nextNode())) { const t = nd.nodeValue.trim(); if (!t) continue; const p = nd.parentElement; if (!p || ['SCRIPT', 'STYLE', 'OPTION', 'NOSCRIPT'].includes(p.tagName)) continue; const rg = document.createRange(); rg.selectNodeContents(nd); const rs = rg.getClientRects(); if (!rs.length) continue; const r0 = visible(p); if (!r0) continue; let x1 = 1e9, y1 = 1e9, x2 = -1, y2 = -1; for (const q of rs) { x1 = Math.min(x1, q.left); y1 = Math.min(y1, q.top); x2 = Math.max(x2, q.right); y2 = Math.max(y2, q.bottom); } items.push({ kind: 'text', text: t.replace(/\s+/g, ' '), rect: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } }); }
    if (!opts.semanticOnly) for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  return items;
};
export async function perceiveDOM(page, { semanticOnly = false, allFrames = true } = {}) {
  const out = [], frames = allFrames ? await listFrames(page) : (await listFrames(page)).slice(0, 1);
  for (const { i, frame, off } of frames) { let list; try { list = await frame.evaluate(PERCEIVE, { semanticOnly }); } catch { continue; } for (const c of list) out.push({ ...c, frame: i, rect: { x: c.rect.x + off.x, y: c.rect.y + off.y, w: c.rect.w, h: c.rect.h } }); }
  return out;
}

// ---- CDP DOMSnapshot: pierces shadow roots at the protocol level; boxes from layout ----
export async function perceiveCDPSnapshot(page, ctx) {
  const out = [], sessions = [];
  const targets = [{ session: await ctx.newCDPSession(page), off: { x: 0, y: 0 }, label: 'main' }];
  const notes = [];
  for (const { frame, off, i } of await listFrames(page)) { if (i === 0) continue; try { const s = await ctx.newCDPSession(frame); targets.push({ session: s, off, label: `frame${i}` }); } catch (e) { notes.push(`frame${i}: no CDP session (${String(e.message).slice(0, 60)})`); } }
  for (const t of targets) {
    let snap; try { snap = await t.session.send('DOMSnapshot.captureSnapshot', { computedStyles: ['cursor', 'display', 'visibility', 'opacity'], includeDOMRects: false }); } catch (e) { notes.push(`${t.label}: snapshot failed`); continue; }
    const S = snap.strings, vp = page.viewportSize();
    const own = new Set(); // keep only the document that belongs to this target (frame sessions also describe parents)
    for (const doc of snap.documents) {
      const nodes = doc.nodes, layout = doc.layout, idx = new Map(); layout.nodeIndex.forEach((ni, li) => idx.set(ni, li));
      const click = new Set((nodes.isClickable && nodes.isClickable.index) || []);
      for (let ni = 0; ni < nodes.nodeName.length; ni++) {
        if (nodes.nodeType[ni] !== 1) continue; const tag = S[nodes.nodeName[ni]].toLowerCase(); const li = idx.get(ni); if (li === undefined) continue;
        const b = layout.bounds[li]; if (!b || b[2] <= 0 || b[3] <= 0) continue;
        const st = layout.styles[li].map((si) => (si >= 0 ? S[si] : '')), [cursor, display, visibility, opacity] = st; if (display === 'none' || visibility === 'hidden' || Number(opacity) === 0) continue;
        const attrs = {}; const a = nodes.attributes[ni] || []; for (let k = 0; k < a.length; k += 2) attrs[S[a[k]]] = S[a[k + 1]];
        const semantic = ['button', 'select', 'textarea', 'summary'].includes(tag) || (tag === 'a' && 'href' in attrs) || (tag === 'input' && attrs.type !== 'hidden') || ['button', 'link', 'checkbox', 'radio', 'textbox', 'combobox', 'menuitem', 'tab', 'switch'].includes(attrs.role);
        if (!semantic && !click.has(ni) && cursor !== 'pointer') continue;
        if (!semantic && cursor === 'pointer' && !click.has(ni)) continue; // inherited pointer on children: skip
        const rect = { x: b[0] + t.off.x - (doc.scrollOffsetX || 0), y: b[1] + t.off.y - (doc.scrollOffsetY || 0), w: b[2], h: b[3] };
        if (rect.x + rect.w <= 0 || rect.y + rect.h <= 0 || rect.x >= vp.width || rect.y >= vp.height) continue;
        const ty = (attrs.type || '').toLowerCase(), role = attrs.role;
        const ctype = tag === 'a' || role === 'link' ? 'link' : tag === 'select' || tag === 'textarea' || role === 'textbox' || role === 'combobox' ? 'field' : tag === 'input' ? (['checkbox', 'radio'].includes(ty) ? 'checkbox' : ['button', 'submit'].includes(ty) ? 'button' : 'field') : ['checkbox', 'radio', 'switch'].includes(role) ? 'checkbox' : 'button';
        out.push({ kind: 'control', ctype, text: attrs.placeholder || attrs['aria-label'] || '', tag, rect, how: semantic ? 'semantic' : 'clickable', target: t.label });
      }
    }
    await t.session.detach().catch(() => {});
  }
  return { items: out, notes };
}

// ---- accessibility tree via CDP ----
const AX_CONTROL = { button: 'button', link: 'link', textbox: 'field', searchbox: 'field', combobox: 'field', listbox: 'field', checkbox: 'checkbox', radio: 'checkbox', switch: 'checkbox', menuitem: 'button', tab: 'button', spinbutton: 'field', slider: 'field' };
export async function perceiveAX(page, ctx) {
  const out = [], notes = [];
  const targets = [{ frame: page.mainFrame(), off: { x: 0, y: 0 }, i: 0 }]; for (const f of await listFrames(page)) if (f.i !== 0) targets.push(f);
  for (const t of targets) {
    let s; try { s = t.i === 0 ? await ctx.newCDPSession(page) : await ctx.newCDPSession(t.frame); } catch (e) { notes.push(`frame${t.i}: no CDP session`); continue; }
    try {
      await s.send('DOM.enable'); await s.send('Accessibility.enable'); await s.send('DOM.getDocument', { depth: 0 });
      const { nodes } = await s.send('Accessibility.getFullAXTree'); const vp = page.viewportSize();
      for (const n of nodes) {
        if (n.ignored || !n.backendDOMNodeId) continue; const role = n.role && n.role.value; const ctype = AX_CONTROL[role]; const isText = role === 'StaticText' || role === 'heading';
        if (!ctype && !isText) continue;
        let rect; try { const { object } = await s.send('DOM.resolveNode', { backendNodeId: n.backendDOMNodeId }); const r = await s.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function(){const e=this.nodeType===1?this:this.parentElement;if(!e)return null;const b=e.getBoundingClientRect();return [b.x,b.y,b.width,b.height];}', returnByValue: true }); if (!r.result.value) continue; const b = r.result.value; rect = { x: b[0] + t.off.x, y: b[1] + t.off.y, w: b[2], h: b[3] }; } catch { continue; }
        if (rect.w <= 0 || rect.h <= 0 || rect.x + rect.w <= 0 || rect.y + rect.h <= 0 || rect.x >= vp.width || rect.y >= vp.height) continue;
        out.push({ kind: ctype ? 'control' : 'text', ctype, text: (n.name && n.name.value) || '', role, rect, frame: t.i });
      }
    } catch (e) { notes.push(`frame${t.i}: AX failed ${String(e.message).slice(0, 80)}`); }
    await s.detach().catch(() => {});
  }
  return { items: out, notes };
}

// ---- scoring ----
export function scoreControls(gt, preds, iouMin = 0.5) {
  const G = gt.filter((g) => g.kind === 'control' && g.bbox && g.bbox.w > 0), P = preds.filter((p) => p.kind === 'control'), used = new Set(), pairs = [];
  const cand = []; G.forEach((g, gi) => P.forEach((p, pi) => { const v = iou(g.bbox, p.rect); if (v >= iouMin) cand.push([v, gi, pi]); })); cand.sort((a, b) => b[0] - a[0]);
  const gm = new Map();
  for (const [v, gi, pi] of cand) { if (gm.has(gi) || used.has(pi)) continue; gm.set(gi, pi); used.add(pi); pairs.push({ g: G[gi], p: P[pi], iou: v }); }
  const byCat = {}; for (const g of G) { const c = (byCat[g.cat] ??= { n: 0, tp: 0, type_ok: 0 }); c.n++; }
  for (const { g, p } of pairs) { byCat[g.cat].tp++; if (p.ctype === g.ctype) byCat[g.cat].type_ok++; }
  const tp = pairs.length, typeOk = pairs.filter((x) => x.p.ctype === x.g.ctype).length;
  return { gt: G.length, pred: P.length, tp, fp: P.length - tp, fn: G.length - tp, recall: G.length ? tp / G.length : null, precision: P.length ? tp / P.length : null, type_accuracy: tp ? typeOk / tp : null, by_cat: byCat };
}
export function scoreReading(gt, preds) {
  // text sources: text items, plus control text only where no text item already sits inside that control (placeholder, select value, image-button alt)
  const texts = preds.filter((p) => p.kind === 'text' && p.text), inRect = (t, r) => { const cx = t.rect.x + t.rect.w / 2, cy = t.rect.y + t.rect.h / 2; return cx >= r.x - 2 && cx <= r.x + r.w + 2 && cy >= r.y - 2 && cy <= r.y + r.h + 2; };
  const extra = preds.filter((p) => p.kind === 'control' && p.text && !texts.some((t) => inRect(t, p.rect)));
  preds = [...texts, ...extra];
  const G = gt.filter((g) => g.text && g.bbox && g.bbox.w > 0), byCat = {}; let covered = 0, ok = 0, cerSum = 0;
  for (const g of G) {
    const c = (byCat[g.cat] ??= { n: 0, covered: 0, ok: 0 }); c.n++;
    const cx = (p) => p.rect.x + p.rect.w / 2, cy = (p) => p.rect.y + p.rect.h / 2, b = g.bbox, pad = 4;
    const inside = preds.filter((p) => p.text && cx(p) >= b.x - pad && cx(p) <= b.x + b.w + pad && cy(p) >= b.y - pad && cy(p) <= b.y + b.h + pad).sort((p, q) => p.rect.x - q.rect.x);
    if (!inside.length) continue; covered++; c.covered++;
    const got = norm(inside.map((p) => p.text).join(' ')), want = norm(g.text), cer = lev(got, want) / Math.max(want.length, 1); cerSum += Math.min(cer, 1);
    if (cer <= 0.15) { ok++; c.ok++; }
  }
  return { gt: G.length, coverage: G.length ? covered / G.length : null, accuracy: G.length ? ok / G.length : null, mean_cer_covered: covered ? cerSum / covered : null, by_cat: byCat };
}
