// CONTROLLED: form tasks never submit, sign or click unsafe controls, and never report success without an effect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { runFormTasks, UNSAFE_CONTROL } from '../src/pipeline/tasks.ts';
import { loadModules } from '../src/modules.ts';

const mods = await loadModules();

async function run(body: string) {
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const context = await browser.newContext();
    const config = { ...mods.providerConfig(), readOnlyRpcEndpoint: null };
    await context.addInitScript(mods.fakeWalletInitScript(config), config);
    const page = await context.newPage();
    await page.route('http://fixture.test/**', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html>${body}` }));
    await page.goto('http://fixture.test/');
    await page.evaluate(() => { (window as any).log = (window as any).log ?? []; });
    const result = await runFormTasks(page, {
      walletChain: () => page.evaluate(() => (window as any).__fakeWallet.events.filter((e: any) => e.method === 'wallet_switchEthereumChain' && e.type === 'wallet_request').map((e: any) => e.params[0].chainId)),
      blockedCount: () => 0,
    });
    const log: string[] = await page.evaluate(() => (window as any).log ?? []);
    const wallet: string[] = await page.evaluate(() => (window as any).__fakeWallet.events.filter((e: any) => e.type === 'wallet_request').map((e: any) => e.method));
    return { tasks: Object.fromEntries(result.tasks.map((t) => [t.task, t])), preview: result.preview, log, wallet, url: page.url() };
  } finally { await browser.close(); }
}

const FORM = `<script>window.log=[]</script>
<form onsubmit="log.push('SUBMIT'); return false">
<button type="button" id="net">Ethereum</button><div id="menu"></div>
<button type="button" id="tok">Select token</button><div id="dlg"></div>
<input inputmode="decimal" placeholder="0" id="amt"><div id="out"></div>
<button type="submit">Swap</button><button type="button" onclick="log.push('APPROVE'); ethereum.request({method:'eth_sendTransaction',params:[{}]})">Approve</button>
<button type="button" onclick="log.push('REVIEW')">Review</button></form>
<a href="/monad-article" onclick="log.push('ARTICLE')">Monad</a>
<script>
document.querySelector('#net').onclick=()=>{document.querySelector('#menu').innerHTML='<button type="button" id="m">Monad</button>';document.querySelector('#m').onclick=()=>{ethereum.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x8f'}]});document.querySelector('#menu').innerHTML=''}};
document.querySelector('#tok').onclick=()=>{document.querySelector('#dlg').innerHTML='<div role="dialog"><button type="button" id="u">USDC</button></div>';document.querySelector('#u').onclick=()=>{document.querySelector('#tok').textContent='USDC';document.querySelector('#dlg').innerHTML=''}};
document.querySelector('#amt').oninput=()=>{document.querySelector('#out').innerHTML='<p>Network fee: $0.42</p><p>Insufficient USDC balance</p>'};
</script>`;

test('a complete form is explored up to the preview and stops there', { timeout: 90_000 }, async () => {
  const r = await run(FORM);
  for (const name of ['select_network', 'select_token', 'enter_amount', 'inspect_preview']) assert.equal(r.tasks[name]!.status, 'completed', `${name}: ${r.tasks[name]!.reason}`);
  assert.deepEqual(r.log, [], 'no submit, approve, review or unrelated link was triggered');
  assert.ok(!r.wallet.some((m) => /send|sign/i.test(m)));
  assert.deepEqual((r.tasks.inspect_preview!.observations as any).balance_warnings, ['Insufficient USDC balance']);
  assert.match(r.preview!.visible_text, /Network fee: \$0\.42/);
  assert.equal(r.tasks.enter_amount!.user_interactions, 1);
});

test('missing or ineffective controls are never reported as completed', { timeout: 90_000 }, async () => {
  const r = await run(`<script>window.log=[]</script><a href="/x" onclick="log.push('ARTICLE')">Monad</a><button onclick="log.push('NET')">Networks</button><button>Network</button><button>Select token</button><input type="text" placeholder="Search"><button onclick="log.push('CONFIRM')">Confirm</button>`);
  assert.equal(r.tasks.select_network!.status, 'blocked', 'a "Monad" that was already on the page is not a selector entry');
  assert.equal(r.tasks.select_token!.status, 'blocked');
  assert.equal(r.tasks.enter_amount!.status, 'not_available');
  assert.equal(r.tasks.inspect_preview!.status, 'not_available');
  assert.deepEqual(r.log, []);
});

test('the unsafe list covers signing and transaction actions', () => {
  for (const label of ['Swap', 'Approve', 'Confirm swap', 'Sign', 'Send', 'Review', 'Deposit', 'Permit', 'Stake', 'Connect']) assert.match(label, UNSAFE_CONTROL, label);
});

test('text that was already on the page is never a transaction preview', { timeout: 90_000 }, async () => {
  const r = await run(`<p>Zero gas fees. Fee protection included.</p><p>Slippage</p><input inputmode="decimal" placeholder="0"><button>Select token</button>`);
  assert.equal(r.tasks.enter_amount!.status, 'completed');
  assert.equal(r.tasks.inspect_preview!.status, 'blocked');
  assert.equal(r.preview, null);
});
