/**
 * Play with friends through Aro's own friend relay (F-discovery-friend-relay, owner decision 2026-11-11, design
 * ../../docs/e4mc-friend-play-design.md "자체 중계"). For one validated world the Helper opened on this PC, it gets a
 * ticket (the Aro server, or a development relay), writes the consent <sessionsDir>/share-<pid>.json with via
 * "relay" so the Helper turns its guard on (players who are not signed in to Minecraft are turned away), and runs
 * the relay host (friend-relay.js) that dials out to the relay and carries friends' connections to the world.
 *
 * One relay share at a time. A dropped relay connection turns the share 'unhealthy' and is retried a few times
 * with backoff (the account's fixed address comes back with each new connection), then the share is 'stopped' and
 * the consent deleted. A relay that says the account opened its address elsewhere stops the share at once.
 * Everything here is injected (ticket source, host factory, consent writer, timers), so it runs without a network.
 */

import { createHmac, randomBytes } from 'node:crypto';
import { createRelayHost } from './friend-relay.js';

export const RELAY_VIA = 'relay';
// Waits before each reconnect after the relay connection dropped or never became ready.
export const RELAY_RETRY_DELAYS_MS = Object.freeze([1000, 4000, 15000]);
// A connection that gives no address in this time counts as dropped.
export const RELAY_READY_TIMEOUT_MS = 15000;
export const RELAY_GUARD_TIMEOUT_MS = 8000;
const GUARD_POLL_MS = 50;
const safeErrorCode = (error) => /^[A-Z][A-Z0-9_]{0,39}$/.test(error?.code) ? error.code : 'IO_ERROR';
// A ticket this close to its end is not reused for a reconnect.
const TICKET_MARGIN_MS = 60000;

// Development only: a relay on the owner's PC or LAN, without the Aro server. main.js never passes the environment of
// a packaged app here (services read these keys only when isPackaged is false).
export const DEV_RELAY_ENV = 'COMPANION_DEV_RELAY';
export const DEV_RELAY_SECRET_ENV = 'COMPANION_DEV_RELAY_SECRET';
const DEV_TICKET_TTL_SECONDS = 12 * 3600;
const DEV_HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * The development relay from COMPANION_DEV_RELAY ("host:port") and COMPANION_DEV_RELAY_SECRET, or null when either is
 * missing or malformed.
 * @param {Record<string, string|undefined>} env Environment of an unpackaged run.
 * @returns {{ host: string, port: number, secret: string } | null}
 */
export function devRelayFromEnv(env = {}) {
    const value = typeof env[DEV_RELAY_ENV] === 'string' ? env[DEV_RELAY_ENV].trim().toLowerCase() : '';
    const secret = typeof env[DEV_RELAY_SECRET_ENV] === 'string' ? env[DEV_RELAY_SECRET_ENV] : '';
    const match = /^([^:\s]+):(\d{1,5})$/.exec(value);
    if (!match || !secret || secret.length > 256 || !DEV_HOST.test(match[1])) return null;
    const port = Number(match[2]);
    return port >= 1 && port <= 65535 ? { host: match[1], port, secret } : null;
}

/**
 * A ticket in the relay's own format (base64url(JSON {sub, exp}).base64url(HMAC-SHA256)), minted on this PC for the
 * development relay, connecting without TLS.
 * @param {{ host: string, port: number, secret: string }} devRelay devRelayFromEnv result.
 * @param {number} [nowMs] Clock.
 * @returns {{ ok: true, ticket: string, relay: { host: string, port: number, secure: false }, ttlSeconds: number }}
 */
export function devRelayTicket(devRelay, nowMs = Date.now()) {
    // The development address is fixed per secret, like an account's on the Aro server.
    const code = createHmac('sha256', devRelay.secret).update('dev-relay-code').digest('hex').slice(0, 6);
    const body = Buffer.from(JSON.stringify({ typ: 'host', sub: 'dev', code, exp: Math.floor(nowMs / 1000) + DEV_TICKET_TTL_SECONDS })).toString('base64url');
    const mac = createHmac('sha256', devRelay.secret).update(body).digest('base64url');
    return { ok: true, ticket: `${body}.${mac}`, relay: { host: devRelay.host, port: devRelay.port, secure: false }, ttlSeconds: DEV_TICKET_TTL_SECONDS };
}

