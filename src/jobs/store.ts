import { DatabaseSync } from 'node:sqlite';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redact } from '../security/redact.mjs';
import { EVENT_SCHEMA, TERMINAL, type EventType, type Job, type JobError, type JobEvent, type JobRequest, type JobStatus, type Stage } from '../contract.ts';

export function createStore(dataDir: string, maxStoredJobs: number) {
  mkdirSync(join(dataDir, 'jobs'), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, 'demonstra.sqlite'));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, stage TEXT, request TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, error TEXT);
    CREATE TABLE IF NOT EXISTS events (job_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (job_id, seq));`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = 'source'").get()) db.exec('ALTER TABLE jobs ADD COLUMN source TEXT');
  const toJob = (row: any): Job => ({ id: row.id, status: row.status, stage: row.stage, request: JSON.parse(row.request), createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at, error: row.error ? JSON.parse(row.error) : null, source: row.source ? JSON.parse(row.source) : null });
  const now = () => new Date().toISOString();
  const dir = (id: string) => join(dataDir, 'jobs', id);

  const store = {
    dir,
    get(id: string): Job | null { const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id); return row ? toJob(row) : null; },
    list(limit = 20): Job[] { return db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit).map(toJob); },
    recorded(): Job[] { return db.prepare('SELECT * FROM jobs WHERE source IS NOT NULL ORDER BY created_at DESC').all().map(toJob); },
    healthy(): boolean { return Boolean(db.prepare('SELECT 1 AS ok').get()); },
    /** Imports packs written by scripts/demo-export.ts. Existing ids are left alone. */
    importPacks(packDir: string): number {
      let imported = 0;
      for (const entry of readdirSync(packDir, { withFileTypes: true })) {
        const root = join(packDir, entry.name);
        if (!entry.isDirectory() || !existsSync(join(root, 'meta.json'))) continue;
        const meta = JSON.parse(readFileSync(join(root, 'meta.json'), 'utf8'));
        const kind = meta.source?.kind;
        if (!/^[0-9a-f-]{36}$/.test(meta.id) || (kind !== 'recorded_real' && kind !== 'recorded_controlled')) throw new Error(`invalid demo pack: ${entry.name}`);
        if (this.get(meta.id)) continue;
        mkdirSync(dir(meta.id), { recursive: true, mode: 0o700 });
        cpSync(join(root, 'report.json'), join(dir(meta.id), 'report.json'));
        if (existsSync(join(root, 'replay'))) cpSync(join(root, 'replay'), join(dir(meta.id), 'replay'), { recursive: true });
        for (const event of JSON.parse(readFileSync(join(root, 'events.json'), 'utf8'))) db.prepare('INSERT INTO events (job_id, seq, body) VALUES (?, ?, ?)').run(meta.id, event.seq, JSON.stringify(event));
        db.prepare("INSERT INTO jobs (id, status, stage, request, created_at, started_at, finished_at, source) VALUES (?, 'completed', 'reporting', ?, ?, ?, ?, ?)")
          .run(meta.id, JSON.stringify(meta.request), meta.createdAt, meta.createdAt, meta.finishedAt, JSON.stringify(meta.source));
        imported += 1;
      }
      return imported;
    },
    create(request: JobRequest): Job {
      const id = randomUUID();
      db.prepare("INSERT INTO jobs (id, status, request, created_at) VALUES (?, 'queued', ?, ?)").run(id, JSON.stringify(request), now());
      mkdirSync(dir(id), { recursive: true, mode: 0o700 });
      this.prune();
      return this.get(id)!;
    },
    setRunning(id: string) { db.prepare("UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?").run(now(), id); },
    setStage(id: string, stage: Stage) { db.prepare('UPDATE jobs SET stage = ? WHERE id = ?').run(stage, id); },
    finish(id: string, status: JobStatus, error: JobError | null = null) { db.prepare('UPDATE jobs SET status = ?, finished_at = ?, error = ? WHERE id = ?').run(status, now(), error ? JSON.stringify(redact(error)) : null, id); },
    addEvent(id: string, type: EventType, payload: Record<string, unknown>): JobEvent {
      const seq = Number((db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM events WHERE job_id = ?').get(id) as any).next);
      const event: JobEvent = { schema_version: EVENT_SCHEMA, job_id: id, seq, timestamp_ms: Date.now(), type, payload: redact(payload) };
      db.prepare('INSERT INTO events (job_id, seq, body) VALUES (?, ?, ?)').run(id, seq, JSON.stringify(event));
      return event;
    },
    events(id: string, after = 0): JobEvent[] { return db.prepare('SELECT body FROM events WHERE job_id = ? AND seq > ? ORDER BY seq LIMIT 2000').all(id, after).map((row: any) => JSON.parse(row.body)); },
    /** Jobs left over from a previous process cannot be resumed. */
    recover() { db.prepare("UPDATE jobs SET status = 'failed', finished_at = ?, error = ? WHERE status IN ('queued', 'running')").run(now(), JSON.stringify({ code: 'server_restarted', message: 'the server restarted before the job finished' })); },
    prune() {
      const old = db.prepare('SELECT id, status FROM jobs WHERE source IS NULL ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?').all(maxStoredJobs) as any[];
      for (const row of old.filter((r) => TERMINAL.has(r.status))) {
        db.prepare('DELETE FROM events WHERE job_id = ?').run(row.id);
        db.prepare('DELETE FROM jobs WHERE id = ?').run(row.id);
        rmSync(dir(row.id), { recursive: true, force: true });
      }
    },
    close() { db.close(); },
  };
  return store;
}
export type Store = ReturnType<typeof createStore>;
