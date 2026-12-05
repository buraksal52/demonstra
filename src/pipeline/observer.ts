// Product observer: it watches the same page the agent drives.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { Page, Request, Response } from 'playwright';
import type { Modules } from '../modules.ts';
import type { JobRequest, RpcEndpointSummary } from '../contract.ts';

const RPC_METHOD = /^(eth|net|web3|wallet|debug)_[A-Za-z0-9_]+$/;
const SAFE_ACTION = /^(connect( wallet)?|switch( network)?|select network|choose network|network)$/i;
const UNSAFE_ACTION = /(sign|approve|confirm|swap|send|buy|sell|deposit|withdraw|transfer|permit|mint|claim|stake|bridge|add liquidity|remove liquidity)/i;
const WRITE_METHODS = new Set(['eth_sendTransaction', 'eth_sendRawTransaction', 'personal_sign', 'eth_sign', 'eth_signTypedData_v4']);
const MAX_ROWS = 1500;

export interface WalletRequest { method: string; params: unknown; outcome: string; error_code: unknown; source: string; request_id: string }
export interface TimedWalletRequest extends WalletRequest { at_ms: number | null; clicks_before: number | null; ms_since_click: number | null }

/** Runs in the page after the synthetic wallet: stamps each wallet request with its relation to user clicks. */
export const WALLET_TIMELINE_SCRIPT = `(() => {
  const wallet = window.__fakeWallet; if (!wallet || window.__dsTimeline) return; window.__dsTimeline = true;
  let clicks = 0, last = null;
  addEventListener('click', (e) => { if (e.isTrusted) { clicks += 1; last = performance.now(); } }, true);
  const push = wallet.events.push.bind(wallet.events);
  wallet.events.push = (...items) => { const now = performance.now(); for (const item of items) {
    item.at_ms = now; item.clicks_before = clicks; item.ms_since_click = last === null ? null : now - last;
    if (item.type === 'wallet_request' && ['personal_sign','eth_sign','eth_signTypedData_v4','eth_sendTransaction','eth_sendRawTransaction'].includes(item.method)) {
      const visible = (el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
      const name = (el) => String(el.getAttribute('aria-label') || el.innerText || el.textContent || '').replace(/\\s+/g, ' ').replace(/0x[0-9a-f]{40}/ig, '[address]').replace(/\\b[0-9][0-9,.]*/g, '[number]').trim().slice(0, 100);
      const labels = [...document.querySelectorAll('button,[role="button"],[role="status"],[role="alert"],[aria-live]')].filter(visible).map(name).filter(Boolean).slice(0, 20);
      item.request_context = { captured: true, at_ms: now, clicks_before: clicks, visible_labels: labels };
    }
  } return push(...items); };
})();`;
interface RpcRow {
  endpoint: string; request_path: string; method: string; params: unknown; request_id: unknown; fingerprint: string;
  batch: boolean; batch_size: number; trace_request_id: string; started_ms: number; duration_ms: number | null; http_status: number | null; failure_text: string | null; blocked_by_harness: boolean; error_code: number | null; error_message: string | null; result_kind: 'result' | 'error' | 'failed' | 'unknown' | null; phase: 'initial' | 'idle' | 'harness' | 'exploration'; harness_only?: boolean; request: Request;
}