/**
 * @param {object} options Options.
 * @param {Function} options.fetchTicket async () => { ok: true, ticket, relay: { host, port, secure }, ttlSeconds } or { ok: false, reason }.
 * @param {{ write: Function, remove: Function }} options.consent write(pid, startedAt) and remove(pid), both async.
 * @param {Function} [options.guardReady] (target, requestId) => true once the Helper's guard answered this request.
 * @param {Function} [options.admitGuest] async (target, name) => true once a friend's Aro name is listed for the Helper.
 * @param {Function} [options.worldFacts] (target) => { owner } read when the relay connection opens (the host's name
 *     comes with the Helper's guard acknowledgement), or null.
 * @param {Function} [options.createHost] createRelayHost replacement (tests).
 * @param {Function} [options.onChange] Called with view() whenever the share changes.
 * @param {Function} [options.log] One-line diagnostics (no addresses, tickets or paths).
 * @param {object} [options.timers] { setTimeout, clearTimeout }.
 * @param {Function} [options.now] Clock.
 * @param {number[]} [options.retryDelaysMs] Backoff.
 * @param {number} [options.readyTimeoutMs] Ready wait.
 * @returns {object} The controller.
 */
export function createRelayShare({ fetchTicket, consent, guardReady = () => false, admitGuest = () => Promise.resolve(false), worldFacts = () => null,
    createHost = createRelayHost,
    onChange = () => {}, log = () => {},
    timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) }, now = () => Date.now(),
    retryDelaysMs = RELAY_RETRY_DELAYS_MS, readyTimeoutMs = RELAY_READY_TIMEOUT_MS, guardTimeoutMs = RELAY_GUARD_TIMEOUT_MS } = {}) {
    // current: { target, state, address, retries, generation, host, attempt, timer, readyTimer, ticket }.
    let current = null;
    let generation = 0;
    let disposed = false;
    // Consent writes and deletes run one at a time, in the order asked, so a stop never loses to a slower write.
    let chain = Promise.resolve();
    const serial = (operation) => {
        const next = chain.then(operation, operation);
        chain = next.catch(() => {});
        return next;
    };

    function view() {
        if (!current) return null;
        const { pid, startedAt, world, mcVersion } = current.target;
        return { pid, startedAt, world: world ?? null, mcVersion: mcVersion ?? null, via: RELAY_VIA, state: current.state, address: current.address,
            ...(current.page ? { page: current.page } : {}) };
    }
    function changed() {
        try { onChange(view()); } catch { /* a listener's failure never stops the share */ }
    }
    const active = (entry) => Boolean(entry) && entry.state !== 'stopped';
    const sameTarget = (entry, target) => Boolean(entry) && entry.target.pid === target?.pid && entry.target.startedAt === target?.startedAt;

    function closeConnection(entry) {
        if (!entry) return;
        entry.attempt = null;
        if (entry.timer) { timers.clearTimeout(entry.timer); entry.timer = null; }
        if (entry.readyTimer) { timers.clearTimeout(entry.readyTimer); entry.readyTimer = null; }
        if (entry.guardTimer) { timers.clearTimeout(entry.guardTimer); entry.guardTimer = null; }
        entry.cancelGuard?.(); entry.cancelGuard = null;
        const host = entry.host;
        entry.host = null;
        try { host?.stop(); } catch { /* already closed */ }
    }
    const removeConsent = (pid) => serial(() => consent.remove(pid));
    const removeQuietly = (pid) => removeConsent(pid).catch((error) => {
        log(`Removing the friend relay consent failed: ${safeErrorCode(error)}`);
    });

    function ticketUsable(entry) {
        return Boolean(entry.ticket) && entry.ticket.expiresAt - TICKET_MARGIN_MS > now();
    }
    async function getTicket(entry) {
        if (ticketUsable(entry)) return { ok: true };
        let result;
        try { result = await fetchTicket(); } catch { result = { ok: false, reason: 'network' }; }
        if (!result?.ok) return { ok: false, reason: typeof result?.reason === 'string' ? result.reason : 'network' };
        const ttl = Number.isFinite(result.ttlSeconds) && result.ttlSeconds > 0 ? result.ttlSeconds : 0;
        entry.ticket = { value: result.ticket, relay: { ...result.relay }, expiresAt: now() + ttl * 1000 };
        if (typeof result.page === 'string') entry.page = result.page;
        return { ok: true };
    }

    function guarded(entry) {
        try { return guardReady(entry.target, entry.requestId) === true; } catch { return false; }
    }
    function waitForGuard(entry) {
        return new Promise((resolve) => {
            const deadline = now() + guardTimeoutMs;
            entry.cancelGuard = () => resolve(false);
            const check = () => {
                entry.guardTimer = null;
                if (current !== entry || disposed || entry.state === 'stopped') { resolve(false); return; }
                if (guarded(entry)) { entry.cancelGuard = null; resolve(true); return; }
                if (now() >= deadline) { entry.cancelGuard = null; resolve(false); return; }
                entry.guardTimer = timers.setTimeout(check, GUARD_POLL_MS);
            };
            check();
        });
    }

    // One connection to the relay. Its first failure (an error, the connection closing, or no address in time)
    // ends it; later events of the same connection are ignored.
    function connect(entry) {
        if (!guarded(entry)) { giveUp(entry, 'guard-lost'); return; }
        const attempt = {};
        entry.attempt = attempt;
        const failed = (reason) => {
            if (entry.attempt !== attempt || current !== entry) return;
            if (reason === 'ticket') entry.ticket = null;
            // The same account opened its address on another PC: that share wins and this one stops for good.
            if (reason === 'replaced') { giveUp(entry, reason); return; }
            closeConnection(entry);
            retryLater(entry, reason);
        };
        let host;
        try {
            let fresh = null;
            try { fresh = worldFacts(entry.target); } catch { fresh = null; }
            const { port, mcVersion = null, protocol = null } = entry.target;
            const owner = fresh?.owner ?? entry.target.owner ?? null;
            host = createHost({ relay: entry.ticket.relay, ticket: entry.ticket.value, world: { port, owner, version: mcVersion, protocol }, shareId: entry.shareId,
                admitGuest: (name) => admitGuest(entry.target, name) });
            entry.host = host;
            host.events.on('ready', ({ address } = {}) => {
                if (entry.attempt !== attempt || current !== entry) return;
                if (!guarded(entry)) { giveUp(entry, 'guard-lost'); return; }
                if (entry.readyTimer) { timers.clearTimeout(entry.readyTimer); entry.readyTimer = null; }
                entry.state = 'live'; entry.address = typeof address === 'string' ? address : null; entry.retries = 0;
                log('friend relay: live');
                changed();
            });
            host.events.on('error', (error) => {
                const message = String(error?.message);
                failed(/refused: ticket/.test(message) ? 'ticket' : /refused: replaced/.test(message) ? 'replaced' : 'error');
            });
            host.events.on('closed', () => { failed('closed'); });
            // The most friends connected at once during this share (usage event share_stopped), across reconnects.
            host.events.on('friend', () => { entry.maxFriends = Math.max(entry.maxFriends, host.friends?.() ?? 0); });
            entry.readyTimer = timers.setTimeout(() => { entry.readyTimer = null; if (entry.state !== 'live') failed('timeout'); }, readyTimeoutMs);
            host.start();
        } catch {
            failed('error');
        }
    }

    function retryLater(entry, reason) {
        if (entry.retries >= retryDelaysMs.length) { giveUp(entry, reason); return; }
        const delay = retryDelaysMs[entry.retries];
        entry.retries += 1;
        entry.state = 'unhealthy'; entry.address = null;
        log(`friend relay: unhealthy (${reason}), retry ${entry.retries} of ${retryDelaysMs.length}`);
        changed();
        entry.timer = timers.setTimeout(() => {
            entry.timer = null;
            if (current !== entry || disposed) return;
            void getTicket(entry).then((ticket) => {
                if (current !== entry || disposed || entry.state === 'stopped') return;
                if (ticket.ok) connect(entry);
                else retryLater(entry, ticket.reason);
            });
        }, delay);
    }

    function giveUp(entry, reason) {
        closeConnection(entry);
        entry.state = 'stopped'; entry.address = null;
        log(`friend relay: stopped (${reason})`);
        void removeQuietly(entry.target.pid);
        changed();
    }

    /**
     * Opens one world to friends. Resolves { ok: true } once the relay connection is on its way (the address comes
     * with a later change), or { ok: false, reason } with the ticket's or the consent's failure.
     * @param {{ pid: number, startedAt: string, world?: string|null, mcVersion?: string|null, protocol?: number|null, owner?: string|null,
     *     port: number }} target A listed world; protocol and owner (the host's Minecraft name) go to friends' server lists.
     */
    async function start(target) {
        if (disposed) return { ok: false, reason: 'closing' };
        if (active(current) && sameTarget(current, target)) return { ok: true };
        const previous = current;
        if (previous) {
            closeConnection(previous);
            if (previous.target.pid !== target.pid) void removeQuietly(previous.target.pid);
        }
        const entry = { target: { ...target }, requestId: randomBytes(16).toString('hex'), shareId: randomBytes(16).toString('hex'), state: 'starting', address: null, retries: 0, generation: ++generation,
            host: null, attempt: null, timer: null, readyTimer: null, guardTimer: null, cancelGuard: null, ticket: null, maxFriends: 0 };
        current = entry;
        changed();
        const ticket = await getTicket(entry);
        // Stopped, cleared or replaced while the ticket came: nothing was written yet, so nothing is left behind.
        if (current !== entry || entry.state === 'stopped') return { ok: false, reason: 'cancelled' };
        if (!ticket.ok) { current = null; changed(); return { ok: false, reason: ticket.reason }; }
        try {
            await serial(() => consent.write(target.pid, target.startedAt, entry.requestId));
        } catch (error) {
            log(`Writing the friend relay consent failed: ${safeErrorCode(error)}`);
            if (current === entry) { current = null; changed(); }
            return { ok: false, reason: 'consent-failed' };
        }
        // Stopped or replaced while the consent was written: that stop's delete ran after this write.
        if (current !== entry || entry.state === 'stopped') return { ok: false, reason: 'cancelled' };
        if (!await waitForGuard(entry)) {
            if (current !== entry || entry.state === 'stopped') return { ok: false, reason: 'cancelled' };
            giveUp(entry, 'guard-timeout');
            return { ok: false, reason: 'guard-unavailable' };
        }
        connect(entry);
        return { ok: true };
    }

    /**
     * The player's Stop sharing: the relay connection closes, the consent goes and the card says Sharing stopped
     * (with Share again) while the world stays listed.
     */
    async function stop() {
        const entry = current;
        if (!entry) return { ok: true };
        closeConnection(entry);
        entry.state = 'stopped'; entry.address = null;
        changed();
        try {
            await removeConsent(entry.target.pid);
            return { ok: true };
        } catch (error) {
            log(`Removing the friend relay consent failed: ${safeErrorCode(error)}`);
            return { ok: false, reason: 'consent-failed' };
        }
    }

    // The world went away, the account changed or the app quits: nothing of the share stays.
    function clear(reason = 'cleared') {
        const entry = current;
        if (!entry) return Promise.resolve();
        closeConnection(entry);
        current = null;
        log(`friend relay: cleared (${reason})`);
        changed();
        return removeQuietly(entry.target.pid);
    }

    return {
        view,
        /** The current share's numbers for usage events: { maxFriends }, or null. */
        stats: () => (current ? { maxFriends: current.maxFriends } : null),
        start,
        stop,
        clear,
        // lookup(pid) -> { startedAt, port } of the listed world for that pid, or null. A share whose world left the
        // list, or that names another session or port, is cleared.
        reconcile(lookup) {
            if (!current) return Promise.resolve();
            const listed = lookup(current.target.pid);
            if (listed && listed.startedAt === current.target.startedAt && listed.port === current.target.port) {
                if (current.state !== 'stopped' && (current.state !== 'starting' || current.attempt) && !guarded(current)) giveUp(current, 'guard-lost');
                return Promise.resolve();
            }
            return clear('world gone');
        },
        async dispose() {
            disposed = true;
            await clear('quit');
            await chain;
        }
    };
}
