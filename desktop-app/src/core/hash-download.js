// Host-allowlisted, digest-verified file download for Companion Desktop.
// Generic helpers: streamed file hashing, an https-only host allowlist check,
// a fetch wrapper that fails closed on redirects, and an atomic download that
// verifies size and digest before the file appears at its destination.
// Node builtins only; no electron; no side effects at import time.

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Hex digest length for each supported hash algorithm. */
export const HASH_ALGORITHMS = Object.freeze({ sha1: 40, sha256: 64, sha512: 128 });

/** Error codes used when a caller does not supply its own. */
export const DEFAULT_ERROR_CODES = Object.freeze({
    urlRejected: 'EURL_REJECTED',
    fetchFailed: 'EFETCH_FAILED',
    mismatch: 'EDIGEST_MISMATCH'
});

const DEFAULT_TIMEOUT_MS = 300000;

function makeError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function isKnownAlgorithm(algorithm) {
    return typeof algorithm === 'string' && Object.hasOwn(HASH_ALGORITHMS, algorithm);
}

function assertAlgorithm(algorithm) {
    if (!isKnownAlgorithm(algorithm)) {
        throw new TypeError(`algorithm must be one of: ${Object.keys(HASH_ALGORITHMS).join(', ')}.`);
    }
}

function assertHostList(allowedHosts) {
    if (!Array.isArray(allowedHosts)
        || allowedHosts.length === 0
        || allowedHosts.some((host) => typeof host !== 'string' || host.length === 0)) {
        throw new TypeError('allowedHosts must be a non-empty array of non-empty strings.');
    }
}