export function createObserver(page: Page, mods: Modules, options: { shotDir?: string } = {}) {
  const rows: RpcRow[] = [];
  const chains = new Set<number>();
  const endpointChains = new Map<string, Set<number>>(); // per URL, so a call can be attributed to the chain it was sent to
  const wallet = new Map<string, WalletRequest>();
  const browser = { console: 0, console_errors: 0, failed_requests: 0, navigations: [] as string[] };
  let phase: RpcRow['phase'] = 'initial';
  const initialStartedMs = performance.now();
  let initialWindowMs: number | null = null;
  let idleStartedMs: number | null = null;
  let idleWindowMs = 0;
  let walletChooser: { attempted: boolean; complete: boolean; options: string[]; text?: string; has_credential_input?: boolean } = { attempted: false, complete: false, options: [] };
  let requests = 0;
  const pending = new Set<Promise<unknown>>();

  page.on('request', (request) => {
    requests += 1;
    if (request.method() !== 'POST' || rows.length >= MAX_ROWS) return;
    let body: any; try { body = JSON.parse(request.postData() ?? 'null'); } catch { return; }
    const calls = Array.isArray(body) ? body : [body];
    if (!calls.length || !calls.every((c) => c && typeof c.method === 'string' && RPC_METHOD.test(c.method))) return;
    const url = new URL(request.url());
    const traceRequestId = `http:${rows.length + 1}`;
    for (const call of calls.slice(0, 50)) {
      const params = call.params ?? [];
      rows.push({ endpoint: url.origin, request_path: url.pathname, method: call.method, params, request_id: call.id ?? null, trace_request_id: traceRequestId,
        fingerprint: `${call.method}:${createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 16)}`,
        batch: Array.isArray(body), batch_size: calls.length, started_ms: performance.now(), duration_ms: null, http_status: null, result_kind: null, failure_text: null, blocked_by_harness: false, error_code: null, error_message: null, phase, ...(phase === 'harness' ? { harness_only: true } : {}), request });
    }
  });
  const onResponse = async (response: Response) => {
    const matched = rows.filter((row) => row.request === response.request());
    if (!matched.length) return;
    const finished = performance.now();
    for (const row of matched) { row.duration_ms = Math.max(0, Math.round(finished - row.started_ms)); row.http_status = response.status(); row.result_kind = 'unknown'; }
    if (Number(response.headers()['content-length'] ?? 0) > 2 * 1024 * 1024) return;
    let body: unknown; try { body = await response.json(); } catch { return; }
    for (const row of matched) {
      const payload = mods.matchRpcPayload(body, row.request_id);
      if (!payload) continue;
      row.result_kind = payload.error ? 'error' : payload.result !== undefined ? 'result' : 'unknown';
      if (payload.error) { row.error_code = Number.isInteger(payload.error.code) ? payload.error.code : null; row.error_message = String(payload.error.message ?? '').slice(0, 80); }
      if (row.method !== 'eth_chainId' || row.result_kind !== 'result' || response.status() >= 400) continue;
      const value = Number.parseInt(payload.result, 16);
      if (!Number.isSafeInteger(value)) continue;
      if (row.phase === 'harness') continue;
      chains.add(value); // only unforced page requests prove a chain
      const url = `${row.endpoint}${row.request_path}`;
      endpointChains.set(url, (endpointChains.get(url) ?? new Set<number>()).add(value));
    }
  };
  page.on('response', (response) => { const task = onResponse(response); pending.add(task); void task.finally(() => pending.delete(task)); });
  page.on('requestfailed', (request) => {
    browser.failed_requests += 1;
    const reason = request.failure()?.errorText ?? '';
    // The read-only policy aborts with "blockedbyclient": such failures are ours, not the application's.
    for (const row of rows) if (row.request === request) { row.result_kind = 'failed'; row.failure_text = reason.slice(0, 60); row.blocked_by_harness = /BLOCKED_BY_CLIENT|TUNNEL_CONNECTION_FAILED/.test(reason); }
  });
  page.on('console', (message) => { browser.console += 1; if (message.type() === 'error') browser.console_errors += 1; });
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame() && browser.navigations.length < 50) browser.navigations.push(frame.url()); });

  /** Is this element the one a click would reach (looking through open shadow roots)? */
  const onTop = (element: Element) => {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    let top = document.elementFromPoint(x, y);
    while (top?.shadowRoot) { const inner = top.shadowRoot.elementFromPoint(x, y); if (!inner || inner === top) break; top = inner; }
    return Boolean(top) && (element === top || element.contains(top!));
  };

  /** Picks our own synthetic wallet from a chooser. Only its exact name, only if it appeared after the click. */
  async function selectSyntheticWallet(shownBefore: number): Promise<boolean> {
    const name: string | null = await page.evaluate(() => (window as any).__fakeWallet?.info?.name ?? null).catch(() => null);
    if (!name) return false;
    const entries = page.getByText(name, { exact: true });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const count = await entries.count().catch(() => 0);
      for (let i = 0; count > shownBefore && i < count; i += 1) {
        if (!(await entries.nth(i).evaluate(onTop).catch(() => false))) continue;
        if (!(await entries.nth(i).click({ timeout: 2000 }).then(() => true, () => false))) continue;
        await page.waitForTimeout(2500);
        return true;
      }
      await page.waitForTimeout(250);
    }
    return false;
  }

  async function collectWallet() {
    const events: WalletRequest[] = await page.evaluate(() => ((window as any).__fakeWallet?.events ?? [])
      .filter((e: any) => e.type === 'wallet_request').slice(0, 200)
      .map((e: any) => ({ method: e.method, params: e.params, outcome: e.outcome, error_code: e.error_code, source: e.source, request_id: e.request_id, request_context: e.request_context ?? null }))).catch(() => []);
    for (const event of events) {
      const sensitive = ['personal_sign', 'eth_sign', 'eth_signTypedData_v4', 'eth_sendTransaction', 'eth_sendRawTransaction'].includes(event.method);
      if (sensitive) {
        const params = event.params;
        const payloadHash = createHash('sha256').update(JSON.stringify(params ?? null)).digest('hex');
        const transaction = event.method === 'eth_sendTransaction' && Array.isArray(params) ? params.find((item: any) => item && typeof item === 'object') : null;
        const transactionTarget = typeof transaction?.to === 'string' && /^0x[0-9a-f]{40}$/i.test(transaction.to) ? transaction.to.toLowerCase() : null;
        const transactionData = typeof transaction?.data === 'string' ? transaction.data : typeof transaction?.input === 'string' ? transaction.input : null;
        let typedData: any = event.method === 'eth_signTypedData_v4' && Array.isArray(params) ? params[1] : null;
        if (typeof typedData === 'string') { try { typedData = JSON.parse(typedData); } catch { typedData = null; } }
        const types = typedData?.types && typeof typedData.types === 'object' ? typedData.types : {};
        const permit = Object.keys(types).find((name) => /permit/i.test(name)) || (/permit/i.test(String(typedData?.primaryType || '')) ? typedData.primaryType : null);
        const safe = { ...event, params: undefined, payload_hash: payloadHash, transaction_target: transactionTarget, transaction_selector: typeof transactionData === 'string' && /^0x[0-9a-f]{8}/i.test(transactionData) ? transactionData.slice(0, 10).toLowerCase() : null,
          typed_data: typedData && typeof typedData === 'object' ? { primary_type: typeof typedData.primaryType === 'string' ? typedData.primaryType.slice(0, 80) : null, type_names: Object.keys(types).sort().slice(0, 30), message_fields: typedData.message && typeof typedData.message === 'object' ? Object.keys(typedData.message).sort().slice(0, 30) : [], domain_chain_id: Number.isSafeInteger(typedData.domain?.chainId) ? typedData.domain.chainId : null, verifying_contract: /^0x[0-9a-f]{40}$/i.test(typedData.domain?.verifyingContract || '') ? typedData.domain.verifyingContract.toLowerCase() : null, permit_type: permit ? String(permit).slice(0, 80) : null } : null };
        wallet.set(JSON.stringify(safe), safe as any);
      } else wallet.set(JSON.stringify(event), event);
    }
  }

  async function captureWalletChooser() {
    const result = await page.evaluate(() => {
      const visible = (el: any) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
      const surfaces = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog,[role="menu"]')].filter(visible);
      // The outermost matching surface holds the footer, where help links usually are.
      const matching = surfaces.filter((el: any) => /wallet|connect|email|passkey|sign in|log in/i.test(String(el.innerText || '')));
      const surface: any = matching.find((el) => !matching.some((other) => other !== el && other.contains(el)));
      if (!surface) return { attempted: false, complete: false, options: [] as string[] };
      const options = [...surface.querySelectorAll('button,a[href],[role="button"],[role="option"]')].filter(visible)
        .map((el: any) => String(el.getAttribute('aria-label') || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120)).filter(Boolean);
      // Frames and shadow roots cannot be read from here; such a chooser is not fully read.
      const unreadable = Boolean(surface.querySelector('iframe')) || [...surface.querySelectorAll('*')].some((el: any) => el.shadowRoot);
      const credential = [...surface.querySelectorAll('input[type="email"],input[type="tel"],input[autocomplete="email"],input[placeholder*="mail" i]')].some(visible);
      return { attempted: true, complete: !unreadable, options: [...new Set(options)].sort().slice(0, 60), text: String(surface.innerText || '').slice(0, 3000), has_credential_input: credential };
    }).catch(() => ({ attempted: true, complete: false, options: [] as string[] }));
    if (result.attempted || walletChooser.attempted) walletChooser = result.attempted ? result : { ...walletChooser, complete: false };
    if (result.attempted && options.shotDir) await page.screenshot({ path: join(options.shotDir, 'chooser.png') }).catch(() => {});
  }

  /** Wallet requests of the current document, with their relation to clicks. Read before the page is reloaded. */
  async function walletTimeline(): Promise<TimedWalletRequest[]> {
    return page.evaluate(() => ((window as any).__fakeWallet?.events ?? []).filter((e: any) => e.type === 'wallet_request').slice(0, 200)
      .map((e: any) => ({ method: e.method, params: e.params, outcome: e.outcome, error_code: e.error_code, source: e.source, request_id: e.request_id, at_ms: e.at_ms ?? null, clicks_before: e.clicks_before ?? null, ms_since_click: e.ms_since_click ?? null, request_context: e.request_context ?? null }))).catch(() => []);
  }

  return {
    walletTimeline,
    collectWallet,
    setPhase(next: RpcRow['phase']) {
      if (phase === 'initial' && next !== 'initial') initialWindowMs = Math.max(0, performance.now() - initialStartedMs);
      if (phase === 'idle' && next !== 'idle' && idleStartedMs !== null) idleWindowMs = Math.max(0, performance.now() - idleStartedMs);
      phase = next;
      if (next === 'idle') idleStartedMs = performance.now();
    },

    /** Clicks only exact connect / network labels and our own wallet entry; it holds no key and rejects every signing method. */
    async walletProbe(): Promise<string[]> {
      const buttons = page.locator('button,[role="button"]');
      const labels: { index: number; label: string }[] = await buttons.evaluateAll((nodes) => nodes.map((node: any, index) => {
        const style = getComputedStyle(node), box = node.getBoundingClientRect();
        const usable = style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0 && !node.disabled && node.getAttribute('aria-disabled') !== 'true';
        return { index, label: usable ? String(node.getAttribute('aria-label') || node.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80) : '' };
      })).catch(() => []);
      const clicked: string[] = [];
      for (const item of labels.filter((l) => SAFE_ACTION.test(l.label) && !UNSAFE_ACTION.test(l.label)).slice(0, 3)) {
        const name: string | null = await page.evaluate(() => (window as any).__fakeWallet?.info?.name ?? null).catch(() => null);
        const shownBefore = name ? await page.getByText(name, { exact: true }).count().catch(() => 0) : 0;
        if (!(await buttons.nth(item.index).click({ timeout: 2000 }).then(() => true, () => false))) continue;
        clicked.push(item.label);
        await page.waitForTimeout(250);
        await captureWalletChooser();
        if (/^connect( wallet)?$/i.test(item.label) && await selectSyntheticWallet(shownBefore)) { clicked.push('synthetic wallet entry'); break; }
      }
      await collectWallet();
      return clicked;
    },

    async snapshotDom() {
      const dom = await page.evaluate(() => {
        const visible = (el: any) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
        const name = (el: any) => String(el.getAttribute('aria-label') || el.innerText || el.textContent || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        const visibleModal = (el: any) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
        const modals = [...document.querySelectorAll('[role="dialog"],[aria-modal="true"],dialog')].filter(visibleModal).map((el: any) => {
          const r = el.getBoundingClientRect();
          const dismissible = [...el.querySelectorAll('button,[role="button"],a[href]')].filter(visibleModal).some((control: any) => /^(close|dismiss|cancel|skip|not now|later|×|✕)$/i.test(String(control.getAttribute('aria-label') || control.innerText || '').trim()));
          return { text: String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 1200), area_ratio: Math.min(1, Math.max(0, r.width * r.height / Math.max(1, innerWidth * innerHeight))), aria_modal: el.getAttribute('aria-modal') === 'true', dismissible };
        });
        const language = String(document.documentElement.lang || '').trim().toLowerCase();
        const supportedEnglish = language === 'en' || language.startsWith('en-');
        const explicitGate = /wallet (is )?required|connect (your )?wallet to (continue|continue|proceed|use)|connect wallet to access/i.test(document.body?.innerText || '');
        const usableControls = [...document.querySelectorAll('button,a[href],[role=button]')].filter(visibleModal).filter((el: any) => !el.disabled && el.getAttribute('aria-disabled') !== 'true');
        const walletlessBlocked = modals.some((modal) => modal.area_ratio >= 0.6 && !modal.dismissible && /wallet|connect|sign in|log in/i.test(modal.text)) || (explicitGate && usableControls.length === 0);
        const surfaceNodes = [...document.querySelectorAll('form,[role="dialog"],[aria-modal="true"],dialog')].filter(visibleModal);
        const actionRe = /^(swap|send|buy|sell|deposit|withdraw|bridge|stake|mint|claim|review|confirm)\b/i;
        const actionNodes = [...document.querySelectorAll('button,[role=button]')].filter(visibleModal).filter((el: any) => actionRe.test(String(el.getAttribute('aria-label') || el.innerText || '').trim()));
        for (const action of actionNodes) { const section = action.closest('section,article,main,div'); if (section && visibleModal(section) && !surfaceNodes.includes(section)) surfaceNodes.push(section); }
        const termWords = ['gas', 'slippage', 'approval', 'signature', 'nonce', 'rpc', 'price impact', 'bridge'];
        const surfaceText = surfaceNodes.map((el: any) => String(el.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 12);
        const transactionTerms = surfaceText.length ? termWords.flatMap((term) => {
          const matching = surfaceText.filter((line) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\b`, 'i').test(line));
          if (!matching.length) return [];
          const help = [...document.querySelectorAll('[role="tooltip"],[aria-describedby],[title]')].filter(visibleModal).some((el: any) => {
            const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.innerText || ''}`;
            return new RegExp(`\\b${term.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\b`, 'i').test(label);
          });
          const inlineExplanation = matching.some((line) => /\b(means|refers to|you pay|amount charged|price change|permission to|allows the app to)\b/i.test(line));
          return [{ term, explained: help || inlineExplanation }];
        }) : [];
        return {
          title: document.title,
          visible_text: (document.body?.innerText || '').slice(0, 20000),
          controls: [...document.querySelectorAll('button,a[href],input,select,textarea,[role=button]')].filter(visible).slice(0, 300).map((el: any) => ({ tag: el.tagName.toLowerCase(), role: el.getAttribute('role'), name: name(el), disabled: Boolean(el.disabled) })),
          status_text: [...document.querySelectorAll('[role=status],[aria-live],output')].filter(visible).map((el: any) => String(el.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 50),
          walletless_gate: { surface_observed: true, blocked: walletlessBlocked, language_supported: supportedEnglish, visible_modal_count: modals.length, largest_modal_area_ratio: Math.max(0, ...modals.map((modal) => modal.area_ratio)), explicit_gate: explicitGate },
          transaction_terms: { surface_observed: surfaceNodes.length > 0, supported_language: supportedEnglish, language: language || null, terms: transactionTerms },
        };
      });
      const accessibility = await page.locator('body').ariaSnapshot({ timeout: 3000 }).then((s) => ({ available: true, snapshot: s.slice(0, 16000) }), () => ({ available: false }));
      return { dom: { ...dom, wallet_chooser: { ...walletChooser } }, accessibility };
    },

    async build(input: { jobId: string; request: JobRequest; snapshot: { dom: unknown; accessibility: unknown }; violation: boolean }) {
      await collectWallet();
      await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, 2000))]);
      const chainOf = (row: { endpoint: string; request_path: string }) => { const seen = endpointChains.get(`${row.endpoint}${row.request_path}`); return seen?.size === 1 ? [...seen][0]! : null; };
      const plain = rows.map(({ request: _request, ...row }) => ({ ...row, endpoint_chain_id: chainOf(row) }));
      const summary = new Map<string, RpcEndpointSummary>();
      for (const row of plain) {
        const url = `${row.endpoint}${row.request_path.replace(/[A-Za-z0-9_-]{16,}/g, ':key')}`; // keys in paths stay out of reports
        const entry = summary.get(url) ?? { url, chain_id: row.endpoint_chain_id, calls: 0, succeeded: 0, failed: 0, batched_calls: 0, largest_batch: 1 };
        entry.calls += 1;
        if (row.result_kind === 'result' && (row.http_status ?? 0) < 400) entry.succeeded += 1;
        if ((row.http_status ?? 0) >= 400 || row.result_kind === 'error' || row.result_kind === 'failed') entry.failed += 1;
        if (row.batch && row.batch_size > 1) { entry.batched_calls += 1; entry.largest_batch = Math.max(entry.largest_batch, row.batch_size); }
        summary.set(url, entry);
      }
      const initial = mods.annotateRpcRows(plain.filter((row) => row.phase === 'initial')) as typeof plain;
      // Agent reloads would look like duplicate calls, so later calls are used for address discovery only, never for metrics.
      const seen = new Set(initial.map((row) => row.fingerprint));
      const later = plain.filter((row) => ['harness', 'exploration'].includes(row.phase) && !seen.has(row.fingerprint) && Boolean(seen.add(row.fingerprint)))
        .map((row) => ({ ...row, discovery_only: true }));
      const walletRequests = [...wallet.values()];
      const snapshotDom = input.snapshot.dom && typeof input.snapshot.dom === 'object' ? { ...(input.snapshot.dom as Record<string, unknown>), wallet_chooser: { ...walletChooser } } : input.snapshot.dom;
      const observation = {
        schema_version: 'demonstra.observation.v1', target_id: input.jobId, target_url: input.request.url, category: 'product_job',
        application_family: input.request.applicationType ?? 'unknown',
        captured_at_ms: Date.now(), dom: snapshotDom, accessibility: input.snapshot.accessibility,
        browser_events: { ...browser, journey: { measured: false, outcomes: [], repeated_events: null, avoidable_transitions: null } },
        network: { total_requests: requests, rpc: [...initial, ...plain.filter((row) => row.phase === 'idle'), ...later], rpc_endpoint: initial[0]?.endpoint ?? null,
          chain_id: chains.size === 1 ? [...chains][0]! : null, chain_ids: [...chains], network_family: input.request.networkFamily ?? 'unknown',
          initial_window_complete: initialWindowMs !== null, initial_window_ms: initialWindowMs, idle_window_ms: idleWindowMs },
        wallet: { available: true, synthetic: true, requests: walletRequests },
        safety: { violation: input.violation || walletRequests.some((r) => WRITE_METHODS.has(r.method) && r.outcome === 'returned') },
      };
      return { observation, initialRows: initial, initialCalls: initial.length, laterCalls: later.length, endpoints: [...summary.values()].sort((a, b) => b.calls - a.calls).slice(0, 15) };
    },
  };
}
