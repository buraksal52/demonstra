// Authentication (HTTP Basic, behind TLS) and in-memory rate limiting for a single-operator deployment.
import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest();

export function checkBasic(header: string | undefined, user: string, password: string): boolean {
  const match = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header ?? '');
  if (!match) return false;
  return timingSafeEqual(digest(Buffer.from(match[1]!, 'base64').toString('utf8')), digest(`${user}:${password}`));
}

/** Fixed-window counter. `blocked` asks without counting; `hit` counts and reports whether the limit is exceeded. */
export function createLimiter(limit: number, windowMs: number, now: () => number = Date.now) {
  const windows = new Map<string, { start: number; count: number }>();
  const current = (key: string) => {
    let entry = windows.get(key);
    if (!entry || now() - entry.start >= windowMs) {
      if (windows.size >= 10_000) windows.clear();
      entry = { start: now(), count: 0 };
      windows.set(key, entry);
    }
    return entry;
  };
  return {
    hit(key: string): boolean { const entry = current(key); entry.count += 1; return entry.count > limit; },
    blocked(key: string): boolean { return current(key).count >= limit; },
    retryAfterSeconds(key: string): number { return Math.max(1, Math.ceil((current(key).start + windowMs - now()) / 1000)); },
  };
}
