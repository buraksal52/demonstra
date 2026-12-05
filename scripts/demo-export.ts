// Saves one completed job as a labelled backup pack.
// Usage: node scripts/demo-export.ts <dataDir> <jobId> <packName> <real|controlled>
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStore } from '../src/jobs/store.ts';
import { DEMO_ROOT } from '../src/config.ts';

const [dataDir, jobId, name, kind] = process.argv.slice(2);
if (!dataDir || !jobId || !name || !/^[a-z0-9-]+$/.test(name) || (kind !== 'real' && kind !== 'controlled')) throw new Error('usage: demo-export.ts <dataDir> <jobId> <pack-name> <real|controlled>');
const store = createStore(dataDir, 500);
const job = store.get(jobId);
if (!job || job.status !== 'completed' || job.source) throw new Error('only a completed live job can be exported');
const out = join(DEMO_ROOT, 'demo-pack', name);
mkdirSync(out, { recursive: true });
cpSync(join(store.dir(jobId), 'report.json'), join(out, 'report.json'));
if (existsSync(join(store.dir(jobId), 'replay'))) cpSync(join(store.dir(jobId), 'replay'), join(out, 'replay'), { recursive: true });
writeFileSync(join(out, 'events.json'), `${JSON.stringify(store.events(jobId), null, 1)}\n`);
writeFileSync(join(out, 'meta.json'), `${JSON.stringify({ id: job.id, request: job.request, createdAt: job.createdAt, finishedAt: job.finishedAt, source: { kind: `recorded_${kind}`, capturedAt: job.finishedAt } }, null, 2)}\n`);
store.close();
console.log(out);
