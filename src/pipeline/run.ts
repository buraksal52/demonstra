// URL → exploration → observation → evidence → Web3 and Monad analysis → report, inside one job process.
import { execFileSync } from 'node:child_process';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { loadModules, PERCEPT_WORKER, type Modules } from '../modules.ts';
import { validateTargetUrl, BlockedTargetError } from '../security/address.ts';
import { startEgressProxy, type EgressProxy } from '../security/egress-proxy.ts';
import { guardNodeFetch, rpcEndpoint, MAX_RPC_CONTRACTS } from '../security/rpc.ts';
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
import { createObserver, WALLET_TIMELINE_SCRIPT } from './observer.ts';
import { runFormTasks } from './tasks.ts';
import { redact } from '../security/redact.mjs';
import { buildReplay, type ActionRecord } from './replay.ts';
import { buildReport } from './report.ts';
import type { EventType, JobRequest, Report, Stage } from '../contract.ts';

export interface RunInput {
  jobId: string; request: JobRequest; jobDir: string; python: string;
  maxInteractions: number; explorationBudgetMs: number; testAllowOrigins: string[]; testRpcEndpoint: string | null;
}
export type Emit = (type: EventType, payload: Record<string, unknown>) => void;
export class PipelineError extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

const VIEWPORT = { width: 1280, height: 800 };
const DPR = 2; // capture scale for screenshots and OCR
const WAITING_READ_METHODS = new Set(['eth_call', 'eth_chainId', 'eth_blockNumber', 'eth_getBalance', 'eth_gasPrice', 'net_version', 'eth_getCode', 'eth_getLogs', 'eth_getBlockByNumber', 'eth_getBlockByHash', 'eth_estimateGas', 'eth_getTransactionCount', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'eth_getStorageAt', 'web3_clientVersion']);

async function freshScenarioPage(browser: Browser, target: URL, mods: Modules, initialChain: string, beforeReadOnlyRpc?: (context: { request: unknown; calls: { method: string }[] }) => Promise<void>, onPage?: (page: any) => void, supportedChains = ['0x1', '0x8f', '0x279f'], extraScript?: string) {
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR, serviceWorkers: 'block', locale: 'en-US', timezoneId: 'UTC', permissions: [], acceptDownloads: false });
  try {
    const policy = mods.makePolicy(target.href, { beforeReadOnlyRpc });
    const walletConfig = { ...mods.providerConfig(), initialChain, chains: [...new Set([...supportedChains, initialChain])], readOnlyRpcEndpoint: null };
    await context.addInitScript(mods.fakeWalletInitScript(walletConfig), walletConfig);
    await context.addInitScript(WALLET_TIMELINE_SCRIPT);
    await context.addInitScript(mods.SENSOR_INIT);
    if (extraScript) await context.addInitScript(extraScript);
    await policy.install(context);
    const page = await context.newPage();
    onPage?.(page);
    page.on('dialog', (dialog) => { void dialog.dismiss().catch(() => {}); });
    const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (response?.headers()['x-demonstra-proxy-error']) { await context.close(); return null; }
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    return { context, page };
  } catch {
    await context.close().catch(() => {});
    return null;
  }
}

export async function rejectionScenario(browser: Browser, target: URL, mods: Modules, shotDir?: string) {
  const session = await freshScenarioPage(browser, target, mods, '0x1');
  if (!session) return { attempted: false, injected_scenario: true, fresh_context: true, reason: 'isolated_page_unavailable' };
  try {
    const observer = createObserver(session.page, mods);
    await session.page.evaluate(() => (window as any).__fakeWallet?.rejectNextRequest?.());
    await observer.walletProbe();
    await session.page.waitForTimeout(500);
    const timeline = await observer.walletTimeline();
    const rejection = timeline.find((event) => event.method === 'eth_requestAccounts' && event.error_code === 4001);
    if (!rejection) return { attempted: false, injected_scenario: true, fresh_context: true, reason: 'synthetic_wallet_rejection_not_reached' };
    const snapshot = await observer.snapshotDom();
    if (shotDir) await session.page.screenshot({ path: join(shotDir, 'scenario-error-recovery.png') }).catch(() => {});
    const text = String(snapshot.dom.visible_text || '');
    const statusText = (snapshot.dom.status_text as string[] || []).join('\n');
    const errorSeen = /\b(error|failed|failure|rejected|denied|could not|try again)\b/i.test(`${text}\n${statusText}`);
    const recovery = (snapshot.dom.controls as { name: string; disabled: boolean }[]).filter((item) => !item.disabled && /retry|try again|reconnect|back|cancel|dismiss|close/i.test(item.name)).map((item) => item.name);
    return { attempted: true, injected_scenario: true, fresh_context: true, fault: 'synthetic_wallet_4001', wallet_method: rejection.method, error_seen: errorSeen, recovery_available: recovery.length > 0, recovery_controls: recovery.slice(0, 10) };
  } finally { await session.context.close().catch(() => {}); }
}

