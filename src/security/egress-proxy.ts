// Forward proxy for the browser. It resolves names itself and connects to the validated address,
// so redirects, subresources and DNS rebinding are all subject to the same address rules.
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import type { Duplex } from 'node:stream';
import { resolveDestination, type GuardOptions } from './address.ts';

export interface EgressProxy { url: string; stats: { allowed: number; blocked: number; blocked_hosts: string[] }; close(): Promise<void> }

export async function startEgressProxy(options: GuardOptions & { maxBytes?: number } = {}): Promise<EgressProxy> {
  const stats = { allowed: 0, blocked: 0, blocked_hosts: [] as string[] };
  const sockets = new Set<Duplex>();
  const maxBytes = options.maxBytes ?? 300 * 1024 * 1024;
  let received = 0;
  const count = (chunk: Buffer) => { received += chunk.length; if (received > maxBytes) for (const socket of sockets) socket.destroy(); };
  const deny = (host: string) => { stats.blocked += 1; if (stats.blocked_hosts.length < 20 && !stats.blocked_hosts.includes(host)) stats.blocked_hosts.push(host); };
  const track = (socket: Duplex) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => socket.destroy()); };

  const server = http.createServer(async (req, res) => {
    let url: URL;
    try { url = new URL(req.url ?? ''); } catch { res.writeHead(400).end(); return; }
    if (url.protocol !== 'http:') { res.writeHead(400).end(); return; }
    const port = Number(url.port || 80);
    let address: string;
    try { address = await resolveDestination('http:', url.hostname, port, options); }
    catch { deny(url.host); res.writeHead(403).end('blocked destination'); return; }
    stats.allowed += 1;
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: url.host };
    delete headers['proxy-connection']; delete headers['proxy-authorization'];
    const upstream = http.request({ host: address, port, method: req.method, path: url.pathname + url.search, headers, timeout: 30_000 }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.on('data', count);
      answer.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'x-demonstra-proxy-error': 'upstream' }); res.end(); });
    req.pipe(upstream);
  });

  server.on('connection', track);
  server.on('connect', async (req, client: Duplex, head: Buffer) => {
    track(client);
    const match = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? '');
    if (!match) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const [, host, port] = match as unknown as [string, string, string];
    let address: string;
    try { address = await resolveDestination('https:', host, Number(port), options); }
    catch { deny(`${host}:${port}`); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    stats.allowed += 1;
    const upstream = net.connect(Number(port), address, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.on('data', count);
      upstream.pipe(client); client.pipe(upstream);
    });
    track(upstream);
    upstream.on('close', () => client.destroy()); client.on('close', () => upstream.destroy());
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    stats,
    close: () => new Promise<void>((done) => { for (const socket of sockets) socket.destroy(); server.close(() => done()); }),
  };
}
