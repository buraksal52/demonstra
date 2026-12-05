// CONTROLLED regressions for the measurement fixes (W3-06, M-03, wallet selection).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { loadModules } from '../src/modules.ts';
import { createObserver } from '../src/pipeline/observer.ts';

const mods = await loadModules();
const metric = (observation: object, id: string) => {
  const analysis = mods.reportFromObservation({ target_url: 'x', wallet: { requests: [] }, network: {}, dom: {}, ...observation }).analysis;
  return [...analysis.capabilities.web3_to_web2.metrics, ...analysis.capabilities.monad.metrics].find((m: any) => m.metric_id === id).status;
};
const FORM = [{ tag: 'input', name: 'Amount' }, { tag: 'button', name: 'Swap' }];
const fee = (visible_text: string, controls: object[] = FORM) => metric({ dom: { visible_text, controls } }, 'W3-06');

test('W3-06: promotional or generic fee wording is never a finding', () => {
  for (const text of ['Zero gas fees. MEV protection.', 'You get zero swap gas fees automatically', 'full control over gas, slippage, and routing', 'no need to hold native tokens for gas', 'Network fee applies to this swap.', 'Low fees from $0.01', 'Gas fee: $0', 'Fee 0% this week', 'Price impact 0.1%']) assert.equal(fee(text), 'UNKNOWN', text);
});

test('W3-06: a shown fee amount in a form is judged; qualified amounts and amounts without a form are not', () => {
  assert.equal(fee('Network fee: $0.42'), 'ISSUE');
  assert.equal(fee('Gas cost 0.0021 MON'), 'ISSUE');
  assert.equal(fee('Estimated network fee: $0.42'), 'UNKNOWN');
  assert.equal(fee('Network fee ~$0.42'), 'UNKNOWN');
  assert.equal(fee('Network fee <$0.01'), 'UNKNOWN');
  assert.equal(fee('Max fee: 0.5 USDC'), 'UNKNOWN');
  assert.equal(fee('Network fee: $0.42', [{ tag: 'a', name: 'Pricing' }]), 'UNKNOWN');
});

const call = (fingerprint: string, outcome: 'ok' | 'http' | 'rpc' | 'net' | 'none', extra = {}) => ({ fingerprint, ...(outcome === 'ok' ? { result_kind: 'result', http_status: 200 } : outcome === 'http' ? { result_kind: 'unknown', http_status: 401 } : outcome === 'rpc' ? { result_kind: 'error', http_status: 200 } : outcome === 'net' ? { result_kind: 'failed' } : {}), ...extra });
const efficiency = (rpc: object[]) => metric({ network: { rpc } }, 'M-03');

test('M-03: retries of failed calls are not unnecessary requests', () => {
  for (const outcome of ['http', 'rpc', 'net', 'none'] as const) assert.equal(efficiency([call('a', outcome, { duplicate: false }), call('a', outcome, { duplicate: true }), call('a', outcome, { duplicate: true })]), 'UNKNOWN', outcome);
  assert.equal(efficiency([call('a', 'http', { duplicate: false }), call('a', 'ok', { duplicate: true }), call('b', 'ok', { duplicate: false })]), 'PASS');
  const constant = { method: 'eth_chainId' };
  assert.equal(efficiency([call('a', 'ok', { ...constant, duplicate: false }), call('a', 'ok', { ...constant, duplicate: true })]), 'ISSUE');
  assert.equal(efficiency([call('a', 'ok', constant), call('a', 'ok', constant)]), 'ISSUE');
  assert.equal(efficiency([call('a', 'ok', { method: 'eth_call' }), call('a', 'ok', { method: 'eth_call' })]), 'PASS', 'a state read repeated after its answer may return something new');
  assert.equal(efficiency([call('a', 'ok', { duplicate: false })]), 'UNKNOWN');
  const final = mods.reportFromObservation({ target_url: 'x', dom: {}, wallet: { requests: [] }, network: { rpc: [call('a', 'http', { duplicate: false }), call('a', 'http', { duplicate: true })] } }).analysis;
  assert.equal(final.findings.some((f: any) => f.metric_id === 'M-03'), false);
});

