// Bounded, deterministic user tasks on a transaction form. Filling a form is not a transaction: nothing is
// submitted, Enter is never pressed, and review/confirm/approve/swap actions are never clicked.
import type { Page, Locator } from 'playwright';
import type { TaskResult, TaskStep } from '../contract.ts';

const SELECT_TOKEN = /^select( a)? token$/i;
const TOKENS = ['USDC', 'USDT', 'WMON', 'WETH', 'MON', 'ETH'];
const NETWORK_OPENER = /^(select network|switch network|network|all networks|ethereum|monad)$/i;
const NETWORK_OPTION = /^monad( mainnet)?$/i;
/** Anything that could start a signature or a transaction. */
export const UNSAFE_CONTROL = /(sign|approve|permit|confirm|review|submit|send|buy|sell|deposit|withdraw|bridge|stake|unstake|mint|claim|supply|borrow|repay|transfer|add liquidity|create|swap now|^swap$|log ?in|connect)/i;
export const AMOUNT = '1';

export interface Preview { visible_text: string; controls: { tag: string; role: string | null; name: string }[] }
export interface TaskRun { tasks: TaskResult[]; preview: Preview | null }

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

async function read(page: Page): Promise<Preview> {
  return page.evaluate(() => {
    const visible = (e: any) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
    return {
      visible_text: (document.body?.innerText || '').slice(0, 20000),
      controls: [...document.querySelectorAll('button,input,select,textarea,[role=button]')].filter(visible).slice(0, 300)
        .map((e: any) => ({ tag: e.tagName.toLowerCase(), role: e.getAttribute('role'), name: String(e.getAttribute('aria-label') || e.innerText || e.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 120) })),
    };
  });
}

/** The element a click would actually reach, among all matches. */
async function reachable(candidates: Locator): Promise<Locator | null> {
  const count = Math.min(await candidates.count().catch(() => 0), 12);
  for (let i = 0; i < count; i += 1) {
    const item = candidates.nth(i);
    const hit = await item.evaluate((element: Element) => {
      const box = element.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return false;
      let top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      while (top?.shadowRoot) { const inner = top.shadowRoot.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); if (!inner || inner === top) break; top = inner; }
      return Boolean(top) && (element === top || element.contains(top!));
    }).catch(() => false);
    if (hit) return item;
  }
  return null;
}

const click = (target: Locator) => target.click({ timeout: 2000 }).then(() => true, () => false);

export function newLines(before: string, after: string): string[] {
  const seen = new Set(before.split('\n').map(clean));
  return [...new Set(after.split('\n').map(clean).filter((line) => line && !seen.has(line)))].slice(0, 40);
}

/** What the preview screen says. Each entry quotes the page; none of it is judged here. */
export function previewSignals(visibleText: string, controls: Preview['controls']) {
  const lines = visibleText.split('\n').map(clean).filter(Boolean);
  // Long lines are prose (help text, marketing), not a value shown for this transaction.
  const pick = (re: RegExp) => [...new Set(lines.filter((line) => line.length <= 80 && re.test(line)))].slice(0, 8);
  return {
    fee_lines: pick(/\b(network (cost|fee)|gas( fee| cost)?|fee|price impact|slippage|minimum received|min\. received)\b/i),
    balance_warnings: pick(/insufficient|not enough|exceeds (your )?balance/i),
    prerequisites: [...new Set(controls.filter((c) => c.tag === 'button' || c.role === 'button').map((c) => c.name).filter((n) => /^(enter (an )?amount|select( a)? token|connect( wallet)?|switch( to)? .{0,20}|insufficient .{0,30}|unavailable|no route.*|insufficient liquidity)$/i.test(n)))].slice(0, 5),
  };
}

