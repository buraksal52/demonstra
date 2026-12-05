// Replay artifact builder (with truthful provenance and the
// before-action screenshot, because the target box belongs to the page state before the click).
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReplayArtifact, ReplayStep } from '../contract.ts';

export interface ActionRecord { label: string; outcome: string; rect: { x: number; y: number; w: number; h: number } | null; before: string | null; state_before: string | null; state_after: string | null }

export async function buildReplay(jobId: string, records: ActionRecord[], jobDir: string, viewport: { width: number; height: number }, dpr: number): Promise<ReplayArtifact> {
  const out = join(jobDir, 'replay');
  await mkdir(out, { recursive: true });
  const steps: ReplayStep[] = [];
  for (const record of records) {
    const r = record.rect;
    if (!r || !record.before || ![r.x, r.y, r.w, r.h].every(Number.isFinite)) continue;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    if (r.w <= 0 || r.h <= 0 || cx < 0 || cy < 0 || cx > viewport.width || cy > viewport.height) continue;
    const bytes = await readFile(record.before).catch(() => null);
    if (!bytes) continue;
    const order = steps.length + 1;
    const image = `step-${String(order).padStart(3, '0')}.png`;
    await copyFile(record.before, join(out, image));
    steps.push({ order, label: record.label, outcome: record.outcome, image, sha256: createHash('sha256').update(bytes).digest('hex'), bbox: r,
      normalized_bbox: { x: r.x / viewport.width, y: r.y / viewport.height, w: r.w / viewport.width, h: r.h / viewport.height },
      state_before: record.state_before, state_after: record.state_after });
  }
  const artifact: ReplayArtifact = { schema_version: 'demonstra.replay.v1', job_id: jobId, recorded_not_live: true, viewport, device_scale_factor: dpr, steps };
  await writeFile(join(out, 'replay.json'), JSON.stringify(artifact, null, 2));
  return artifact;
}
