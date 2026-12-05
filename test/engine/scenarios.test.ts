import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { loadModules } from '../../src/modules.ts';
import { mapModules } from '../../src/engine/modules.mjs';
import { delayedFeedbackScenario, rejectionScenario, wrongNetworkScenario } from '../../src/pipeline/run.ts';
import { createObserver, WALLET_TIMELINE_SCRIPT } from '../../src/pipeline/observer.ts';

const mods = await loadModules();

async function fixture(html: string) {
  let rpcRequests = 0;
  const server = createServer((request, response) => {
    if (request.url === '/rpc' && request.method === 'POST') {
      rpcRequests += 1;
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        const call = JSON.parse(body);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result: '0x1' }));
      });
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture server did not bind');
  return { server, url: `http://127.0.0.1:${address.port}/`, rpcRequests: () => rpcRequests };
}

const walletFixture = (afterConnect: string) => `<!doctype html><html lang="en"><body>
  <button id="connect">Connect Wallet</button><div id="chooser"></div><div role="status" id="status"></div>
  <script>
    document.querySelector('#connect').onclick = () => {
      document.querySelector('#chooser').innerHTML = '<div role="dialog"><button id="wallet">Demonstra Synthetic Wallet</button></div>';
      document.querySelector('#wallet').onclick = async () => { ${afterConnect} };
    };
  </script>
</body></html>`;

test('isolated 4001 rejection records visible error and recovery without signing', { timeout: 30_000 }, async () => {
  const site = await fixture(walletFixture("try { await ethereum.request({method:'eth_requestAccounts'}); } catch (error) { document.querySelector('#status').innerText = 'Error: User rejected. Try again'; document.querySelector('#chooser').innerHTML += '<button>Try again</button>'; }"));
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const result = await rejectionScenario(browser, new URL(site.url), mods);
    assert.equal(result.attempted, true, `${JSON.stringify(result)}; server_rpc=${site.rpcRequests()}`);
    assert.equal(result.fresh_context, true);
    assert.equal(result.injected_scenario, true);
    assert.equal(result.fault, 'synthetic_wallet_4001');
    assert.equal(result.error_seen, true);
    assert.equal(result.recovery_available, true);
  } finally { await browser.close(); await new Promise<void>((resolve) => site.server.close(() => resolve())); }
});

const waitingPage = (onClick: string) => `<!doctype html><html lang="en"><body><button id="connect">Connect Wallet</button><div id="out">idle</div><script>
  const rpc = (method, id) => fetch('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params: [] }) });
  rpc('eth_chainId', 1);
  document.querySelector('#connect').onclick = () => { ${onClick} };
</script></body></html>`;

async function waitingRun(html: string) {
  const site = await fixture(html);
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const scenario: any = await delayedFeedbackScenario(browser, new URL(site.url), mods);
    return { scenario, status: mapModules({ observation: { scenarios: { waiting_feedback: scenario } } }).web2_readiness.checks.find((c: any) => c.id === 'WR-07')!.status };
  } finally { await browser.close(); site.server.closeAllConnections(); await new Promise<void>((resolve) => site.server.close(() => resolve())); }
}

test('WR-07: feedback that appears after the click is measured over the whole delay', { timeout: 40_000 }, async () => {
  const { scenario, status } = await waitingRun(waitingPage("out.textContent = 'Loading balance…'; rpc('eth_getBalance', 2).then(() => { out.textContent = 'Done'; });"));
  assert.equal(scenario.user_action, 'click', JSON.stringify(scenario));
  assert.equal(scenario.trigger_method, 'eth_getBalance', 'the page-load read is not the delayed one');
  assert.ok(scenario.observed_ms >= 4_000);
  assert.equal(status, 'PASS');
});

test('WR-07: a click that waits silently is an issue', { timeout: 40_000 }, async () => {
  const { status, scenario } = await waitingRun(waitingPage("rpc('eth_getBalance', 2).then(() => { out.textContent = 'Balance shown'; });"));
  assert.equal(status, 'ISSUE', JSON.stringify(scenario));
});

test('WR-07: a page-load request and unrelated loading text are never judged', { timeout: 40_000 }, async () => {
  const { status, scenario } = await waitingRun(waitingPage('').replace('<div id="out">idle</div>', '<div id="out" role="status">Loading news…</div>'));
  assert.equal(scenario.attempted, false, JSON.stringify(scenario));
  assert.equal(status, 'UNKNOWN');
});

test('WR-07: an error toast bar and an unrelated disabled button are not waiting feedback', { timeout: 40_000 }, async () => {
  const { status, scenario } = await waitingRun(waitingPage("document.body.insertAdjacentHTML('beforeend', '<div class=Toastify><div role=progressbar style=height:4px;width:50px></div></div><button disabled>Confirm</button>'); rpc('eth_getBalance', 2).then(() => { out.textContent = 'Balance shown'; });"));
  assert.equal(scenario.feedback_visible, false, JSON.stringify(scenario));
  assert.equal(status, 'ISSUE');
});

test('wrong-network evaluation uses a separate synthetic wallet context and observed chain', { timeout: 30_000 }, async () => {
  const site = await fixture(walletFixture("try { await ethereum.request({method:'eth_requestAccounts'}); await ethereum.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x8f'}]}); document.querySelector('#status').innerText='Network switched'; } catch (error) { document.querySelector('#status').innerText=error.message; }"));
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const result = await wrongNetworkScenario(browser, new URL(site.url), mods, 143);
    assert.equal(result.attempted, true);
    assert.equal(result.fresh_context, true);
    assert.equal(result.expected_chain_id, 143);
    assert.equal(result.wallet_chain_id, 1);
    assert.equal(result.status, 'PASS');
  } finally { await browser.close(); await new Promise<void>((resolve) => site.server.close(() => resolve())); }
});

test('signing requests are rejected and reported with a hash, not raw payload', { timeout: 30_000 }, async () => {
  const site = await fixture(`<!doctype html><html lang="en"><body><button id="sign">Request signature</button><div role="status"></div><script>
    document.querySelector('#sign').onclick = async () => { try { await ethereum.request({method:'personal_sign',params:['hello secret','0x1111111111111111111111111111111111111111']}); } catch (error) { document.querySelector('[role=status]').innerText='Signature request rejected'; } };
  </script></body></html>`);
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const config = { ...mods.providerConfig(), readOnlyRpcEndpoint: null };
    await context.addInitScript(mods.fakeWalletInitScript(config), config);
    await context.addInitScript(WALLET_TIMELINE_SCRIPT);
    const page = await context.newPage();
    await page.goto(site.url, { waitUntil: 'domcontentloaded' });
    const observer = createObserver(page, mods);
    await page.getByRole('button', { name: 'Request signature' }).click();
    const snapshot = await observer.snapshotDom();
    const built = await observer.build({ jobId: 'signature-test', request: { url: site.url }, snapshot, violation: false });
    const event = built.observation.wallet.requests.find((row: any) => row.method === 'personal_sign') as any;
    assert.equal(event.outcome, 'rejected');
    assert.equal(event.error_code, 4001);
    assert.match(event.payload_hash, /^[0-9a-f]{64}$/);
    assert.equal(event.request_context.captured, true);
    assert.ok(event.request_context.visible_labels.includes('Request signature'));
    assert.equal(JSON.stringify(event).includes('hello secret'), false);
    await context.close();
  } finally { await browser.close(); await new Promise<void>((resolve) => site.server.close(() => resolve())); }
});

