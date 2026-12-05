// REAL-WORLD product flow through the UI (live website, public RPC).
// Usage: npm run smoke:ui -- <url> [applicationType] [chainId] [contractAddress]
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

const [url = 'https://example.com/', type = 'unknown', chainId, contract] = process.argv.slice(2);
const shots = process.env.SHOTS_DIR, name = new URL(url).hostname.split('.').slice(-2)[0]!;
const dataDir = await mkdtemp(join(tmpdir(), 'demonstra-ui-real-'));
const { app, store } = buildServer(loadConfig({ dataDir }));
const base = await app.listen({ host: '127.0.0.1', port: 0 });
const browser = await chromium.launch({ chromiumSandbox: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const problems: string[] = [];
page.on('pageerror', (e) => problems.push(e.message));
const shot = async (label: string, fullPage = true) => { if (shots) { await mkdir(shots, { recursive: true }); await page.screenshot({ path: join(shots, `real-${name}-${label}.png`), fullPage }); } };
try {
  await page.goto(base);
  await page.getByRole('link', { name: 'Deploy Mon →' }).first().click();
  await page.fill('#target-url', url);
  await page.selectOption('select[name=applicationType]', type);
  if (chainId) await page.fill('input[name=chainId]', chainId);
  if (contract) await page.fill('textarea[name=contractAddresses]', contract);
  await page.getByRole('button', { name: 'Release Mon!' }).click();
  await page.waitForURL(/\/jobs\/[0-9a-f-]{36}$/);
  const id = page.url().split('/').pop()!;
  await page.waitForSelector('.tl.now');
  await shot('running', false);
  await page.waitForFunction(() => ['Report ready', 'Failed', 'Timed out'].includes(document.querySelector('[data-testid=job-status]')?.textContent ?? ''), null, { timeout: 260_000 });
  const outcome = await page.getByTestId('job-status').innerText();
  console.log(JSON.stringify({ url, outcome, error: store.get(id)!.error }));
  if (outcome === 'Report ready') {
    await page.waitForTimeout(1500);
    const steps = await page.locator('text=/STEP \\d+ \\/ \\d+/').first().innerText().catch(() => 'no replay');
    if (await page.getByRole('button', { name: 'Pause replay' }).count()) await page.getByRole('button', { name: 'Pause replay' }).click();
    await page.waitForTimeout(1200);
    await shot('replay');
    await page.getByRole('link', { name: 'View Analysis Report' }).click();
    await page.waitForSelector('#coverage');
    await shot('report');
    const rows = await page.locator('[data-testid^=metric-]').evaluateAll((nodes) => nodes.map((n) => `${n.getAttribute('data-testid')!.slice(7)}:${n.querySelector('.badge')!.textContent}`).filter((x) => !x.endsWith(':Unknown') && !x.endsWith(':Not applicable')));
    console.log(JSON.stringify({ steps, quality: await page.getByTestId('quality').innerText(), score: await page.getByTestId('score').innerText(), measured: rows,
      contracts: await page.locator('#contracts tbody tr').allInnerTexts(), sameJob: page.url().includes(id) }));
  }
  console.log(JSON.stringify({ pageErrors: problems }));
} finally { await browser.close(); await app.close(); await rm(dataDir, { recursive: true, force: true }); }
