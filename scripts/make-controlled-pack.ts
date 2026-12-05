// Records the CONTROLLED demo: the real pipeline against the local test page and stub RPC. Not a real dApp.
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEMO_ROOT, loadConfig } from '../src/config.ts';
import { buildServer } from '../src/server.ts';
import { startFixtures } from '../test/fixtures/site.ts';

const fixtures = await startFixtures();
const dataDir = await mkdtemp(join(tmpdir(), 'demonstra-pack-'));
const server = buildServer(loadConfig({ dataDir, demoPackDir: null, testAllowOrigins: [fixtures.site], testRpcEndpoint: fixtures.rpc, maxInteractions: 4 }));
const base = await server.app.listen({ host: '127.0.0.1', port: 0 });
const job = await (await fetch(`${base}/api/v1/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: `${fixtures.site}/`, applicationType: 'web3' }) })).json() as { id: string };
await (await fetch(`${base}/api/v1/jobs/${job.id}/events`)).text();
const status = server.store.get(job.id)!.status;
await server.app.close(); await fixtures.close();
if (status !== 'completed') throw new Error(`controlled run ${status}`);
execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(DEMO_ROOT, 'scripts', 'demo-export.ts'), dataDir, job.id, 'controlled-fixture', 'controlled'], { stdio: 'inherit' });
await rm(dataDir, { recursive: true, force: true });
console.log(job.id);
