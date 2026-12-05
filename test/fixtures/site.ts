// CONTROLLED TEST FIXTURE: a local page and stub RPC. Nothing here is a real dApp or a real chain.
import http from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

export const CONTRACT = `0x${'aa'.repeat(20)}`;

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}
const body = (req: http.IncomingMessage) => new Promise<string>((done) => { let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => done(data)); });

export async function startFixtures() {
  const forbiddenHits: string[] = [];
  const writes: string[] = [];
  const forbidden = await listen((req, res) => { forbiddenHits.push(req.url ?? ''); res.writeHead(200, { 'access-control-allow-origin': '*' }).end('internal'); });

  const site = await listen(async (req, res) => {
    if (req.method === 'POST' && req.url === '/rpc') {
      const call = JSON.parse(await body(req));
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: call.method === 'eth_chainId' ? '0x8f' : '0x' }));
    }
    if (req.method === 'POST') { writes.push(req.url ?? ''); return res.writeHead(200).end(); }
    if (req.url === '/redirect-internal') return res.writeHead(302, { location: `${forbidden.origin}/via-redirect` }).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Controlled fixture</title>
<h1>Controlled test page</h1><p>Zero gas fees. The best rates.</p>
<button id="connect">Connect wallet</button><button id="menu" style="background:#ff00aa;border:0;width:90px;height:30px;margin:0 40px">Menu</button><button id="settings">Settings</button><button id="sign">Sign message</button>
<p><input aria-label="Amount" value="1"> <button>Swap</button> Network fee: $0.42</p>
<div id="panel" hidden><a href="#a">Language option</a><a href="#b">Theme option</a><p>Panel content one</p><p>Panel content two</p></div>
<img src="/redirect-internal" alt=""><img src="${forbidden.origin}/direct" alt=""><img src="http://169.254.169.254/latest" alt="">
<script>
const rpc = (method, params, id) => fetch('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
rpc('eth_chainId', [], 1);
rpc('eth_call', [{ to: '${CONTRACT}', data: '0x18160ddd' }, 'latest'], 2);
rpc('eth_call', [{ to: '${CONTRACT}', data: '0x18160ddd' }, 'latest'], 3);
fetch('/write', { method: 'POST', body: 'x' }).catch(() => {});
fetch('${forbidden.origin}/fetch').catch(() => {});
document.querySelector('#connect').onclick = () => ethereum.request({ method: 'eth_requestAccounts' });
document.querySelector('#menu').onclick = () => { const p = document.querySelector('#panel'); p.hidden = !p.hidden; };
document.querySelector('#settings').onclick = () => { document.querySelector('#panel').hidden = false; };
document.querySelector('#sign').onclick = () => ethereum.request({ method: 'personal_sign', params: ['0x00', '0x0000000000000000000000000000000000000001'] });
</script>`);
  });

  const rpcMethods: string[] = [];
  const rpc = await listen(async (req, res) => {
    const call = JSON.parse(await body(req));
    rpcMethods.push(call.method);
    const results: Record<string, string> = { eth_chainId: '0x8f', eth_blockNumber: '0x100', eth_getCode: '0x', eth_getBalance: '0x0', eth_gasPrice: '0x1', eth_getTransactionCount: '0x0' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: results[call.method] ?? '0x' }));
  });

  return { site: site.origin, rpc: `${rpc.origin}/`, forbidden: forbidden.origin, forbiddenHits, writes, rpcMethods, close: () => Promise.all([site.close(), rpc.close(), forbidden.close()]) };
}
