// RPC endpoints are chosen by the server only. Requests never carry an endpoint.
export const RPC_ALLOWLIST: Readonly<Record<number, string>> = Object.freeze({ 143: 'https://rpc.monad.xyz' });
export const MAX_RPC_CONTRACTS = 10;

export function rpcEndpoint(testOverride: string | null): string {
  return testOverride ?? RPC_ALLOWLIST[143]!;
}

/** Applied in the job process: Node-side RPC calls may only reach the chosen endpoint and never follow redirects. */
export function guardNodeFetch(endpoint: string, maxBytes = 4 * 1024 * 1024): void {
  const allowed = new URL(endpoint).href;
  const original = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input).href;
    if (url !== allowed) throw new Error('rpc_endpoint_not_allowlisted');
    const response = await original(input, { ...init, redirect: 'error' });
    if (Number(response.headers.get('content-length') ?? 0) > maxBytes) throw new Error('rpc_response_too_large');
    return response;
  };
}
