// Serves the built frontend from the same loopback origin as the API.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function serveWeb(app: FastifyInstance, webDir: string): void {
  const root = resolve(webDir);
  app.get('/*', async (request, reply) => {
    let path: string;
    try { path = decodeURIComponent(request.url.split('?')[0]!); } catch { return reply.code(400).send(); }
    if (path.startsWith('/api')) return reply.code(404).send({ error: { code: 'not_found', message: 'no such endpoint' } });
    let file = resolve(root, `.${path}`);
    const isFile = file.startsWith(root + sep) && existsSync(file) && statSync(file).isFile();
    if (!isFile) {
      if (extname(path)) return reply.code(404).send({ error: { code: 'not_found', message: 'no such file' } });
      file = join(root, 'index.html'); // client-side routes
    }
    return reply.header('content-security-policy', CSP).type(TYPES[extname(file)] ?? 'application/octet-stream').send(createReadStream(file));
  });
}
