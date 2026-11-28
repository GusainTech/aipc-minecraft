import { GATEWAY_HEADERS } from '@companion/protocol';

// Main-process side of the companion's service requests (src/companion/gateway-proxy.js). The
// companion runs its GatewayClient and trace uploader but never holds the device token: each
// request is checked here (exact gateway contract path, method, header allowlist, size) and sent
// with the token. Only status, a few headers and the body text go back.

export const GATEWAY_ROUTES = Object.freeze({ '/v1/account': 'GET', '/v2/decisions': 'POST', '/v1/traces': 'POST' });
const REQUEST_HEADERS = new Set(['content-type', GATEWAY_HEADERS.requestId]);
const TIMING_HEADERS = ['x-aro-server-wait-ms', 'x-aro-server-total-ms', 'x-aro-queue-wait-ms', 'x-aro-upstream-wait-ms', 'x-aro-upstream-calls',
    'x-aro-provider-wait-ms'];
const RESPONSE_HEADERS = ['content-type', GATEWAY_HEADERS.replayed, GATEWAY_HEADERS.requestId];
// Decision contexts stay well under 1 MiB; trace batches are at most 4 MB of records.
const MAX_REQUEST_BYTES = { '/v1/account': 0, '/v2/decisions': 1024 * 1024, '/v1/traces': 8 * 1024 * 1024 };
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

// A request that lost its connection before any answer (a keep-alive connection the service had
// just closed, a dropped socket). Node's fetch puts the code on `cause`; Electron's net names it.
const RESET = /ECONNRESET|EPIPE|UND_ERR_SOCKET|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED/;
export function lostConnection(error) {
    return RESET.test(String(error?.cause?.code ?? error?.code ?? '')) || RESET.test(String(error?.message ?? ''));
}

export class CompanionFetchRefused extends Error {
    constructor(message) {
        super(message);
        this.name = 'CompanionFetchRefused';
        this.code = 'ERR_COMPANION_FETCH_REFUSED';
    }
}

// base: the gateway contract root on our service, e.g. https://api.heyaro.app/v1/companion/gateway.
// token: returns the current device token (or null when signed out).
export function createCompanionFetchHandler({ base, token, fetchImpl = fetch, timeoutMs = 95000, diagnostics = false }) {
    const root = String(base).replace(/\/$/, '');
    let parsed;
    try { parsed = new URL(root); } catch { throw new Error('Invalid companion service address'); }
    const loopback = parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1';
    if ((parsed.protocol !== 'https:' && !loopback) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('Invalid companion service address');
    }
    return async function handle(request, { signal } = {}) {
        const url = typeof request?.url === 'string' ? request.url : '';
        const route = url.startsWith(`${root}/`) ? url.slice(root.length) : null;
        if (!route || !Object.hasOwn(GATEWAY_ROUTES, route)) throw new CompanionFetchRefused('The companion asked for an address outside the companion service');
        if (request.method !== GATEWAY_ROUTES[route]) throw new CompanionFetchRefused('The companion used an unexpected request method');
        const body = request.body ?? null;
        if (body !== null && typeof body !== 'string') throw new CompanionFetchRefused('The companion sent a request that is not text');
        if (Buffer.byteLength(body ?? '') > MAX_REQUEST_BYTES[route]) throw new CompanionFetchRefused('The companion sent a request that is too large');
        const headers = {};
        for (const [name, value] of Object.entries(request.headers ?? {})) {
            const key = name.toLowerCase();
            if (REQUEST_HEADERS.has(key) && typeof value === 'string' && value.length <= 256) headers[key] = value;
        }
        const credential = token();
        if (!credential) throw new CompanionFetchRefused('Sign in to Aro to use the companion');
        headers.authorization = `Bearer ${credential}`;
        if (diagnostics && route === '/v2/decisions' && request.headers?.['x-aro-diagnostics'] === '1') headers['x-aro-diagnostics'] = '1';
        const deadline = AbortSignal.timeout(timeoutMs);
        const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const send = () => fetchImpl(url, { method: request.method, headers, redirect: 'error', signal: combined, ...(body === null ? {} : { body }) });
        let response;
        try { response = await send(); }
        catch (error) {
            // Each route is safe to send twice: the account read, a decision by its request id (the
            // service answers a repeated id with the same result), trace records by their ids.
            if (!lostConnection(error) || combined.aborted) throw error;
            response = await send();
        }
        const text = await response.text();
        if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw new CompanionFetchRefused('The companion service answer is too large');
        const kept = {};
        for (const name of [...RESPONSE_HEADERS, ...(diagnostics ? TIMING_HEADERS : [])]) { const value = response.headers.get(name); if (value !== null) kept[name] = value; }
        return { status: response.status, headers: kept, body: text };
    };
}
