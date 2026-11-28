// Gateway URL policy. Pure: no electron, no IO.
//
// The app never calls a model provider directly. It talks to the companion gateway only, and the
// device token goes to nowhere else. This module decides which base URL that is and refuses
// anything that could redirect the token.

export const GATEWAY_URL_ENV = 'COMPANION_GATEWAY_URL';

// Source and offline development builds intentionally have no hosted address. Release builds
// embed operator-validated package metadata; main injects its URL through buildUrl below.
export const BUILD_GATEWAY_URL = '';

const GATEWAY_PATH = '/v1';
const LOOPBACK_HOST = '127.0.0.1';

/**
 * True when the URL is an acceptable gateway base URL.
 * https with a hostname and the exact path /v1, no credentials, query or fragment. With
 * allowLoopbackHttp, also http://127.0.0.1:<port>/v1 (explicit port) for tests and local runs.
 * @param {unknown} url
 * @param {{allowLoopbackHttp?: boolean}} [options]
 * @returns {boolean}
 */
export function isGatewayBaseUrl(url, { allowLoopbackHttp = false } = {}) {
    if (typeof url !== 'string' || url === '' || url.includes('?') || url.includes('#')) {
        return false;
    }
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
        return false;
    }
    if (parsed.pathname !== GATEWAY_PATH || parsed.hostname === '') {
        return false;
    }
    if (parsed.protocol === 'https:') {
        return true;
    }
    if (allowLoopbackHttp && parsed.protocol === 'http:' && parsed.hostname === LOOPBACK_HOST) {
        const port = Number(parsed.port);
        return parsed.port !== '' && Number.isInteger(port) && port >= 1 && port <= 65535;
    }
    return false;
}

function lookupEnv(env, name) {
    if (!env || typeof env !== 'object') {
        return '';
    }
    const wanted = name.toLowerCase();
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === wanted && typeof env[key] === 'string' && env[key].trim() !== '') {
            return env[key].trim();
        }
    }
    return '';
}

/**
 * Pick the gateway base URL. Packaged builds use the injected build URL only and never read env, so
 * nothing in the user's environment can redirect the token. Unpackaged runs (dev, test, e2e) use
 * COMPANION_GATEWAY_URL when set, else BUILD_GATEWAY_URL. Loopback http is allowed only unpackaged.
 * buildUrl defaults to BUILD_GATEWAY_URL; it exists so tests can stand in for a configured release build.
 * @param {{isPackaged?: boolean, env?: Record<string, string|undefined>, buildUrl?: string}} [options]
 * @returns {{ok: true, baseUrl: string} | {ok: false, reason: 'not-configured'}}
 */
export function resolveGatewayBaseUrl({ isPackaged = false, env = {}, buildUrl = BUILD_GATEWAY_URL } = {}) {
    const fromEnv = isPackaged ? '' : lookupEnv(env, GATEWAY_URL_ENV);
    const candidate = fromEnv !== '' ? fromEnv : buildUrl;
    if (isGatewayBaseUrl(candidate, { allowLoopbackHttp: !isPackaged })) {
        return { ok: true, baseUrl: candidate };
    }
    return { ok: false, reason: 'not-configured' };
}
