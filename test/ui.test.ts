// CONTROLLED product test: the built frontend driven in a real browser against the real backend; local page and stub RPC.
import test from 'node:test';
import { createServer, type AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { loadConfig, type Config } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { startFixtures } from './fixtures/site.ts';

const SHOTS = process.env.SHOTS_DIR;
/** A port with nothing listening, so the egress proxy itself has to answer for the dead server. */
const DEAD = await new Promise<string>((done) => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address() as AddressInfo; probe.close(() => done(`http://127.0.0.1:${port}`)); }); });
let browser: Browser;
const shot = async (page: Page, name: string, fullPage = true) => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage }); } };

test.before(async () => { browser = await chromium.launch({ chromiumSandbox: true }); });
test.after(async () => { await browser.close(); });

async function app(overrides: Partial<Config> = {}) {
  const fixtures = await startFixtures();
  const dataDir = await mkdtemp(join(tmpdir(), 'demonstra-ui-'));
  const config = loadConfig({ dataDir, testAllowOrigins: [fixtures.site, DEAD], testRpcEndpoint: fixtures.rpc, maxInteractions: 4, explorationBudgetMs: 40_000, ...overrides });
  assert.ok(config.webDir, 'run npm run build first');
  const server = buildServer(config);
  const base = await server.app.listen({ host: '127.0.0.1', port: 0 });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('request', (request) => { if (!request.url().startsWith(base) && !request.url().startsWith('data:')) problems.push(`external request ${request.url()}`); });
  let closed = false;
  const stopServer = async () => { if (!closed) { closed = true; await server.app.close(); } };
  return { ...server, base, page, problems, fixtures, stopServer, stop: async () => { await context.close(); await stopServer(); await fixtures.close(); await rm(dataDir, { recursive: true, force: true }); } };
}

async function submit(page: Page, base: string, url: string) {
  await page.goto(`${base}/setup`);
  await page.fill('#target-url', url);
  await page.getByRole('button', { name: 'Release Mon!' }).click();
}
const status = (page: Page) => page.getByTestId('job-status');
const until = (page: Page, text: string) => page.waitForFunction((t) => document.querySelector('[data-testid=job-status]')?.textContent === t, text, { timeout: 120_000 });

/** Finds the magenta fixture button in the pixels of the replay viewport, independently of the recorded box. */
async function magentaBox(page: Page) {
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('.walker,.hl').forEach((e) => { e.style.visibility = 'hidden'; }));
  const png = (await page.locator('[aria-label="Investigation replay"] .vp').screenshot()).toString('base64');
  await page.evaluate(() => document.querySelectorAll<HTMLElement>('.walker,.hl').forEach((e) => { e.style.visibility = ''; }));
  return page.evaluate(async (data) => {
    const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! > 220 && pixels[i + 1]! < 50 && pixels[i + 2]! > 140 && pixels[i + 2]! < 200) {
      const x = (i / 4) % canvas.width, y = Math.floor(i / 4 / canvas.width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  }, png);
}