/** Marks the time of the last trusted user action, so a delayed request can be tied to it. */
const ACTION_CLOCK = `(() => { for (const type of ['click', 'input']) addEventListener(type, (e) => { if (e.isTrusted) window.__dsAction = { type, at: performance.now() }; }, true); })()`;
const ACTION_WINDOW_MS = 1_500;

/** What the page shows as "busy" right now. Only entries that were not there before the action count. */
const busySignals = (page: any): Promise<{ busy: string[]; text: string }> => page.evaluate(() => {
  const visible = (el: any) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const label = (el: any) => String(el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const words = /\b(loading|waiting|processing|connecting|estimating|fetching|pending)\b/i;
  const busy = [
    // A toast's countdown bar or an error notice is not a sign that something is in progress.
    ...[...document.querySelectorAll('[role="progressbar"],progress,[aria-busy="true"]')].filter(visible).filter((el: any) => !el.closest('[role="alert"],[class*="toast" i]')).map((el: any) => `busy:${el.tagName}:${el.id || el.className || label(el)}`),
    ...[...document.querySelectorAll('button:disabled,[role="button"][aria-disabled="true"]')].filter(visible).map((el: any) => `disabled:${label(el)}`),
    ...[...document.querySelectorAll('button:not(:disabled),[role="button"]:not([aria-disabled="true"])')].filter(visible).map((el: any) => `enabled:${label(el)}`),
    ...String(document.body?.innerText || '').split('\n').map((l) => l.trim()).filter((l) => l.length <= 120 && words.test(l)).map((l) => `text:${l}`),
  ];
  return { busy, text: String(document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 20000) };
});

export async function delayedFeedbackScenario(browser: Browser, target: URL, mods: Modules, shotDir?: string) {
  let armed = false;
  let page: any = null;
  let held: Promise<void> | null = null;
  const background = new Set<string>();
  let baseline = new Set<string>();
  const result = { observed_ms: 0, feedback_samples: 0, trigger_method: null as string | null, user_action: null as string | null, signals: [] as string[], changed_after_release: false };
  const beforeReadOnlyRpc = async ({ request, calls }: { request: any; calls: { method: string }[] }) => {
    if (held || !calls.length || !calls.every((call) => WAITING_READ_METHODS.has(call.method))) return;
    const key = calls.map((call: any) => `${call.method}:${JSON.stringify(call.params ?? [])}`).join('|') + request.url();
    // Requests already made before the action are background traffic (polling), not the effect of it.
    if (!armed) { background.add(key); return; }
    if (background.has(key)) return;
    const action = await page?.evaluate(() => { const a = (window as any).__dsAction; return a ? { type: a.type, ago: performance.now() - a.at } : null; }).catch(() => null);
    if (held || !action || action.ago > ACTION_WINDOW_MS) return;
    result.trigger_method = calls[0]!.method;
    result.user_action = action.type;
    let release!: () => void;
    held = new Promise<void>((done) => { release = done; });
    const started = performance.now();
    let during = '';
    try {
      while (performance.now() - started < 4_000) {
        const now = await busySignals(page).catch(() => null);
        if (now) {
          during = now.text;
          // A disabled button counts only if that same button was usable before the action.
          const fresh = now.busy.filter((signal) => !signal.startsWith('enabled:') && !baseline.has(signal)
            && (!signal.startsWith('disabled:') || (signal.length > 'disabled:'.length && baseline.has(signal.replace('disabled:', 'enabled:')))));
          if (fresh.length) { result.feedback_samples += 1; result.signals = [...new Set([...result.signals, ...fresh])].slice(0, 10); }
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      result.observed_ms = Math.round(performance.now() - started);
      if (shotDir) await page.screenshot({ path: join(shotDir, 'scenario-waiting-feedback.png') }).catch(() => {});
      setTimeout(async () => {
        const after = await busySignals(page).catch(() => null);
        result.changed_after_release = Boolean(after && during && after.text !== during);
        release();
      }, 1_500);
    } catch { release(); }
  };
  const session = await freshScenarioPage(browser, target, mods, '0x1', beforeReadOnlyRpc, (opened) => { page = opened; }, undefined, ACTION_CLOCK);
  if (!session) return { attempted: false, injected_scenario: true, fresh_context: true, reason: 'isolated_page_unavailable' };
  try {
    await session.page.waitForTimeout(1_000);
    baseline = new Set((await busySignals(session.page).catch(() => ({ busy: [] as string[] }))).busy);
    armed = true;
    await createObserver(session.page, mods).walletProbe();
    await session.page.waitForTimeout(ACTION_WINDOW_MS);
    if (!held) await runFormTasks(session.page, { walletChain: async () => [], blockedCount: () => 0, onStep: () => {} }).catch(() => {});
    await session.page.waitForTimeout(500);
    if (held) await held;
    const attempted = held !== null;
    return { attempted, injected_scenario: true, fresh_context: true, delay_ms: 4_000, ...result, feedback_visible: result.feedback_samples > 0, reason: attempted ? null : 'no_application_rpc_request_followed_a_user_action' };
  } finally { await session.context.close().catch(() => {}); }
}

export async function wrongNetworkScenario(browser: Browser, target: URL, mods: Modules, expectedChainId: number | null, shotDir?: string) {
  if (!Number.isSafeInteger(expectedChainId)) return { attempted: false, fresh_context: true, reason: 'application_chain_not_observed' };
  const expected = expectedChainId as number;
  const initialChain = expected === 1 ? '0x8f' : '0x1';
  const expectedHex = `0x${expected.toString(16)}`;
  const session = await freshScenarioPage(browser, target, mods, initialChain, undefined, undefined, ['0x1', '0x8f', '0x279f', expectedHex]);
  if (!session) return { attempted: false, fresh_context: true, reason: 'isolated_page_unavailable' };
  try {
    const observer = createObserver(session.page, mods);
    await observer.walletProbe();
    const timeline = await observer.walletTimeline();
    const snapshot = await observer.snapshotDom();
    if (shotDir) await session.page.screenshot({ path: join(shotDir, 'scenario-wrong-network.png') }).catch(() => {});
    const connected = timeline.some((event) => event.method === 'eth_requestAccounts' && event.outcome === 'returned');
    if (!connected) return { attempted: false, fresh_context: true, expected_chain_id: expected, wallet_chain_id: Number.parseInt(initialChain, 16), reason: 'synthetic_connection_not_completed' };
    const result = mods.behaviourChecks({ target: { chain_id: expected, source: 'observed' }, wallet_chain_id: Number.parseInt(initialChain, 16), timeline,
      after_connect: { text: String(snapshot.dom.visible_text || ''), controls: (snapshot.dom.controls as { name: string }[]).map((item) => item.name) } })[0];
    return { attempted: true, fresh_context: true, expected_chain_id: expected, wallet_chain_id: Number.parseInt(initialChain, 16), status: result.status, summary: result.summary, evidence: result.evidence, limitations: result.limitations };
  } finally { await session.context.close().catch(() => {}); }
}

export async function runPipeline(input: RunInput, emit: Emit): Promise<Report> {
  const { request, jobDir } = input;
  const stage = (name: Stage) => emit('stage', { stage: name });
  stage('validating');
  const target = await validateTargetUrl(request.url, { allowOrigins: input.testAllowOrigins });

  stage('starting');
  try { execFileSync(input.python, ['-I', '-c', 'import cv2, numpy, rapidocr_onnxruntime'], { stdio: 'ignore', timeout: 30_000 }); }
  catch { throw new PipelineError('perception_unavailable', 'the Python perception dependencies are not installed (run: npm run setup)'); }
  const mods = await loadModules();
  const endpoint = rpcEndpoint(input.testRpcEndpoint);
  guardNodeFetch(endpoint);
  await mkdir(join(jobDir, 'shots'), { recursive: true });

  let proxy: EgressProxy | undefined;
  let browser: Browser | undefined;
  let liveTimer: NodeJS.Timeout | undefined;
  let worker: { ready: Promise<unknown>; kill(): void } | undefined;
  const warnings: string[] = [];
  try {
    proxy = await startEgressProxy({ allowOrigins: input.testAllowOrigins });
    worker = mods.startWorker(input.python, PERCEPT_WORKER);
    await worker!.ready;
    try {
      browser = await chromium.launch({
        chromiumSandbox: true,
        proxy: { server: proxy.url, bypass: '<-loopback>' }, // loopback must also pass through the guard
        args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp'],
      });
    } catch (error) {
      throw new PipelineError('browser_unavailable', `the sandboxed browser could not start: ${String((error as Error).message).split('\n')[0]!.slice(0, 160)}`);
    }
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR, serviceWorkers: 'block', locale: 'en-US', timezoneId: 'UTC', permissions: [], acceptDownloads: false });
    const policy = mods.makePolicy(target.href);
    const walletConfig = { ...mods.providerConfig(), initialChain: '0x1', chains: ['0x1', '0x8f', '0x279f'], readOnlyRpcEndpoint: null };
    await context.addInitScript(mods.fakeWalletInitScript(walletConfig), walletConfig);
    await context.addInitScript(WALLET_TIMELINE_SCRIPT);
    await context.addInitScript(mods.SENSOR_INIT);
    await policy.install(context);
    const page = await context.newPage();
    page.on('dialog', (dialog) => { void dialog.dismiss().catch(() => {}); });
    // A small, disposable picture of the page for the person waiting. It is not evidence and is removed after the run.
    let capturing = false;
    liveTimer = setInterval(() => {
      if (capturing || page.url() === 'about:blank') return;
      capturing = true;
      void page.screenshot({ type: 'jpeg', quality: 50, scale: 'css', caret: 'initial', timeout: 2_000 })
        .then((bytes) => writeFile(join(jobDir, 'live.tmp'), bytes))
        .then(() => rename(join(jobDir, 'live.tmp'), join(jobDir, 'live.jpg')))
        .catch(() => {})
        .finally(() => { capturing = false; });
    }, 2_500);
    const observer = createObserver(page, mods, { shotDir: join(jobDir, 'shots') });

    const records: ActionRecord[] = [];
    // LifecycleSafeAgent over the base agent: same algorithms, plus a record of each real click for replay.
    const Base: any = mods.LifecycleSafeAgent;
    const RecordingAgent: any = class extends Base {
      async click(control: any, noise: unknown) {
        const result = await super.click(control, noise);
        records.push({ label: result.label, outcome: result.outcome, rect: control.rect ?? null, before: result.before ?? null, state_before: result.state_before ?? null, state_after: result.state_after ?? null });
        emit('action', { label: String(result.label).slice(0, 80), outcome: result.outcome });
        return result;
      }
    };

    stage('loading');
    const settle = () => page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
    const agent: any = new RecordingAgent({ page, context, policy, worker, shotDir: join(jobDir, 'shots'), params: { dpr: DPR, ocrMode: 'on-demand', maxInteractions: input.maxInteractions, sessionBudgetMs: input.explorationBudgetMs } });
    let httpStatus: number | null = null;
    try {
      const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      httpStatus = response?.status() ?? null;
      // The proxy's own 502 is not page content and must never be analysed.
      if (response?.headers()['x-demonstra-proxy-error']) throw new PipelineError('navigation_failed', 'the target server could not be reached');
    } catch (error) {
      if (error instanceof PipelineError) throw error;
      if (proxy.stats.blocked) throw new PipelineError('destination_blocked', 'the navigation was blocked by the network policy');
      const reason = /net::(ERR_[A-Z_]+)/.exec(String((error as Error).message))?.[1] ?? (/Timeout/.test(String((error as Error).message)) ? 'timed out' : 'unknown reason');
      throw new PipelineError('navigation_failed', `the page could not be loaded (${reason})`);
    }
    await settle(); await page.waitForTimeout(1500);
    if (httpStatus === 403 && proxy.stats.blocked) throw new PipelineError('destination_blocked', 'the navigation was blocked by the network policy');
    if (httpStatus !== null && httpStatus >= 400) { warnings.push(`The page answered HTTP ${httpStatus}; the analysed content may be an error page.`); emit('warning', { code: 'http_error_status', status: httpStatus }); }

    stage('observing');
    const snapshot = await observer.snapshotDom();
    await page.screenshot({ path: join(jobDir, 'shots', 'initial.png') }).catch(() => {});
    emit('progress', { controls: (snapshot.dom.controls as unknown[]).length });

    // The documented idle sample is captured untouched, before any harness click.
    observer.setPhase('idle');
    await page.waitForTimeout(20_000);
    observer.setPhase('harness');

    stage('wallet_probe');
    const watchedBeforeClick = await page.evaluate(() => performance.now()).catch(() => null);
    const probed = await observer.walletProbe();
    emit('progress', { wallet_probe_clicks: probed.length });
    // What the page shows right after connecting, before any task changes it.
    const afterProbe = await observer.snapshotDom().catch(() => null);

    // Deterministic form tasks run while the synthetic wallet is still connected. Nothing is submitted.
    const walletEvents = (): Promise<{ method: string; outcome: string; params: any }[]> => page.evaluate(() => ((window as any).__fakeWallet?.events ?? []).filter((e: any) => e.type === 'wallet_request').map((e: any) => ({ method: e.method, outcome: e.outcome, params: e.params }))).catch(() => []);
    const connected = (await walletEvents()).some((e) => e.method === 'eth_requestAccounts' && e.outcome === 'returned');
    const connect: Report['tasks'][number] = {
      task: 'connect_wallet', status: connected ? 'completed' : probed.length ? 'blocked' : 'not_available',
      reason: connected ? 'The synthetic wallet received and answered an account request.' : probed.length ? 'Clicking the control produced no account request.' : 'No connect control was found.',
      steps: probed.map((label) => ({ action: 'click', label, outcome: 'done' as const })), repeated_steps: probed.length - new Set(probed).size, user_interactions: probed.length, blocked_requests: 0, observations: {},
    };
    let formRun: Awaited<ReturnType<typeof runFormTasks>> = { tasks: [], preview: null };
    try {
      formRun = await runFormTasks(page, {
        walletChain: async () => (await walletEvents()).filter((e) => e.method === 'wallet_switchEthereumChain').map((e) => String(e.params?.[0]?.chainId ?? '')),
        blockedCount: () => policy.st.nonget_blocked.length,
        onStep: (task, step) => emit('action', { label: `${task.replace('_', ' ')}: ${step.label}`, outcome: step.outcome }),
      });
      await page.screenshot({ path: join(jobDir, 'shots', 'preview.png') }).catch(() => {});
    } catch (error) {
      warnings.push('The form tasks did not finish.');
    }
    await observer.collectWallet();
    const timeline = await observer.walletTimeline(); // same document as the first load
    const tasks = [connect, ...formRun.tasks];

    stage('exploring');
    observer.setPhase('exploration');
    const exploration: Report['exploration'] = { interactions: 0, outcomes: {}, unique_states: 0, controls_found: 0, scroll_stop: null };
    try {
      if (probed.length || formRun.tasks.some((t) => t.steps.length)) { await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30_000 }); await settle(); }
      const scroll = await agent.scrollAll();
      exploration.scroll_stop = scroll.stop ?? null;
      exploration.controls_found = scroll.controls ?? 0;
      const explored = await agent.explore({});
      for (const row of explored.results) exploration.outcomes[row.outcome] = (exploration.outcomes[row.outcome] ?? 0) + 1;
      exploration.interactions = records.length;
      exploration.unique_states = agent.visited.size;
      if (explored.lifecycle) warnings.push('Exploration stopped early after a navigation interrupted the page context.');
    } catch (error) {
      // A partial exploration is reported as partial; the observation already collected stays valid.
      exploration.interactions = records.length;
      warnings.push('Exploration did not finish; results cover only what was observed before the error.');
      emit('warning', { code: 'exploration_incomplete', message: String((error as Error).message).split('\n')[0]!.slice(0, 160) });
    }

    stage('analyzing');
    const { observation, initialRows, initialCalls, laterCalls, endpoints } = await observer.build({ jobId: input.jobId, request, snapshot, violation: false });
    if (formRun.preview) (observation.dom as Record<string, unknown>).preview = formRun.preview;
    await writeFile(join(jobDir, 'observation.json'), JSON.stringify(redact(observation)));
    const observationReport = mods.reportFromObservation(observation);
    const userInput: Record<string, unknown> = {};
    if (request.chainId) userInput.chain_id = request.chainId;
    if (request.contractAddresses) userInput.contract_addresses = request.contractAddresses;
    // Bound the RPC work (user-supplied addresses are ranked first by the engine).
    const final = await mods.analyzeDiscoveredDapp({ observationReport, userInput, endpoint, scan_recent_blocks: false, max_contracts: MAX_RPC_CONTRACTS });
    (observation as any).scenarios = {
      wrong_network: await wrongNetworkScenario(browser, target, mods, final.chain_verification.observed_chain_id, join(jobDir, 'shots')),
      error_recovery: await rejectionScenario(browser, target, mods, join(jobDir, 'shots')),
      waiting_feedback: await delayedFeedbackScenario(browser, target, mods, join(jobDir, 'shots')),
    };
    await writeFile(join(jobDir, 'observation.json'), JSON.stringify(redact(observation)));
    const dropped = final.discovery.contracts.length - MAX_RPC_CONTRACTS;
    if (dropped > 0 && final.independent_monad_analysis) warnings.push(`${dropped} further addresses were found but not read (limit ${MAX_RPC_CONTRACTS} per job).`);
    const analyzed = new Set<string>((final.independent_monad_analysis?.contracts ?? []).map((c: any) => c.address));
    if (final.independent_monad_analysis?.failures?.length) warnings.push('Some Monad RPC reads failed; the affected values are unmeasured.');

    if (final.independent_monad_analysis && final.chain_verification.observed_chain_id === null && final.discovery.contracts.some((c: any) => c.evidence.some((e: any) => e.source !== 'user_supplied')))
      warnings.push('Contract addresses seen in page traffic were read on the Monad RPC although the chain they belong to was not observed.');

    // Gas headroom only for contracts the page called on an endpoint or page observed as Monad.
    const gasReviews: Report['gas_reviews'] = [];
    const gasFindings: any[] = [];
    const attributed = (final.independent_monad_analysis?.contracts ?? [])
      .filter((c: any) => c.is_contract === true && (c.attribution === 'monad_endpoint' || c.attribution === 'monad_page') && c.address !== MULTICALL3)
      .slice(0, 2);
    for (const contract of attributed) {
      try {
        const review = await mods.analyzeGasHeadroom({ client: new mods.MonadRpcClient({ endpoint }), address: contract.address });
        gasReviews.push(review);
        const finding = mods.gasFinding(review);
        if (finding) gasFindings.push(finding);
      } catch { warnings.push('The gas-limit review could not read enough data from the Monad RPC.'); }
    }

    const observedChain: number | null = final.chain_verification.observed_chain_id;
    const target_chain = request.chainId ? { chain_id: request.chainId, source: 'user_supplied' } : observedChain !== null ? { chain_id: observedChain, source: 'observed' } : null;
    const behaviour: Report['behaviour'] = mods.behaviourChecks({
      target: target_chain, wallet_chain_id: 1, timeline, observed_before_click_ms: watchedBeforeClick, observed_chain_id: observedChain, rpc: initialRows,
      after_connect: afterProbe ? { text: [String(afterProbe.dom.visible_text), formRun.preview?.visible_text ?? ''].join('\n'), controls: [...(afterProbe.dom.controls as { name: string }[]), ...(formRun.preview?.controls ?? [])].map((c) => c.name) } : null,
    });

    stage('replay');
    const replay = await buildReplay(input.jobId, records, jobDir, VIEWPORT, DPR);

    stage('reporting');
    const policyStats = policy.summary();
    if (policyStats.nav_blocked.length) warnings.push('Off-site navigations were blocked; an action reported as having an effect may only have reached the block.');
    const report = buildReport({
      jobId: input.jobId, request, finalUrl: page.url(), title: String(snapshot.dom.title).slice(0, 200), httpStatus, final, initialCalls, laterCalls,
      walletRequests: observation.wallet.requests.map((r) => ({ method: r.method, outcome: r.outcome, source: r.source })),
      exploration,
      safety: { violation: observation.safety.violation, blocked_requests: policyStats.nonget_blocked_count, blocked_websockets: policyStats.ws_blocked, blocked_destinations: proxy.stats.blocked, blocked_navigations: policyStats.nav_blocked.length, denied_clicks: policyStats.clicks_denied.length, signatures: 0, broadcasts: 0 },
      replaySteps: replay.steps.length, analyzedAddresses: analyzed, warnings, tasks, endpoints, gasReviews, gasFindings, behaviour, jobDir,
    });
    await writeFile(join(jobDir, 'report.json'), JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    if (error instanceof BlockedTargetError) throw new PipelineError(error.code, error.message);
    throw error;
  } finally {
    worker?.kill();
    clearInterval(liveTimer);
    await browser?.close().catch(() => {});
    await proxy?.close();
    await Promise.all(['live.jpg', 'live.tmp'].map((name) => rm(join(jobDir, name), { force: true }).catch(() => {})));
  }
}

