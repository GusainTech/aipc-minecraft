// Companion gateway client: anonymous device registration and token refresh.
//
// No electron import (the store is injected). The token and the install id are only ever sent to
// the gateway base URL, are stored through the injected secure store, and are never logged. Every
// failure is a { ok: false, reason } result; nothing here throws to the caller.
//
// Register and refresh both bump the device generation on the gateway: every new token kills the
// previous one at once. Callers must therefore not refresh while a session runs with the old token.

import { randomUUID } from 'node:crypto';

const RECORD_VERSION = 1;
// The bands the age step can give (minimum age 16 since 2026-10-20). A stored token is used only
// with the band it was registered with.
// 'unknown': signed out before the age is known, the device may sign in and read the account (owner decision 2026-11-03).
const AGE_BANDS = new Set(['16_17', '18_plus', 'unknown']);
const TOKEN_PATTERN = /^[A-Za-z0-9._~+/=-]{16,4096}$/;
const INSTALL_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_BODY_CHARS = 65536;
const REDACTED = '[redacted]';

/**
 * @param {object} options
 * @param {string|null} options.baseUrl Gateway base URL ending in /v1, or null when not configured.
 * @param {string} options.appVersion
 * @param {{isAvailable(): boolean, read(): object|null, write(data: object): void}} options.store
 */