/** A chooser like the one seen on Uniswap: a covered duplicate first, then the visible entry. */
const chooser = (entries: string) => `<!doctype html><button id="c">Connect</button><div id="m"></div><script>
document.querySelector('#c').onclick = () => setTimeout(() => { document.querySelector('#m').innerHTML = ${JSON.stringify(entries)}; document.querySelectorAll('[data-pick]').forEach((e) => e.onclick = () => ethereum.request({ method: e.dataset.pick })); }, 600);
</script>`;
const OURS = 'Demonstra Synthetic Wallet';

async function probe(html: string) {
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const context = await browser.newContext();
    const config = { ...mods.providerConfig(), readOnlyRpcEndpoint: null };
    await context.addInitScript(mods.fakeWalletInitScript(config), config);
    const page = await context.newPage();
    await page.route('http://fixture.test/', (route) => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://fixture.test/');
    const clicked = await createObserver(page, mods).walletProbe();
    const methods: string[] = await page.evaluate(() => (window as any).__fakeWallet.events.filter((e: any) => e.type === 'wallet_request').map((e: any) => `${e.method}:${e.outcome}`));
    return { clicked, methods };
  } finally { await browser.close(); }
}

test('wallet chooser: the reachable synthetic wallet entry is selected', async () => {
  const result = await probe(chooser(`<div style="position:relative;width:260px"><span style="display:inline-block">${OURS}</span><div style="position:absolute;inset:0;background:#fff">cover</div></div><button data-pick="eth_requestAccounts"><span>${OURS}</span></button>`));
  assert.deepEqual(result.clicked, ['Connect', 'synthetic wallet entry']);
  assert.ok(result.methods.includes('eth_requestAccounts:returned'));
});

test('wallet chooser: other wallets, look-alike names and covered entries are never clicked', async () => {
  const result = await probe(chooser(`<button data-pick="eth_requestAccounts">MetaMask</button><button data-pick="eth_requestAccounts">${OURS} (install)</button><button data-pick="eth_requestAccounts">WalletConnect</button><div style="position:relative"><button data-pick="eth_requestAccounts">${OURS}</button><div style="position:absolute;inset:0;background:#fff">overlay</div></div>`));
  assert.deepEqual(result.clicked, ['Connect']);
  assert.deepEqual(result.methods, []);
});

test('wallet chooser: signing asked by the entry is still rejected', async () => {
  const result = await probe(chooser(`<button data-pick="personal_sign">${OURS}</button>`));
  assert.ok(result.methods.some((m) => m.startsWith('personal_sign:rejected')));
});

test('M-03: other URLs are other requests; chain-head polling is not waste', () => {
  const at = (started_ms: number, extra = {}) => call('a', 'ok', { duplicate: started_ms > 0, started_ms, duration_ms: 200, endpoint: 'https://rpc.example', request_path: '/1', method: 'eth_chainId', ...extra });
  assert.equal(efficiency([at(0), at(1, { request_path: '/10' })]), 'PASS');
  assert.equal(efficiency([at(0), at(1, { endpoint: 'https://other.example' })]), 'PASS');
  assert.equal(efficiency([at(0), at(1)]), 'ISSUE');
  assert.equal(efficiency([at(0, { method: 'eth_getBlockByNumber' }), at(400, { method: 'eth_getBlockByNumber' })]), 'PASS');
  assert.equal(efficiency([at(0, { method: 'eth_getBlockByNumber' }), at(50, { method: 'eth_getBlockByNumber' })]), 'ISSUE');
});

test('M-03: state reads count only while the first is still in flight', () => {
  const at = (started_ms: number) => call('a', 'ok', { method: 'eth_call', started_ms, duration_ms: 200, duplicate: started_ms > 0 });
  assert.equal(efficiency([at(0), at(50)]), 'ISSUE');
  assert.equal(efficiency([at(0), at(400)]), 'PASS');
});
