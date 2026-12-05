// Deterministic ABI decoding of Multicall3 calldata, so that the contracts actually called become visible.
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';

// selector → [signature, index of the head word holding the array offset, index of the bytes-offset word inside a tuple]
const SELECTORS = {
  '0x82ad56cb': ['aggregate3', 0, 2],
  '0x174dea71': ['aggregate3Value', 0, 3],
  '0x252dba42': ['aggregate', 0, 1],
  '0xc3077fa9': ['blockAndAggregate', 0, 1],
  '0xbce38bd7': ['tryAggregate', 1, 1],
  '0x399542e9': ['tryBlockAndAggregate', 1, 1]
};
const MAX_CALLS = 200;

export function decodeMulticall(data, depth = 0) {
  const hex = String(data || '').toLowerCase();
  const spec = SELECTORS[hex.slice(0, 10)];
  if (!spec || depth > 2) return null;
  const body = hex.slice(10);
  if (body.length % 64 !== 0 || !/^[0-9a-f]*$/.test(body)) return null;
  const word = (byte) => { const w = body.slice(byte * 2, byte * 2 + 64); return w.length === 64 ? w : null; };
  const number = (byte) => { const w = word(byte); if (!w || !/^0{48}/.test(w)) return null; return Number.parseInt(w.slice(48), 16); };
  const [signature, headWord, bytesWord] = spec;
  const array = number(headWord * 32);
  const length = array === null ? null : number(array);
  if (length === null || length > MAX_CALLS) return null;
  const base = array + 32;
  const calls = [];
  for (let i = 0; i < length; i += 1) {
    const offset = number(base + i * 32);
    if (offset === null) return null;
    const tuple = base + offset;
    const target = word(tuple);
    const bytesOffset = number(tuple + bytesWord * 32);
    if (!target || !/^0{24}/.test(target) || bytesOffset === null) return null;
    const size = number(tuple + bytesOffset);
    if (size === null) return null;
    const start = (tuple + bytesOffset + 32) * 2;
    const callData = body.slice(start, start + size * 2);
    if (callData.length !== size * 2) return null;
    calls.push({ target: `0x${target.slice(24)}`, data: `0x${callData}`, via: signature });
  }
  const nested = calls.flatMap((c) => (c.target === MULTICALL3 ? decodeMulticall(c.data, depth + 1) || [] : []));
  return [...calls, ...nested];
}