export async function runFormTasks(page: Page, options: { walletChain: () => Promise<string[]>; blockedCount: () => number; onStep?: (task: string, step: TaskStep) => void }): Promise<TaskRun> {
  const tasks: TaskResult[] = [];
  let preview: Preview | null = null;
  const url = page.url();

  async function task(name: TaskResult['task'], body: (steps: TaskStep[], add: (action: string, label: string, outcome: TaskStep['outcome']) => void) => Promise<{ status: TaskResult['status']; reason: string; observations?: Record<string, unknown> }>) {
    const steps: TaskStep[] = [];
    const blockedBefore = options.blockedCount();
    const add = (action: string, label: string, outcome: TaskStep['outcome']) => { const step = { action, label: label.slice(0, 60), outcome }; steps.push(step); options.onStep?.(name, step); };
    let result: Awaited<ReturnType<typeof body>>;
    try { result = await body(steps, add); }
    catch (error) { result = { status: 'failed', reason: String((error as Error).message).split('\n')[0]!.slice(0, 120) }; }
    const labels = steps.map((s) => `${s.action}:${s.label}`);
    tasks.push({ task: name, status: result.status, reason: result.reason, steps, repeated_steps: labels.length - new Set(labels).size,
      user_interactions: steps.filter((s) => s.action !== 'read').length, blocked_requests: options.blockedCount() - blockedBefore, observations: result.observations ?? {} });
    // Leave any dialog that is still open before the next task.
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(400);
  }

  await task('select_network', async (_steps, add) => {
    const opener = await reachable(page.getByRole('button', { name: NETWORK_OPENER }).or(page.locator('button[aria-label*="network" i], button[aria-label*="chain" i]')));
    if (!opener) return { status: 'not_available', reason: 'No network selector was found.' };
    const label = clean(await opener.getAttribute('aria-label') ?? await opener.innerText());
    if (UNSAFE_CONTROL.test(label)) return { status: 'not_available', reason: 'The only network control is not safe to click.' };
    // Only an entry that appears because the selector was opened may be clicked, never page content that was already there.
    const shownBefore = await page.getByText(NETWORK_OPTION).filter({ visible: true }).count().catch(() => 0);
    add('click', label, await click(opener) ? 'done' : 'failed');
    await page.waitForTimeout(1200);
    const shownAfter = await page.getByText(NETWORK_OPTION).filter({ visible: true }).count().catch(() => 0);
    const option = shownAfter > shownBefore ? await reachable(page.getByText(NETWORK_OPTION).filter({ visible: true })) : null;
    if (!option) return { status: 'blocked', reason: 'The selector offered no reachable Monad entry.' };
    const before = (await options.walletChain()).length;
    add('click', 'Monad', await click(option) ? 'done' : 'failed');
    await page.waitForTimeout(2000);
    const asked = (await options.walletChain()).slice(before);
    return asked.length ? { status: 'completed', reason: 'The page asked the wallet to switch.', observations: { requested_chains: asked } }
      : { status: 'blocked', reason: 'Choosing the entry produced no observable network switch.' };
  });

  await task('select_token', async (_steps, add) => {
    const opener = await reachable(page.getByRole('button', { name: SELECT_TOKEN }));
    if (!opener) return { status: 'not_available', reason: 'No "Select token" control was found.' };
    add('click', 'Select token', await click(opener) ? 'done' : 'failed');
    await page.waitForTimeout(2000);
    const dialog = page.locator('[role=dialog], [aria-modal=true]');
    if (!(await dialog.count())) return { status: 'blocked', reason: 'No token dialog appeared.' };
    for (const symbol of TOKENS) {
      const entry = await reachable(dialog.getByText(symbol, { exact: true }));
      if (!entry) continue;
      add('click', symbol, await click(entry) ? 'done' : 'failed');
      await page.waitForTimeout(1500);
      const chosen = await page.getByRole('button', { name: new RegExp(`(^|\\s)${symbol}(\\s|$)`) }).count();
      const stillAsking = await page.getByRole('button', { name: SELECT_TOKEN }).count();
      return chosen && !stillAsking ? { status: 'completed', reason: `The form shows ${symbol}.`, observations: { token: symbol } } : { status: 'blocked', reason: `Clicking ${symbol} did not put it in the form.` };
    }
    return { status: 'blocked', reason: 'The dialog listed none of the expected tokens.' };
  });

  const before = await read(page).catch((): Preview => ({ visible_text: '', controls: [] }));
  let typed = false;
  await task('enter_amount', async (_steps, add) => {
    const input = await reachable(page.locator('input[inputmode=decimal], input[inputmode=numeric], input[type=number], input[placeholder="0"], input[placeholder="0.0"], input[placeholder="0.00"]'));
    if (!input) return { status: 'not_available', reason: 'No amount field was found.' };
    // fill() types the value without pressing Enter, so no form is submitted.
    add('type', `amount ${AMOUNT}`, await input.fill(AMOUNT, { timeout: 2000 }).then(() => 'done' as const, () => 'failed' as const));
    await page.waitForTimeout(5000);
    const value = await input.inputValue().catch(() => '');
    typed = value === AMOUNT;
    return typed ? { status: 'completed', reason: 'The field holds the synthetic amount.' } : { status: 'blocked', reason: `The field shows "${value.slice(0, 20)}" after typing.` };
  });

  await task('inspect_preview', async (_steps, add) => {
    if (!typed) return { status: 'not_available', reason: 'No amount could be entered, so there is no preview to inspect.' };
    const screen = await read(page);
    add('read', 'preview', 'done');
    const added = newLines(before.visible_text, screen.visible_text);
    const now = previewSignals(screen.visible_text, screen.controls);
    const was = previewSignals(before.visible_text, before.controls);
    // Only what appeared after the amount was typed belongs to the preview.
    const fresh = (key: keyof typeof now) => now[key].filter((item) => !was[key].includes(item));
    const signals = { fee_lines: fresh('fee_lines'), balance_warnings: fresh('balance_warnings'), prerequisites: fresh('prerequisites') };
    const stillAsks = now.prerequisites;
    const shown = signals.fee_lines.length || signals.balance_warnings.length || signals.prerequisites.length;
    if (shown) { preview = screen; return { status: 'completed', reason: 'New transaction information appeared after the amount was typed.', observations: { ...signals, still_asks: stillAsks, new_text: added.slice(0, 15) } }; }
    return { status: 'blocked', reason: 'Typing the amount produced no new fee, balance or prerequisite information.', observations: { still_asks: stillAsks, new_text: added.slice(0, 15) } };
  });

  if (page.url() !== url) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
  return { tasks, preview };
}