test('landing → setup → investigation → report, with Mon on the recorded targets', { timeout: 240_000 }, async () => {
  const s = await app();
  const { page, base } = s;
  await page.goto(base);
  await shot(page, '01-landing');
  await page.getByRole('link', { name: 'Deploy Mon →' }).first().click();
  await shot(page, '02-setup');

  await page.getByRole('button', { name: 'Release Mon!' }).click();
  assert.match(await page.getByRole('alert').innerText(), /Enter a URL first/);
  await page.fill('#target-url', 'http://10.0.0.1/');
  await page.getByRole('button', { name: 'Release Mon!' }).click();
  await page.waitForSelector('text=not a public address');

  await page.fill('#target-url', `${s.fixtures.site}/`);
  await page.selectOption('select[name=applicationType]', 'web3');
  await page.addInitScript(() => {
    const seen = new Set<string>(); (window as any).__monStates = seen;
    new MutationObserver(() => { const s = document.querySelector('[data-testid=mon]')?.getAttribute('data-state'); if (s) seen.add(s); }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.reload();
  await page.fill('#target-url', `${s.fixtures.site}/`);
  await page.selectOption('select[name=applicationType]', 'web3');
  await page.getByRole('button', { name: 'Release Mon!' }).click();
  await page.waitForURL(/\/jobs\/[0-9a-f-]{36}$/);
  const id = page.url().split('/').pop()!;
  await page.waitForFunction(() => { const img = document.querySelector('[data-testid=live-capture]') as HTMLImageElement | null; return Boolean(img && img.naturalWidth > 0); });
  await page.waitForSelector('.tl.now');
  await shot(page, '03-investigating', false);
  await until(page, 'Report ready');
  await page.waitForSelector('[aria-label="Investigation replay"] .vp img.capture');
  const tour = page.getByTestId('findings-tour');
  assert.match(await tour.getByRole('status').innerText(), /^1 \/ \d+$/);
  await page.waitForFunction(() => { const img = document.querySelector('[data-testid=findings-tour] img.capture') as HTMLImageElement | null; return !img || img.naturalWidth > 0; });
  await shot(page, '03b-findings-tour', false);
  await tour.getByRole('button', { name: 'Next finding' }).click();
  assert.match(await tour.getByRole('status').innerText(), /^2 \/ /);
  assert.deepEqual(s.store.get(id)!.request, { url: `${s.fixtures.site}/`, applicationType: 'web3', networkFamily: 'unknown' });

  const states: string[] = await page.evaluate(() => [...(window as any).__monStates]);
  console.log(`Mon states seen: ${states.join(', ')}`);
  for (const needed of ['scrolling', 'inspecting']) assert.ok(states.includes(needed), `${needed} never shown`);
  assert.ok(states.includes('exploring') || states.includes('thinking'));

  // Replay and report belong to the same job.
  const replay = await (await fetch(`${base}/api/v1/jobs/${id}/replay`)).json() as any;
  assert.equal(replay.job_id, id);
  assert.equal((await page.locator('[aria-label="Investigation replay"] .vp img.capture').getAttribute('src'))!.includes(id), true);

  // Coordinate check at product level: the highlight must sit on the button as it appears in the pixels.
  await page.getByRole('button', { name: /Pause replay|Play replay/ }).click().catch(() => {});
  const menuStep = replay.steps.findIndex((step: any) => step.label === 'Menu');
  assert.ok(menuStep >= 0, `no Menu step in ${replay.steps.map((x: any) => x.label)}`);
  for (const viewport of [{ width: 1280, height: 900 }, { width: 800, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (let i = 0; i < replay.steps.length; i += 1) { const back = page.getByRole('button', { name: 'Back', exact: true }); if (await back.isEnabled()) await back.click(); }
    for (let i = 0; i < menuStep; i += 1) await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForTimeout(1200); // walker and highlight transitions
    const found = await magentaBox(page);
    assert.ok(found, 'button pixels not found');
    const vp = (await page.locator('[aria-label="Investigation replay"] .vp').boundingBox())!;
    const box = (await page.getByTestId('target-box').boundingBox())!;
    const dx = box.x - vp.x + box.width / 2 - (found.x + found.width / 2);
    const dy = box.y - vp.y + box.height / 2 - (found.y + found.height / 2);
    const error = Math.hypot(dx, dy);
    console.log(`coordinate error at ${viewport.width}px: ${error.toFixed(2)} px (viewport ${Math.round(vp.width)}x${Math.round(vp.height)})`);
    assert.ok(error <= 4, `highlight is ${error.toFixed(1)} px off at ${viewport.width}px`);
    const mon = (await page.getByTestId('mon').locator('img').boundingBox())!;
    assert.ok(mon.x >= vp.x - 4 && mon.x + mon.width <= vp.x + vp.width + 4 && mon.y + mon.height <= vp.y + vp.height + 4, 'Mon left the viewport');
    assert.ok(mon.y >= box.y + box.height - 4 || mon.y + mon.height <= box.y + 4 || mon.x >= box.x + box.width - 4 || mon.x + mon.width <= box.x + 4, 'Mon covers the target');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'horizontal page scroll');
    await shot(page, `04-replay-${viewport.width}`, viewport.width === 390);
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.getByRole('link', { name: 'View Analysis Report' }).click();
  await page.waitForURL(new RegExp(`/jobs/${id}/report$`));
  await page.getByTestId('report-summary').waitFor();
  assert.equal(await page.locator('#coverage').count(), 0, 'details stay folded until asked for');
  await shot(page, '05a-summary', false);
  await page.getByRole('button', { name: 'Show the full report' }).click();
  await page.waitForSelector('#coverage');
  for (const heading of ['Web3 usability findings', 'Monad technical findings', 'Wallet and RPC behaviour', 'Recommendations', 'Metric coverage', 'Evidence', 'Contract provenance', 'Measurement limitations']) {
    assert.ok(await page.getByRole('heading', { name: new RegExp(heading) }).count() >= 1, heading);
  }
  assert.equal(await page.getByTestId('score').count(), 0, 'the legacy Monad score is not displayed');
  assert.equal(await page.getByTestId('metric-W3-07').locator('.badge').innerText(), 'Unknown');
  assert.match(await page.getByTestId('metric-W3-07').locator('.badge').getAttribute('class') ?? '', /paper/);
  assert.match(await page.getByTestId('not-evaluated').innerText(), /W3-05[\s\S]*M-09/);
  assert.equal(await page.locator('[data-testid^=metric-]').count(), 20);
  assert.match(await page.locator('#recommendations').innerText(), /Measured impact[\s\S]*Potential improvements/);
  assert.match(await page.locator('#contracts').innerText(), /seen in page RPC calls/);
  assert.match(await page.locator('body').innerText(), /Product acceptance: not assessed/);
  await shot(page, '05-report');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'report scrolls sideways on mobile');
  await shot(page, '06-report-mobile');

  await page.reload();
  await page.getByTestId('report-summary').waitFor(); // deep link works
  assert.deepEqual(s.problems, []);
  await s.stop();
});

test('cancel, failed job, unknown job and unreachable backend', { timeout: 200_000 }, async () => {
  const s = await app();
  const { page, base } = s;
  await submit(page, base, `${s.fixtures.site}/`);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await until(page, 'Cancelled');
  assert.match(await page.locator('body').innerText(), /No replay available/);
  await shot(page, '07-cancelled', false);
  await page.goto(`${page.url()}/report`);
  await page.waitForSelector('text=There is no report for this investigation.');

  await submit(page, base, `${DEAD}/`);
  await until(page, 'Failed');
  assert.match(await page.locator('body').innerText(), /the target server could not be reached[\s\S]*navigation_failed/);
  assert.equal(await page.getByRole('link', { name: 'View Analysis Report' }).count(), 0, 'a proxy error page was reported as a result');
  await shot(page, '08-failed', false);

  await page.goto(`${base}/jobs/00000000-0000-0000-0000-000000000000`);
  await page.waitForSelector('text=This investigation could not be opened.');

  await page.goto(`${base}/setup`);
  await page.fill('#target-url', `${s.fixtures.site}/`);
  await s.stopServer();
  await page.getByRole('button', { name: 'Release Mon!' }).click();
  await page.waitForSelector('text=backend did not answer');
  assert.deepEqual(s.problems, []);
  await s.stop();
});

test('timeout and missing replay do not break the interface', { timeout: 200_000 }, async () => {
  const slow = await app({ jobTimeoutMs: 1_500 });
  await submit(slow.page, slow.base, `${slow.fixtures.site}/`);
  await until(slow.page, 'Timed out');
  await shot(slow.page, '09-timeout', false);
  assert.deepEqual(slow.problems, []);
  await slow.stop();

  const s = await app({ maxInteractions: 0 });
  await submit(s.page, s.base, `${s.fixtures.site}/`);
  await until(s.page, 'Report ready');
  await s.page.waitForSelector('text=No replay for this investigation');
  assert.equal(await s.page.locator('[aria-label="Investigation replay"] .vp img.capture').count(), 0);
  await shot(s.page, '10-no-replay', false);
  await s.page.getByRole('link', { name: 'View Analysis Report' }).click();
  await s.page.getByRole('button', { name: 'Show the full report' }).click();
  await s.page.waitForSelector('text=No replay was recorded');
  assert.deepEqual(s.problems, []);
  await s.stop();
});
