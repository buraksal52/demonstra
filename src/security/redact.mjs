// The one place where RPC credentials are removed from anything Demonstra writes or serves.
// Analysis runs on raw values in memory; this is applied at the output boundaries.
const URL_RE = /\b(?:https?|wss?):\/\/[^\s"'<>`|\\{}]+/gi;
const PARAM_RE = /\b(api[_-]?key|apikey|access[_-]?token|token|secret|client[_-]?secret)=(?!:key)([^&\s"'|]+)/gi;
const PUBLIC_HEX = /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const KEY_PREFIX = /^(v[1-9]|rpc|key|apikey|api-key)$/i;
const PATH_KEYS = new Set(['request_path']);
const MASK = ':key';

const isSecretSegment = (segment, previous) => segment !== MASK && !PUBLIC_HEX.test(segment) && /^[A-Za-z0-9_.~%=-]+$/.test(segment)
  && (segment.length >= 16 || (segment.length >= 8 && KEY_PREFIX.test(previous || '') && /\d/.test(segment)));

function maskPath(path, found) {
  let previous = '';
  return path.split(/([/:])/).map((part) => {
    if (part === '/' || part === ':' || !part) return part;
    const secret = isSecretSegment(part, previous);
    previous = part;
    if (!secret) return part;
    found?.add(part);
    return MASK;
  }).join('');
}

function maskUrl(url, found) {
  const match = /^([a-z]+:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(url);
  if (!match) return url;
  const [, scheme, authority, path = '', query = ''] = match;
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  // Keys already masked read ":key"; splitting on ":" must not mask them twice.
  const safePath = maskPath(path.replaceAll('/:key', '/\u0000'), found).replaceAll('\u0000', MASK);
  const safeQuery = query.replace(/=([^&]*)/g, (_, value) => { if (value.length >= 8 && value !== MASK) found?.add(value); return value ? `=${MASK}` : '='; });
  return `${scheme}${host}${safePath}${safeQuery}`;
}

function maskText(text, secrets) {
  let out = text.replace(URL_RE, (url) => maskUrl(url)).replace(PARAM_RE, (_, name) => `${name}=${MASK}`);
  for (const secret of secrets) out = out.split(secret).join(MASK);
  return out;
}

/** Secrets visible in any URL or request path inside `value`, so that bare copies of them are removed too. */
export function collectSecrets(value, found = new Set(), seen = new Set()) {
  if (typeof value === 'string') { for (const url of value.match(URL_RE) || []) maskUrl(url, found); return found; }
  if (!value || typeof value !== 'object' || seen.has(value)) return found;
  seen.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (PATH_KEYS.has(key) && typeof item === 'string') maskPath(item, found);
    collectSecrets(key, found, seen);
    collectSecrets(item, found, seen);
  }
  return found;
}

/** A redacted deep copy. `known` adds secrets learned from data that is not part of `value`. */
export function redact(value, known = []) {
  const secrets = [...new Set([...known, ...collectSecrets(value)])].filter((s) => s.length >= 8).sort((a, b) => b.length - a.length);
  const walk = (item, key) => {
    if (typeof item === 'string') return maskText(PATH_KEYS.has(key) ? maskPath(item) : item, secrets);
    if (Array.isArray(item)) return item.map((entry) => walk(entry));
    if (item instanceof Error) return maskText(String(item.stack || item.message), secrets);
    if (!item || typeof item !== 'object') return item;
    return Object.fromEntries(Object.entries(item).map(([name, entry]) => [maskText(name, secrets), walk(entry, name)]));
  };
  return walk(value);
}
