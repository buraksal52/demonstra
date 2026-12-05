export const PROVIDER_CONFIG = Object.freeze({
  address: '0x0000000000000000000000000000000000000001',
  chains: ['0x539', '0x53a'],
  initialChain: '0x539',
  uuid: '00000000-0000-4000-8000-000000000001',
  readOnlyRpcEndpoint: null
});

export function fakeWalletInitScript(config = PROVIDER_CONFIG) {
  return ({ address, chains, initialChain, uuid, readOnlyRpcEndpoint: initialReadOnlyRpcEndpoint }) => {
    const listeners = new Map();
    const events = [];
    const evidence = [];
    let permitted = false;
    let chainId = initialChain;
    let nextAccountDecision = 'approve';
    let readOnlyRpcEndpoint = initialReadOnlyRpcEndpoint || null;
    const writeMethods = new Set([
      'eth_sendTransaction', 'eth_sendRawTransaction', 'personal_sign',
      'eth_sign', 'eth_signTypedData_v4'
    ]);
    const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    const safeParams = (params) => clone(params);
    const emit = (event, value) => {
      events.push({ type: event, value: clone(value) });
      for (const fn of [...(listeners.get(event) || [])]) fn(value);
    };
    const error = (code, message, data) => Object.assign(new Error(message), { code, ...(data === undefined ? {} : { data }) });
    const capture = (requestId, method, params, outcome, errorCode, linkage = 'unknown') => {
      const source = window.__fakeWalletRequestSource === 'harness' ? 'harness' : 'dapp';
      events.push({ type: 'wallet_request', request_id: requestId, method, params: safeParams(params), outcome, error_code: errorCode, linkage, source, action_id: window.__fakeWalletActionId || null, state_id: window.__fakeWalletStateId || null });
      evidence.push({ event_type: 'wallet_request', action_id: window.__fakeWalletActionId || null, state_id: window.__fakeWalletStateId || null, evidence_ref: null,
        payload: { request_id: requestId, method, params: safeParams(params), outcome, error_code: errorCode, linkage, source } });
    };
    const provider = {
      request(args) {
        const requestId = `r${events.filter((item) => item.type === 'wallet_request').length + 1}`;
        if (!args || typeof args !== 'object' || typeof args.method !== 'string' || !args.method) {
          const e = error(-32602, 'Invalid request arguments');
          capture(requestId, '<invalid>', args, 'rejected', e.code);
          return Promise.reject(e);
        }
        const { method, params } = args;
        const expectedArray = (count) => Array.isArray(params) && params.length === count;
        const readOnlyMethods = new Set(['eth_chainId', 'eth_blockNumber', 'eth_getBalance', 'eth_call', 'eth_gasPrice', 'eth_feeHistory', 'net_version']);
        if (readOnlyRpcEndpoint && readOnlyMethods.has(method)) {
          return fetch(readOnlyRpcEndpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params: params || [] }), credentials: 'omit' }).then(async (response) => {
            const body = await response.json().catch(() => ({}));
            if (!response.ok || body.error) { const e = error(body.error?.code || response.status, body.error?.message || `RPC HTTP ${response.status}`); capture(requestId, method, params, 'rejected', e.code, 'read-only-rpc'); throw e; }
            capture(requestId, method, params, 'returned', null, 'read-only-rpc');
            return body.result;
          }).catch((e) => { if (e?.code) throw e; const wrapped = error(-32603, 'Read-only RPC request failed'); capture(requestId, method, params, 'rejected', wrapped.code, 'read-only-rpc'); throw wrapped; });
        }
        if (method === 'eth_accounts') {
          const result = permitted ? [address] : [];
          capture(requestId, method, params, 'returned', null);
          return Promise.resolve(result);
        }
        if (method === 'eth_requestAccounts') {
          if (params !== undefined && !expectedArray(0)) {
            const e = error(-32602, 'Invalid params');
            capture(requestId, method, params, 'rejected', e.code);
            return Promise.reject(e);
          }
          if (nextAccountDecision === 'reject') {
            nextAccountDecision = 'approve';
            const e = error(4001, 'User rejected the request');
            capture(requestId, method, params, 'rejected', e.code);
            return Promise.reject(e);
          }
          permitted = true;
          emit('accountsChanged', [address]);
          capture(requestId, method, params, 'returned', null);
          return Promise.resolve([address]);
        }
        if (method === 'eth_chainId') {
          if (params !== undefined && (!Array.isArray(params) || params.length !== 0)) {
            const e = error(-32602, 'Invalid params');
            capture(requestId, method, params, 'rejected', e.code);
            return Promise.reject(e);
          }
          capture(requestId, method, params, 'returned', null);
          return Promise.resolve(chainId);
        }
        if (method === 'wallet_switchEthereumChain') {
          if (!expectedArray(1) || !params[0] || typeof params[0].chainId !== 'string') {
            const e = error(-32602, 'Invalid params');
            capture(requestId, method, params, 'rejected', e.code);
            return Promise.reject(e);
          }
          if (!chains.includes(params[0].chainId)) {
            const e = error(4901, 'Chain disconnected');
            capture(requestId, method, params, 'rejected', e.code);
            return Promise.reject(e);
          }
          chainId = params[0].chainId;
          emit('chainChanged', chainId);
          capture(requestId, method, params, 'returned', null);
          return Promise.resolve(null);
        }
        if (writeMethods.has(method)) {
          const e = error(4001, 'Signing and broadcast are disabled in the synthetic wallet');
          capture(requestId, method, params, 'rejected', e.code);
          evidence.push({ event_type: 'blocked_action', action_id: null, state_id: null, evidence_ref: null, payload: { reason: 'signing_or_broadcast_disabled', channel: 'provider', method } });
          return Promise.reject(e);
        }
        const e = error(4200, 'Unsupported method');
        capture(requestId, method, params, 'unsupported', e.code);
        return Promise.reject(e);
      },
      on(event, fn) {
        if (typeof fn !== 'function') return this;
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
        return this;
      },
      removeListener(event, fn) {
        listeners.set(event, (listeners.get(event) || []).filter((candidate) => candidate !== fn));
        return this;
      },
      removeAllListeners(event) {
        if (event) listeners.delete(event); else listeners.clear();
        return this;
      },
      isConnected: () => true
    };
    const info = Object.freeze({ uuid, name: 'Demonstra Synthetic Wallet', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>', rdns: 'app.demonstra.synthetic' });
    const detail = Object.freeze({ info, provider });
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.ethereum = provider;
    window.__fakeWallet = { provider, info, events, evidence, approve: () => { nextAccountDecision = 'approve'; }, rejectNextRequest: () => { nextAccountDecision = 'reject'; }, clearPermission: () => { permitted = false; emit('accountsChanged', []); }, setReadOnlyRpcEndpoint: (endpoint) => { if (window.__fakeWalletRequestSource === 'harness') readOnlyRpcEndpoint = typeof endpoint === 'string' ? endpoint : null; }, getState: () => ({ permitted, chainId, address, readOnlyRpcEndpoint }), withHarness: async (fn) => { window.__fakeWalletRequestSource = 'harness'; try { return await fn(); } finally { delete window.__fakeWalletRequestSource; } } };
    window.addEventListener('eip6963:requestProvider', announce);
    queueMicrotask(announce);
  };
}

export function providerConfig() { return PROVIDER_CONFIG; }