// WHATWG URL reports port '' for the default port and drops an empty userinfo,
// so also look at the raw text. The text is cleaned the way the URL parser does
// (leading/trailing C0 controls and spaces, tab/CR/LF anywhere) and must then be
// written canonically as 'https://authority...'; the slash-less and backslash
// forms the parser tolerates are refused. A written '@' or a trailing ':' + digits
// (an explicit port, even the default one) in the authority is refused too.
function hasNonCanonicalAuthority(value) {
    // eslint-disable-next-line no-control-regex
    const cleaned = String(value).replace(/^[\u0000- ]+|[\u0000- ]+$/g, '').replace(/[\t\n\r]/g, '');
    const match = /^https:\/\/([^/?#\\]*)/i.exec(cleaned);
    if (!match) {
        return true;
    }
    return match[1].includes('@') || /:\d*$/.test(match[1]);
}

/**
 * Compute the lowercase hex digest of a file by streaming it.
 * @param {string} filePath
 * @param {'sha1'|'sha256'} algorithm
 * @returns {Promise<string>}
 */
export async function hashOfFile(filePath, algorithm) {
    assertAlgorithm(algorithm);
    const hash = createHash(algorithm);
    for await (const chunk of fs.createReadStream(filePath)) {
        hash.update(chunk);
    }
    return hash.digest('hex');
}

/**
 * Check that a URL is written as https://, has no userinfo or explicit port,
 * and that its lowercased hostname exactly equals one of allowedHosts (no
 * suffix matching).
 * @param {string} value
 * @param {string[]} allowedHosts
 * @param {{ urlRejected: string }} [codes]
 * @returns {string} The normalized url.href.
 */
export function assertAllowedUrl(value, allowedHosts, codes = DEFAULT_ERROR_CODES) {
    assertHostList(allowedHosts);
    let url;
    try {
        url = new URL(String(value));
    } catch {
        throw makeError(codes.urlRejected, 'Rejected URL (not parseable).');
    }
    const hostOk = allowedHosts.some((host) => host.toLowerCase() === url.hostname.toLowerCase());
    if (url.protocol !== 'https:'
        || url.username !== ''
        || url.password !== ''
        || url.port !== ''
        || hasNonCanonicalAuthority(value)
        || !hostOk) {
        throw makeError(
            codes.urlRejected,
            `Rejected URL (https on an allowed host only, no port or credentials): ${url.origin}`
        );
    }
    return url.href;
}

/**
 * GET a URL after checking it against the allowlist, and re-check the final
 * response URL so a redirect cannot leave the allowlist.
 * @param {string} url
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {AbortSignal} [options.signal]
 * @param {string[]} options.allowedHosts
 * @param {{ urlRejected: string, fetchFailed: string }} [options.codes]
 * @returns {Promise<Response>}
 */
export async function fetchChecked(url, {
    fetchImpl = globalThis.fetch,
    signal,
    allowedHosts,
    codes = DEFAULT_ERROR_CODES,
    headers
} = {}) {
    if (typeof fetchImpl !== 'function') {
        throw new TypeError('fetchImpl must be a function.');
    }
    const href = assertAllowedUrl(url, allowedHosts, codes);
    let current = href, response;
    for (let redirects = 0; redirects <= 5; redirects++) {
        response = await fetchImpl(current, { signal, redirect: 'manual', ...(headers ? { headers } : {}) });
        if (![301, 302, 303, 307, 308].includes(response?.status)) break;
        const location = response.headers?.get('location');
        await response.body?.cancel?.();
        if (!location || redirects === 5) throw makeError(codes.fetchFailed, 'Too many download redirects.');
        current = assertAllowedUrl(new URL(location, current).href, allowedHosts, codes);
    }
    if (!response || !response.ok) {
        throw makeError(codes.fetchFailed, `GET ${new URL(href).origin} failed with status ${response ? response.status : 'none'}.`);
    }
    // Injected transports may follow redirects, so the final URL must stay on the allowlist
    // (an empty response.url fails closed to the requested href). The digest
    // check in downloadVerified guarantees the content itself.
    assertAllowedUrl(response.url || href, allowedHosts, codes);
    return response;
}

function toNodeReadable(body, codes) {
    if (body && typeof body.getReader === 'function') {
        return Readable.fromWeb(body);
    }
    if (body && typeof body[Symbol.asyncIterator] === 'function') {
        return Readable.from(body);
    }
    throw makeError(codes.fetchFailed, 'Download response has no readable body.');
}

/**
 * Download a file from an allowlisted https host, verify its size and digest,
 * and move it atomically to destPath. The part file is removed on any failure.
 * @param {object} options
 * @param {string} options.url
 * @param {string} options.destPath Absolute destination path.
 * @param {'sha1'|'sha256'|'sha512'} options.algorithm
 * @param {string} options.expectedDigest Hex digest, case-insensitive.
 * @param {number} options.expectedSize Exact size in bytes.
 * @param {string[]} options.allowedHosts
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @param {((info: { received: number, total: number }) => void) | null} [options.onProgress]
 * @param {Partial<typeof DEFAULT_ERROR_CODES>} [options.codes]
 * @returns {Promise<{ digest: string, size: number, path: string }>}
 */
export async function downloadVerified({
    url,
    destPath,
    algorithm,
    expectedDigest,
    expectedSize,
    allowedHosts,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    onProgress = null,
    codes = {},
    signal: callerSignal,
    headers
} = {}) {
    assertAlgorithm(algorithm);
    const digestWanted = typeof expectedDigest === 'string' ? expectedDigest.toLowerCase() : '';
    if (digestWanted.length !== HASH_ALGORITHMS[algorithm] || !/^[0-9a-f]+$/.test(digestWanted)) {
        throw new TypeError(`expectedDigest must be a ${HASH_ALGORITHMS[algorithm]}-character hex string.`);
    }
    if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
        throw new TypeError('expectedSize must be a positive safe integer.');
    }
    if (typeof destPath !== 'string' || !path.isAbsolute(destPath)) {
        throw new TypeError('destPath must be an absolute path.');
    }
    assertHostList(allowedHosts);
    const errorCodes = { ...DEFAULT_ERROR_CODES, ...codes };
    // Everything below is checked before the first filesystem call.
    assertAllowedUrl(url, allowedHosts, errorCodes);
    if (typeof fetchImpl !== 'function') {
        throw new TypeError('fetchImpl must be a function.');
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
        throw new TypeError('timeoutMs must be a positive safe integer.');
    }

    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    const partPath = `${destPath}.${process.pid}-${randomBytes(4).toString('hex')}.part`;
    try {
        const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(callerSignal ? [callerSignal] : [])]);
        signal.throwIfAborted();
        const response = await fetchChecked(url, { fetchImpl, signal, allowedHosts, codes: errorCodes, headers });
        const hash = createHash(algorithm);
        let received = 0;
        const meter = new Transform({
            transform(chunk, _encoding, callback) {
                received += chunk.length;
                if (received > expectedSize) {
                    callback(makeError(
                        errorCodes.mismatch,
                        `Download exceeded the expected size of ${expectedSize} bytes.`
                    ));
                    return;
                }
                hash.update(chunk);
                if (typeof onProgress === 'function') {
                    try {
                        onProgress({ received, total: expectedSize });
                    } catch {
                        // Progress callbacks must never break the download.
                    }
                }
                callback(null, chunk);
            }
        });
        await pipeline(toNodeReadable(response.body, errorCodes), meter, fs.createWriteStream(partPath), { signal });

        const digest = hash.digest('hex');
        if (received !== expectedSize) {
            throw makeError(errorCodes.mismatch, `Downloaded size ${received} does not match expected ${expectedSize}.`);
        }
        if (digest !== digestWanted) {
            throw makeError(errorCodes.mismatch, `Downloaded ${algorithm} ${digest} does not match expected ${digestWanted}.`);
        }
        signal.throwIfAborted();
        await fs.promises.rename(partPath, destPath);
        return { digest, size: received, path: destPath };
    } catch (error) {
        await fs.promises.rm(partPath, { force: true }).catch(() => {});
        throw error;
    }
}
