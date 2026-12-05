// Safety policy for the real-dApp run: read-only browsing, no wallet, no state change. Every decision is counted.
export const READONLY_RPC = new Set(['eth_call', 'eth_chainId', 'eth_blockNumber', 'eth_getBalance', 'eth_gasPrice', 'net_version', 'eth_getCode', 'eth_getLogs', 'eth_getBlockByNumber', 'eth_getBlockByHash', 'eth_estimateGas', 'eth_getTransactionCount', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'eth_getStorageAt', 'web3_clientVersion']);
export const DENY_CLICK = /(connect|log ?in|sign ?(in|up|message|transaction)?|approve|confirm|swap now|send|buy|sell|add liquidity|create|claim|submit|import|disconnect|delete|remove|withdraw|deposit|stake|mint|bridge now|transfer|permit|wallet|metamask|walletconnect|coinbase|ledger|phantom|rabby|trust|passkey|email|continue with)/i;
const site = (host) => host.split('.').slice(-2).join('.');

export function makePolicy(startUrl, { beforeReadOnlyRpc = null } = {}) {
  const home = site(new URL(startUrl).hostname);
  const st = { get_allowed: 0, nonget_blocked: [], rpc_allowed: [], nav_blocked: [], ws_blocked: 0, popups_closed: 0, dialogs_dismissed: 0, clicks_denied: [], hosts: new Set(), nonget_allowed_other: 0 };
  const sameSite = (u) => { try { return site(new URL(u).hostname) === home; } catch { return false; } };
  async function install(context) {
    await context.route('**/*', async (route) => {
      const rq = route.request(), m = rq.method(), url = rq.url(); let host = ''; try { host = new URL(url).hostname; } catch { /* data: */ }
      if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:')) return route.continue();
      if (host) st.hosts.add(host);
      if (rq.isNavigationRequest() && !sameSite(url)) { st.nav_blocked.push(host); return route.abort('blockedbyclient'); }
      if (m === 'GET' || m === 'HEAD') { if (!/^https?:/.test(url)) return route.abort('blockedbyclient'); st.get_allowed++; return route.continue(); }
      if (m === 'OPTIONS') return route.continue();
      let ok = false, calls = []; try { const body = JSON.parse(rq.postData() || 'null'); calls = Array.isArray(body) ? body : [body]; ok = calls.length > 0 && calls.every((c) => c && typeof c.method === 'string' && READONLY_RPC.has(c.method)); if (ok) st.rpc_allowed.push(`${host}:${calls.map((c) => c.method).join(',')}`.slice(0, 80)); } catch { /* not JSON-RPC */ }
      if (ok) {
        if (typeof beforeReadOnlyRpc === 'function') {
          try { await beforeReadOnlyRpc({ request: rq, calls }); }
          catch { st.nonget_blocked.push(`RPC delay hook failed ${host}`); return route.abort('blockedbyclient'); }
        }
        return route.continue();
      }
      st.nonget_blocked.push(`${m} ${host}`); return route.abort('blockedbyclient');
    });
    await context.routeWebSocket(/.*/, (ws) => { st.ws_blocked++; ws.close({ code: 1008, reason: 'blocked by policy' }); });
    let main = null; context.on('page', (p) => { if (!main) { main = p; return; } st.popups_closed++; p.close().catch(() => {}); }); // first page = the agent's page; any later page is a popup
  }
  const denyClick = (label, href) => { const bad = DENY_CLICK.test(label || '') || (href && !/^(\/|#)/.test(href) && !sameSite(href)) || /^(mailto|tel):/.test(href || ''); if (bad) st.clicks_denied.push((label || href || '').slice(0, 40)); return bad; };
  return { install, st, denyClick, sameSite, summary: () => ({ ...st, hosts: [...st.hosts].sort(), nonget_blocked_count: st.nonget_blocked.length, nonget_blocked_unique: [...new Set(st.nonget_blocked)] }) };
}
