import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

const blocked4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked4.addSubnet(net, bits, 'ipv4');
blocked4.addAddress('168.63.129.16', 'ipv4'); // cloud platform endpoint

// IPv6 is allow-listed: global unicast only, minus tunnelling and documentation ranges.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const special6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) special6.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked4.check(address, 'ipv4');
  if (family === 6) return !address.includes('%') && global6.check(address, 'ipv6') && !special6.check(address, 'ipv6');
  return false;
}

export class BlockedTargetError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export type Resolver = (host: string) => Promise<string[]>;
export const systemResolver: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((row) => row.address);

export interface GuardOptions { allowOrigins?: string[]; resolver?: Resolver }

/** Resolves a destination and returns the single address to connect to; every resolved address must be public. */
export async function resolveDestination(protocol: 'http:' | 'https:', hostname: string, port: number, options: GuardOptions = {}): Promise<string> {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const origin = new URL(`${protocol}//${isIP(host) === 6 ? `[${host}]` : host}:${port}`).origin;
  const exempt = (options.allowOrigins ?? []).includes(origin);
  if (!exempt && port !== (protocol === 'https:' ? 443 : 80)) throw new BlockedTargetError('port_not_allowed', 'only default web ports are allowed');
  let addresses: string[];
  try { addresses = isIP(host) ? [host] : await (options.resolver ?? systemResolver)(host); }
  catch { throw new BlockedTargetError('dns_failed', 'the host name could not be resolved'); }
  if (!addresses.length) throw new BlockedTargetError('dns_failed', 'the host name could not be resolved');
  if (!exempt && !addresses.every(isPublicAddress)) throw new BlockedTargetError('non_public_address', 'the destination is not a public address');
  return addresses[0]!;
}

export async function validateTargetUrl(raw: string, options: GuardOptions = {}): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new BlockedTargetError('invalid_url', 'the URL is not valid'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BlockedTargetError('scheme_not_allowed', 'only http and https are allowed');
  if (url.username || url.password) throw new BlockedTargetError('credentials_not_allowed', 'credentials in the URL are not allowed');
  await resolveDestination(url.protocol, url.hostname, Number(url.port || (url.protocol === 'https:' ? 443 : 80)), options);
  return url;
}
