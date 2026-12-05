// One JSON line per event on stdout. Never pass credentials, headers or full target URLs.
import { redact } from './security/redact.mjs';

export type Log = (event: string, fields?: Record<string, unknown>) => void;
export const jsonLog: Log = (event, fields = {}) => { process.stdout.write(`${JSON.stringify(redact({ time: new Date().toISOString(), event, ...fields }))}\n`); };
export const silent: Log = () => {};