export function createGatewayClient({
    baseUrl,
    appVersion,
    store,
    fetchImpl = (...args) => globalThis.fetch(...args),
    now = () => Date.now(),
    // This run's answer to the age step: '16_17', '18_plus' or null before it.
    ageBand = () => null,
    randomId = () => randomUUID(),
    timeoutMs = 15000,
    refreshMarginMs = 24 * 60 * 60 * 1000
}) {
    const base = typeof baseUrl === 'string' && baseUrl !== '' ? baseUrl.replace(/\/+$/, '') : null;
    // Secrets seen in this process, only for redact() and containsSecret().
    const secrets = new Set();
    // Counts of successful token issues, plus calls of renewAfterRejection.
    const counters = { registrations: 0, refreshes: 0, renewals: 0 };
    let lastReason = null;
    let ensureFlight = null;
    let renewFlight = null;

    function remember(value) {
        if (typeof value === 'string' && value !== '') {
            secrets.add(value);
        }
    }

    function fail(reason, extra = {}) {
        lastReason = reason;
        return { ok: false, reason, ...extra };
    }

    function succeed(token) {
        lastReason = null;
        return { ok: true, token };
    }

    function readRecord() {
        let raw = null;
        try {
            raw = store.read();
        } catch {
            raw = null;
        }
        if (raw === null || typeof raw !== 'object' || raw.v !== RECORD_VERSION) {
            return {};
        }
        const record = {};
        if (typeof raw.installId === 'string' && INSTALL_ID_PATTERN.test(raw.installId)) {
            record.installId = raw.installId;
            remember(record.installId);
        }
        if (typeof raw.token === 'string' && TOKEN_PATTERN.test(raw.token) && Number.isFinite(raw.expiresAt) && AGE_BANDS.has(raw.ageBand)) {
            record.token = raw.token;
            record.expiresAt = raw.expiresAt;
            record.ageBand = raw.ageBand;
            remember(record.token);
        }
        return record;
    }

    function currentBand() {
        try {
            const band = ageBand();
            return AGE_BANDS.has(band) ? band : null;
        } catch {
            return null;
        }
    }

    // A token registered with another band than this run's answer is not used; the device registers again.
    const usable = (record) => record.token !== undefined && record.ageBand === currentBand();

    function precheck() {
        if (currentBand() === null) {
            return fail('not-confirmed');
        }
        if (base === null) {
            return fail('not-configured');
        }
        let available = false;
        try {
            available = Boolean(store) && store.isAvailable() === true;
        } catch {
            available = false;
        }
        if (!available) {
            return fail('secure-storage-unavailable');
        }
        return null;
    }

    // One POST. Returns { status, json } or { reason: 'network' }.
    async function post(pathname, { token = null, body = null } = {}) {
        const headers = {};
        const init = { method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) };
        if (token !== null) {
            headers.authorization = `Bearer ${token}`;
        }
        if (body !== null) {
            headers['content-type'] = 'application/json';
            init.body = JSON.stringify(body);
        }
        let response;
        let text = '';
        try {
            response = await fetchImpl(`${base}${pathname}`, init);
            text = await response.text();
        } catch {
            return { reason: 'network' };
        }
        let json = null;
        if (typeof text === 'string' && text.length <= MAX_BODY_CHARS) {
            try {
                json = JSON.parse(text);
            } catch {
                json = null;
            }
        }
        return { status: response.status, json };
    }

    // Only a finite number or a short ISO-like date string is passed on; anything else is dropped.
    function sanitizeResetAt(value) {
        if (typeof value === 'number') {
            return Number.isFinite(value) ? value : null;
        }
        if (typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))) {
            return value;
        }
        return null;
    }

    function errorOf(json) {
        const error = json !== null && typeof json === 'object' ? json.error : null;
        return error !== null && typeof error === 'object' ? error : {};
    }

    // Map a non-200 response to a failure result. A 401 on register is a bad response.
    function failureFor(status, json) {
        const error = errorOf(json);
        const code = error.code;
        if (status === 403 && code === 'age_restricted') {
            return fail('age-restricted');
        }
        if (status === 403 && code === 'device_revoked') {
            return fail('device-revoked');
        }
        if (status === 429) {
            if (code === 'registration_rate_limited') {
                const resetAt = sanitizeResetAt(error.reset_at);
                return resetAt === null ? fail('registration-limited') : fail('registration-limited', { resetAt });
            }
            return fail('rate-limited');
        }
        if (status === 503 && code === 'service_budget_exhausted') {
            return fail('service-budget');
        }
        if (status === 503 && code === 'service_disabled') {
            return fail('service-disabled');
        }
        if (status >= 500 || status === 404 || status === 405) {
            return fail('service-unavailable');
        }
        return fail('bad-response');
    }

    // Validate a 200 body and persist the record. Never hands out an unpersisted token.
    function acceptToken(json, installId, band) {
        const token = json !== null && typeof json === 'object' ? json.token : null;
        if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
            return fail('bad-response');
        }
        remember(token);
        const expiresAt = typeof json.expires_at === 'string' ? Date.parse(json.expires_at) : Number.NaN;
        if (!Number.isFinite(expiresAt) || expiresAt <= now()) {
            return fail('bad-response');
        }
        try {
            store.write({ v: RECORD_VERSION, installId, token, expiresAt, ageBand: band });
        } catch {
            return fail('secure-storage-unavailable');
        }
        return succeed(token);
    }

    async function register(record) {
        let installId = record.installId;
        if (installId === undefined) {
            installId = randomId();
            remember(installId);
            try {
                // Persist the id before the first request, so a retry after a crash reuses it.
                store.write({ v: RECORD_VERSION, installId });
            } catch {
                return fail('secure-storage-unavailable');
            }
        }
        const band = currentBand();
        const sent = await post('/device/register', {
            body: { install_id: installId, app_version: appVersion, age_band: band }
        });
        if (sent.reason !== undefined) {
            return fail(sent.reason);
        }
        if (sent.status !== 200) {
            return failureFor(sent.status, sent.json);
        }
        const accepted = acceptToken(sent.json, installId, band);
        if (accepted.ok) {
            counters.registrations += 1;
        }
        return accepted;
    }

    // Refresh with the stored token. A 401 falls back to one register.
    // state.rejected is set when the gateway answered 401, so the stored token is known to be dead.
    async function refresh(record, state = { rejected: false }) {
        const sent = await post('/device/refresh', { token: record.token });
        if (sent.reason !== undefined) {
            return fail(sent.reason);
        }
        if (sent.status === 401) {
            state.rejected = true;
            return register(record);
        }
        if (sent.status !== 200) {
            return failureFor(sent.status, sent.json);
        }
        let installId = record.installId;
        if (installId === undefined) {
            installId = randomId();
            remember(installId);
        }
        // A refresh keeps the band the device registered with.
        const accepted = acceptToken(sent.json, installId, record.ageBand);
        if (accepted.ok) {
            counters.refreshes += 1;
        }
        return accepted;
    }

    // Failures that say nothing about the token itself: a still-valid token may be used anyway.
    const TRANSIENT_REASONS = new Set(['network', 'rate-limited', 'service-unavailable', 'service-budget', 'service-disabled']);

    async function runEnsure() {
        const refused = precheck();
        if (refused !== null) {
            return refused;
        }
        const record = readRecord();
        if (usable(record)) {
            const remaining = record.expiresAt - now();
            if (remaining > refreshMarginMs) {
                return succeed(record.token);
            }
            if (remaining > 0) {
                const state = { rejected: false };
                const refreshed = await refresh(record, state);
                if (!refreshed.ok && !state.rejected && TRANSIENT_REASONS.has(refreshed.reason) && record.expiresAt - now() > 0) {
                    // The refresh failed for a reason unrelated to the token, which is still valid.
                    // lastReason keeps the refresh failure for diagnostics.
                    return { ok: true, token: record.token };
                }
                return refreshed;
            }
        }
        return register(record);
    }

    function runRenew() {
        counters.renewals += 1;
        const refused = precheck();
        if (refused !== null) {
            return Promise.resolve(refused);
        }
        const record = readRecord();
        return usable(record) ? refresh(record) : register(record);
    }

    // Both entry points turn unexpected errors into a result, so no caller needs a try/catch.
    function guarded(run) {
        return Promise.resolve()
            .then(run)
            .catch(() => fail('bad-response'));
    }

    // Cancelling a waiter does not cancel the shared, bounded authentication request.
    // The gateway may already have issued a token and invalidated its predecessor;
    // finish persisting that result so the next invitation can use it safely.
    function forCaller(pending, signal) {
        if (!signal) return pending;
        if (signal.aborted) return Promise.resolve({ ok: false, reason: 'cancelled' });
        return new Promise((resolve) => {
            const finish = (result) => {
                signal.removeEventListener('abort', cancel);
                resolve(result);
            };
            const cancel = () => finish({ ok: false, reason: 'cancelled' });
            signal.addEventListener('abort', cancel, { once: true });
            pending.then(finish, () => finish({ ok: false, reason: 'bad-response' }));
        });
    }

    function ensureToken({ signal } = {}) {
        if (signal?.aborted) return Promise.resolve({ ok: false, reason: 'cancelled' });
        if (renewFlight !== null) {
            return forCaller(renewFlight, signal);
        }
        if (ensureFlight === null) {
            ensureFlight = guarded(runEnsure).finally(() => {
                ensureFlight = null;
            });
        }
        return forCaller(ensureFlight, signal);
    }

    function renewAfterRejection({ signal } = {}) {
        if (signal?.aborted) return Promise.resolve({ ok: false, reason: 'cancelled' });
        if (renewFlight === null) {
            const pending = ensureFlight;
            const issuedBefore = counters.registrations + counters.refreshes;
            renewFlight = (pending === null ? Promise.resolve(null) : pending)
                .then((ensured) => {
                    // An ensureToken that was already issuing a token just made a fresh one, so the
                    // rejected token is gone. Refreshing again would bump the device generation and kill
                    // the token that call handed out.
                    if (ensured !== null && ensured.ok && counters.registrations + counters.refreshes > issuedBefore) {
                        counters.renewals += 1;
                        return ensured;
                    }
                    return guarded(runRenew);
                })
                .finally(() => {
                    renewFlight = null;
                });
        }
        return forCaller(renewFlight, signal);
    }

    // Play with friends through the friend relay (F-discovery-friend-relay): a ticket from POST /account/relay-ticket.
    // The device token is used as it is; renew: false (an Aro session runs, whose token a new one would end) refuses
    // instead of registering or refreshing. The ticket is kept from logs like the token (redact).
    const RELAY_TICKET = /^[A-Za-z0-9_-]{1,900}\.[A-Za-z0-9_-]{43}$/;
    const RELAY_HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
    const RELAY_REFUSALS = { account_required: 'account-required', subscription_required: 'subscription-required',
        account_usage_exhausted: 'subscription-required', account_maintenance: 'account-maintenance', age_restricted: 'age-restricted' };
    async function relayTicket({ renew = true } = {}) {
        const blocked = precheck();
        if (blocked !== null) return blocked;
        const record = readRecord();
        let access = usable(record) && record.expiresAt > now() ? { ok: true, token: record.token } : null;
        if (access === null) {
            if (!renew) return fail('session-busy');
            access = await ensureToken();
            if (!access.ok) return access;
        }
        const answer = await post('/account/relay-ticket', { token: access.token, body: {} });
        if (answer.reason) return fail(answer.reason);
        if (answer.status === 200) {
            const json = answer.json !== null && typeof answer.json === 'object' ? answer.json : {};
            const relay = json.relay !== null && typeof json.relay === 'object' ? json.relay : {};
            if (typeof json.ticket !== 'string' || !RELAY_TICKET.test(json.ticket) || typeof relay.host !== 'string' || !RELAY_HOST.test(relay.host)
                || !Number.isSafeInteger(relay.port) || relay.port < 1 || relay.port > 65535 || relay.secure !== true
                || !Number.isSafeInteger(json.ttlSeconds) || json.ttlSeconds < 60 || json.ttlSeconds > 7 * 86400) {
                return fail('bad-response');
            }
            remember(json.ticket);
            lastReason = null;
            // The friend page for Copy link (heyaro.app/p/<code>), when the server names one.
            const page = typeof json.page === 'string' && /^https:\/\/[a-z0-9.-]{1,253}\/p\/(?:[a-z0-9]{6}|[a-z0-9]{1,12}-[a-z0-9]{4})$/.test(json.page) ? json.page : null;
            return { ok: true, ticket: json.ticket, relay: { host: relay.host, port: relay.port, secure: true }, ttlSeconds: json.ttlSeconds, ...(page ? { page } : {}) };
        }
        const code = errorOf(answer.json).code ?? (answer.json !== null && typeof answer.json === 'object' ? answer.json.error : null);
        if (answer.status === 404) return fail('relay-unavailable');
        if (answer.status === 401) return fail('token-rejected');
        if (answer.status === 403 && Object.hasOwn(RELAY_REFUSALS, code)) return fail(RELAY_REFUSALS[code]);
        if (answer.status === 429) return fail('rate-limited');
        return failureFor(answer.status, answer.json);
    }

    // Aro friends (POST /account/friends[/route], the server's friends.js): the list, presence, nickname, search,
    // requests, invites and a friend's Aro's guest proof. Same token rules as relayTicket. Answers { ok: true, json }
    // with the server's JSON as it is (core/friends-view.js checks it), or { ok: false, reason, code } where code is
    // the server's error code. A guest proof is kept from logs like the token.
    const FRIEND_ROUTES = new Set(['', 'presence', 'nickname', 'search', 'request', 'respond', 'remove', 'invite', 'invite/end', 'guest']);
    async function friends(route, body = {}, { renew = true } = {}) {
        if (!FRIEND_ROUTES.has(route) || body === null || typeof body !== 'object' || Array.isArray(body)) return fail('bad-request');
        const blocked = precheck();
        if (blocked !== null) return blocked;
        const record = readRecord();
        let access = usable(record) && record.expiresAt > now() ? { ok: true, token: record.token } : null;
        if (access === null) {
            if (!renew) return fail('session-busy');
            access = await ensureToken();
            if (!access.ok) return access;
        }
        const answer = await post(`/account/friends${route ? `/${route}` : ''}`, { token: access.token, body });
        if (answer.reason) return fail(answer.reason);
        if (answer.status === 200 && answer.json !== null && typeof answer.json === 'object') {
            if (route === 'guest' && typeof answer.json.proof === 'string') remember(answer.json.proof);
            lastReason = null;
            return { ok: true, json: answer.json };
        }
        const code = errorOf(answer.json).code ?? (answer.json !== null && typeof answer.json === 'object' ? answer.json.error : null);
        const known = typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : null;
        if (answer.status === 401) return { ...fail('token-rejected'), code: known };
        if (answer.status === 429) return { ...fail('rate-limited'), code: known };
        if ([400, 403, 404, 409].includes(answer.status)) return { ...fail('refused'), code: known };
        return failureFor(answer.status, answer.json);
    }

    function getInfo() {
        let hasToken = false;
        try {
            hasToken = Boolean(store) && store.isAvailable() === true && readRecord().token !== undefined;
        } catch {
            hasToken = false;
        }
        return {
            configured: base !== null,
            hasToken,
            registrations: counters.registrations,
            refreshes: counters.refreshes,
            renewals: counters.renewals,
            lastReason
        };
    }

    function containsSecret(text) {
        const value = String(text);
        for (const secret of secrets) {
            if (value.includes(secret)) {
                return true;
            }
        }
        return false;
    }

    function redact(text) {
        let value = String(text);
        for (const secret of secrets) {
            value = value.split(secret).join(REDACTED);
        }
        return value;
    }

    return Object.freeze({
        baseUrl: base,
        peekToken() {
            if (precheck() !== null) return null;
            const record = readRecord();
            return usable(record) && record.expiresAt > now() ? { ok: true, token: record.token } : null;
        },
        // A still valid token from an earlier run, used only to read this account's saved settings
        // (the age step's answer among them) at startup. It registers, refreshes and sends nothing.
        peekStoredToken() {
            let available = false;
            try { available = base !== null && Boolean(store) && store.isAvailable() === true; } catch { available = false; }
            if (!available) return null;
            const record = readRecord();
            return record.token && record.expiresAt > now() ? { ok: true, token: record.token } : null;
        },
        ensureToken,
        renewAfterRejection,
        relayTicket,
        friends,
        getInfo,
        containsSecret,
        redact
    });
}
