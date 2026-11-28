// Deep link parser for the heyaro:// protocol.
//
// Pure module: no I/O and no electron import, so it can be unit tested in Node.
// - Mission M-20261012-02 acceptance: only whitelisted actions are accepted, and
//   anything that could be used for injection (quotes, backslashes, percent
//   encoding, control characters, extra path segments) is rejected.
// - Report section 3.3: a link may carry only an opaque token; it never carries
//   a server address, command, file path or any other executable meaning.

export const DEEP_LINK_SCHEME = 'heyaro';
export const DEEP_LINK_ACTIONS = Object.freeze(['join']);
export const MAX_DEEP_LINK_LENGTH = 256;
export const MAX_TOKEN_LENGTH = 128;
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const PREFIX = `${DEEP_LINK_SCHEME}://`;
const TOKEN_KEY_PREFIX = 'token=';
// Printable ASCII only (0x21-0x7E): rejects spaces, control chars and non-ASCII.
const PRINTABLE_ASCII = /^[\x21-\x7E]+$/;
// ':' is handled separately because the scheme separator needs it.
const FORBIDDEN_CHARS = /["'`\\%<>|^{}#@]/;

function fail(reason) {
    return Object.freeze({ ok: false, reason });
}

/**
 * Parse and validate a deep link. Never throws.
 * @param {unknown} input
 * @returns {Readonly<{ok: true, action: string, token: string|null}> | Readonly<{ok: false, reason: string}>}
 */
export function parseDeepLink(input) {
    try {
        if (typeof input !== 'string' || input.length === 0) {
            return fail('not-a-string');
        }
        if (input.length > MAX_DEEP_LINK_LENGTH) {
            return fail('too-long');
        }
        if (!PRINTABLE_ASCII.test(input) || FORBIDDEN_CHARS.test(input)) {
            return fail('forbidden-character');
        }
        if (!input.toLowerCase().startsWith(PREFIX)) {
            return fail('bad-scheme');
        }
        const rest = input.slice(PREFIX.length);
        if (rest.includes(':')) {
            return fail('forbidden-character');
        }

        const queryIndex = rest.indexOf('?');
        let pathPart = queryIndex === -1 ? rest : rest.slice(0, queryIndex);
        const queryPart = queryIndex === -1 ? undefined : rest.slice(queryIndex + 1);

        if (pathPart.endsWith('/')) {
            pathPart = pathPart.slice(0, -1);
        }
        if (pathPart.includes('/')) {
            return fail('extra-path');
        }
        if (pathPart === '' || !DEEP_LINK_ACTIONS.includes(pathPart)) {
            return fail('unknown-action');
        }

        if (queryPart === undefined) {
            return Object.freeze({ ok: true, action: pathPart, token: null });
        }
        if (!queryPart.startsWith(TOKEN_KEY_PREFIX)) {
            return fail('bad-query');
        }
        const value = queryPart.slice(TOKEN_KEY_PREFIX.length);
        if (value.includes('&') || value.includes('=')) {
            return fail('bad-query');
        }
        if (!TOKEN_PATTERN.test(value)) {
            return fail('bad-token');
        }
        return Object.freeze({ ok: true, action: pathPart, token: value });
    } catch (_err) {
        return fail('not-a-string');
    }
}

/**
 * Find the first deep link in a process argv list. Returns the parse result
 * (including failures, so callers can log rejections) or null when no argument
 * looks like a deep link. Other arguments, such as Chromium flags, are ignored.
 * @param {unknown} argv
 */
export function findDeepLinkInArgv(argv) {
    if (!Array.isArray(argv)) {
        return null;
    }
    for (const arg of argv) {
        if (typeof arg === 'string' && arg.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`)) {
            return parseDeepLink(arg);
        }
    }
    return null;
}
