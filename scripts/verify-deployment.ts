// Drives a RUNNING deployment through its UI with real sites.
// DEMO_URL=... DEMO_AUTH_PASSWORD=... node scripts/verify-deployment.ts <url> [applicationType] [chainId]
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const base = process.env.DEMO_URL ?? 'http://127.0.0.1:8787';
const credentials = { username: process.env.DEMO_AUTH_USER || 'demonstra', password: process.env.DEMO_AUTH_PASSWORD ?? '' };
const [url = 'https://example.com/', type = 'unknown', chainId] = process.argv.slice(2);
const shots = process.env.SHOTS_DIR, label = process.env.SHOT_LABEL ?? new URL(url).hostname.split('.').slice(-2)[0]!;
const browser = await chromium.launch({ chromiumSandbox: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, httpCredentials: credentials });
const started = Date.now();
try {
  await page.goto(`${base}/setup`);
  await page.fill('#target-url', url);
  await page.selectOption('select[name=applicationType]', type);
  if (chainId) await page.fill('input[name=chainId]', chainId);
  await page.getByRole('button', { name: 'Release Mon!' }).click();
  await page.waitForURL(/\/jobs\/[0-9a-f-]{36}$/);
  const id = page.url().split('/').pop()!;
  await page.waitForFunction(() => ['Report ready', 'Failed', 'Timed out'].includes(document.querySelector('[data-testid=job-status]')?.textContent ?? ''), null, { timeout: 300_000 });
  const outcome = await page.getByTestId('job-status').innerText();
  const summary: Record<string, unknown> = { id, url, outcome, seconds: Math.round((Date.now() - started) / 1000) };
  const report = await page.evaluate(async (job) => { const r = await fetch(`/api/v1/jobs/${job}/report`); return r.ok ? r.json() : (await fetch(`/api/v1/jobs/${job}`)).json(); }, id) as any;
  if (outcome === 'Report ready') {
    Object.assign(summary, { httpStatus: report.target.http_status, finalUrl: report.target.final_url, quality: report.analysis_quality.decision,
      measured: [...report.web3.metrics, ...report.monad.metrics].filter((m: any) => ['PASS', 'ISSUE', 'OBSERVATION'].includes(m.status)).map((m: any) => `${m.metric_id}:${m.status}`),
      findings: report.recommendations.map((r: any) => r.metric_id), interactions: report.exploration.interactions, replaySteps: report.replay.steps, observedChain: report.chain_verification.observed_chain_id });
    if (shots) {
      await mkdir(shots, { recursive: true });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(shots, `${label}-investigation.png`) , fullPage: true });
      await page.getByRole('link', { name: 'View Analysis Report' }).click();
      await page.getByRole('button', { name: 'Show the full report' }).click();
      await page.waitForSelector('#coverage');
      await page.screenshot({ path: join(shots, `${label}-report.png`), fullPage: true });
    }
  } else summary.error = report.error;
  console.log(JSON.stringify(summary));
} finally { await browser.close(); }
