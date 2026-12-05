import { createHash } from 'node:crypto';

const VOLATILE = new Set(['captured_at_ms', 'timestamp_ms', 'run_id', 'evidence_id']);
export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).filter((k) => !VOLATILE.has(k)).sort().map((k) => [k, canonicalize(value[k])]));
  return value;
}
export function canonicalJson(value) { return JSON.stringify(canonicalize(value)); }
export function hash(value) { return createHash('sha256').update(canonicalJson(value)).digest('hex'); }
