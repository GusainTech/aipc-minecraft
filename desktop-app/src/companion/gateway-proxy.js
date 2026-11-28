// The fetch the companion's GatewayClient and TraceUploader use in the companion process. Every
// request goes over the companion transport to the main process, which checks it and sends it
// with the device token (src/main/companion-fetch.js). The companion only sees the service's answer.

export function createProxyFetch(transport, { base, diagnostics = false, onDecisionTiming = () => {} }) {
    const prefix = `${String(base).replace(/\/$/, '')}/`;
    return async function proxyFetch(url, options = {}) {
        const target = String(url);
        if (!target.startsWith(prefix)) throw new TypeError('Aro companion: unexpected service address');
        if (options.body !== undefined && options.body !== null && typeof options.body !== 'string') throw new TypeError('Aro companion: request bodies must be text');
        const headers = {};
        for (const [name, value] of new Headers(options.headers ?? {})) if (name !== 'authorization') headers[name] = value;
        const measured = diagnostics && target === `${prefix}v2/decisions`;
        if (measured) headers['x-aro-diagnostics'] = '1';
        const began = measured ? performance.now() : 0;
        const httpStartAtMs = measured ? Date.now() : 0;
        const reply = await transport.request('fetch', { url: target, method: options.method ?? 'GET', headers, body: options.body ?? null },
            { signal: options.signal ?? undefined });
        if (measured) {
            const timing = { httpWaitMs: performance.now() - began, httpStartAtMs, httpEndAtMs: Date.now() };
            const received = new Headers(reply.headers ?? {});
            if (received.get('x-companion-replayed') === 'true') timing.replayed = true;
            for (const [field, name] of [['serverWaitMs', 'x-aro-server-wait-ms'], ['serverTotalMs', 'x-aro-server-total-ms'],
                ['queueWaitMs', 'x-aro-queue-wait-ms'], ['upstreamWaitMs', 'x-aro-upstream-wait-ms'], ['upstreamCalls', 'x-aro-upstream-calls'],
                ['providerWaitMs', 'x-aro-provider-wait-ms']]) {
                const raw = received.get(name), value = raw === null ? NaN : Number(raw);
                if (Number.isFinite(value) && value >= 0 && value <= 1e9) timing[field] = value;
            }
            try { onDecisionTiming(headers['x-companion-request-id'], timing); } catch { /* Numeric diagnostics never affect a request. */ }
        }
        return new Response(reply.body ?? null, { status: reply.status, headers: reply.headers ?? {} });
    };
}
