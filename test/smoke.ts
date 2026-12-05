// REAL-WORLD smoke test (live website and public RPC). Usage: npm run smoke -- <url> [chainId] [contractAddress]
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';

const [url = 'https://app.uniswap.org/swap', chainId, contract] = process.argv.slice(2);
const dataDir = process.env.SMOKE_KEEP_DIR ?? await mkdtemp(join(tmpdir(), 'demonstra-smoke-'));
const { app, store } = buildServer(loadConfig({ dataDir, port: 0 }));
const base = await app.listen({ host: '127.0.0.1', port: 0 });
const created = await fetch(`${base}/api/v1/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ url, ...(chainId ? { chainId: Number(chainId) } : {}), ...(contract ? { contractAddresses: [contract] } : {}) }) });
const job = await created.json() as any;
if (!created.ok) { console.log(JSON.stringify(job)); process.exitCode = 1; }
else {
  const started = Date.now();
  await (await fetch(`${base}/api/v1/jobs/${job.id}/events`)).text();
  const finished = store.get(job.id)!;
  console.log(JSON.stringify({ status: finished.status, error: finished.error, seconds: Math.round((Date.now() - started) / 1000) }));
  if (finished.status === 'completed') {
    const r = await (await fetch(`${base}/api/v1/jobs/${job.id}/report`)).json() as any;
    console.log(JSON.stringify({
      target: r.target, quality: r.analysis_quality,
      measured: [...r.web3.metrics, ...r.monad.metrics].filter((m: any) => m.status !== 'UNKNOWN').map((m: any) => `${m.metric_id}:${m.status}`),
      unknown: r.unknown_gaps.length, chain: r.chain_verification, contracts: r.contracts,
      recommendations: r.recommendations.map((x: any) => `${x.metric_id}/${x.origin}`),
      exploration: r.exploration, observation: r.observation, safety: r.safety, replay: r.replay, warnings: r.limitations.slice(5),
    }));
  } else process.exitCode = 1;
}
await app.close();
if (!process.env.SMOKE_KEEP_DIR) await rm(dataDir, { recursive: true, force: true });
