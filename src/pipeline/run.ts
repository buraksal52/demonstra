// URL → exploration → observation → evidence → Web3 and Monad analysis → report, inside one job process.
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { loadModules, PERCEPT_WORKER } from '../modules.ts';
import { validateTargetUrl, BlockedTargetError } from '../security/address.ts';
import { startEgressProxy, type EgressProxy } from '../security/egress-proxy.ts';
import { guardNodeFetch, rpcEndpoint, MAX_RPC_CONTRACTS } from '../security/rpc.ts';
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
import { createObserver, WALLET_TIMELINE_SCRIPT } from './observer.ts';
import { runFormTasks } from './tasks.ts';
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
    const observer = createObserver(page, mods);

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

    stage('wallet_probe');
    const watchedBeforeClick = await page.evaluate(() => performance.now()).catch(() => null);
    const probed = await observer.walletProbe();
    emit('progress', { wallet_probe_clicks: probed.length });
    observer.endInitialPhase();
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
    await writeFile(join(jobDir, 'observation.json'), JSON.stringify(observation));
    const observationReport = mods.reportFromObservation(observation);
    const userInput: Record<string, unknown> = {};
    if (request.chainId) userInput.chain_id = request.chainId;
    if (request.contractAddresses) userInput.contract_addresses = request.contractAddresses;
    // Bound the RPC work (user-supplied addresses are ranked first by the engine).
    const final = await mods.analyzeDiscoveredDapp({ observationReport, userInput, endpoint, scan_recent_blocks: false, max_contracts: MAX_RPC_CONTRACTS });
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
      replaySteps: replay.steps.length, analyzedAddresses: analyzed, warnings, tasks, endpoints, gasReviews, gasFindings, behaviour,
    });
    await writeFile(join(jobDir, 'report.json'), JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    if (error instanceof BlockedTargetError) throw new PipelineError(error.code, error.message);
    throw error;
  } finally {
    worker?.kill();
    await browser?.close().catch(() => {});
    await proxy?.close();
  }
}

