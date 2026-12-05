// CONTROLLED: when a live run fails, the recorded real run is offered and is unmistakably labelled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { DEMO_ROOT, loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

test('live failure → recorded real run with notice, report and replay', { timeout: 120_000 }, async () => {
  const dead = await new Promise<string>((done) => { const p = createServer().listen(0, '127.0.0.1', () => { const { port } = p.address() as AddressInfo; p.close(() => done(`http://127.0.0.1:${port}`)); }); });
  const dataDir = await mkdtemp(join(tmpdir(), 'demonstra-recorded-'));
  const packDir = await mkdtemp(join(tmpdir(), 'demonstra-packs-'));
  await cp(join(DEMO_ROOT, 'demo-pack', 'controlled-fixture'), join(packDir, 'controlled-fixture'), { recursive: true });
  const realPack = join(packDir, 'real-labelled-fixture');
  await cp(join(DEMO_ROOT, 'demo-pack', 'controlled-fixture'), realPack, { recursive: true });
  const realId = randomUUID();
  const metaPath = join(realPack, 'meta.json');
  const meta = JSON.parse(await readFile(metaPath, 'utf8'));
  meta.id = realId; meta.source = { kind: 'recorded_real', capturedAt: new Date().toISOString() };
  await writeFile(metaPath, JSON.stringify(meta));
  for (const file of ['report.json', 'events.json', 'replay/replay.json']) {
    const path = join(realPack, file);
    const value = JSON.parse(await readFile(path, 'utf8'));
    if (Array.isArray(value)) for (const event of value) event.job_id = realId;
    else value.job_id = realId;
    await writeFile(path, JSON.stringify(value));
  }
  const server = buildServer(loadConfig({ dataDir, demoPackDir: packDir, testAllowOrigins: [dead] }));
  const base = await server.app.listen({ host: '127.0.0.1', port: 0 });
  const kinds = server.store.recorded().map((j) => j.source!.kind).sort();
  assert.deepEqual(kinds, ['recorded_controlled', 'recorded_real']);
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${base}/setup`);
    await page.fill('#target-url', `${dead}/`);
    await page.getByRole('button', { name: 'Release Mon!' }).click();
    await page.getByRole('link', { name: 'Open a recorded earlier run' }).click();
    await page.getByTestId('recorded-notice').waitFor();
    assert.match(await page.getByTestId('recorded-notice').innerText(), /Recorded real run[\s\S]*not a live analysis/i);
    await page.waitForSelector('.vp img.capture');
    await page.getByRole('link', { name: 'View Analysis Report' }).click();
    await page.getByRole('button', { name: 'Show the full report' }).click().catch(() => {});
    await page.waitForSelector('#coverage');
    assert.match(await page.getByTestId('recorded-notice').innerText(), /not a live analysis/);
    const controlled = server.store.recorded().find((j) => j.source!.kind === 'recorded_controlled')!;
    await page.goto(`${base}/jobs/${controlled.id}/report`);
    await page.getByTestId('recorded-notice').waitFor();
    assert.match(await page.getByTestId('recorded-notice').innerText(), /Controlled demo[\s\S]*not a real dApp/i);
  } finally { await browser.close(); await server.app.close(); await rm(dataDir, { recursive: true, force: true }); await rm(packDir, { recursive: true, force: true }); }
});
