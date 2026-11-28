/**
 * Aro friends in the app (docs/multiplayer-launch-plan.md 2.1, 2.5, 2.6): the minute presence beat that tells the
 * Aro server this player is online, playing or sharing (with the shared world's version and protocol, never its
 * name) and brings back the friends list, the player's own friend actions, and a friend's Aro's guest proof.
 * Everything is injected (the gateway client, what the app is doing, timers), so it runs without a network.
 */
import { friendsView, guestProofOf, searchResults } from '../core/friends-view.js';

export const FRIENDS_BEAT_MS = 60000;
// Why the friend relay turned this player's Aro away (friend-guest.js 'refused'; the relay's reasons), as the toast says it.
export const GUEST_REFUSALS = Object.freeze({
    busy: 'Too many tries from your network. Wait a minute and try again.',
    closed: 'That world isn’t open right now.',
    full: 'That world is full right now.',
    proof: 'Aro couldn’t get permission to join. Try again.',
    timeout: 'Your friend’s world didn’t let Aro in. Try again.'
});

/** The answer to a Bring my Aro join: when it failed after the relay turned Aro away, the relay's reason; else as it is. */
export function guestJoinAnswer(started, refusal) {
    const error = Object.hasOwn(GUEST_REFUSALS, refusal ?? '') ? GUEST_REFUSALS[refusal] : null;
    return error && started && started.ok !== true && !started.limit ? { ...started, ok: false, error } : started;
}
// The actions the window may ask for; presence and the guest proof are the services' own.
export const FRIEND_ACTIONS = Object.freeze(['nickname', 'search', 'request', 'respond', 'remove', 'invite', 'invite/end']);
// What a refusal says to the player (codes from the server's friends.js).
export const FRIEND_MESSAGES = Object.freeze({
    nickname_required: 'Pick a nickname first.',
    invalid_nickname: 'Use letters and numbers, up to 20.',
    friend_not_found: 'That player isn’t on Aro anymore.',
    not_friends: 'Add them as a friend first.',
    not_sharing: 'Open your world to friends first.',
    world_closed: 'That world isn’t open right now.',
    too_many_friends: 'Your friends list is full.',
    too_many_requests: 'Too many requests waiting. Try again later.',
    too_many_invites: 'Too many invites waiting. Try again later.',
    request_not_found: 'That request is gone.',
    subscription_required: 'Your account can’t play right now.',
    rate_limited: 'Too many tries. Try again in a moment.',
    unavailable: 'Can’t reach Aro.'
});

/**
 * @param {object} options Options.
 * @param {Function} options.client () => the gateway client (with friends()) or null.
 * @param {Function} options.active () => true while an Aro session runs (its token must not be renewed).
 * @param {Function} options.presence () => { playing, sharing, version?, protocol? } now.
 * @param {Function} [options.onChange] Called with the view (or null) when it changes.
 * @param {object} [options.timers] { setInterval, clearInterval }.
 * @param {Function} [options.log] One-line diagnostics (no names, refs or proofs).
 */
export function createFriendsService({ client, active, presence, onChange = () => {}, log = () => {},
    timers = { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (id) => clearInterval(id) } } = {}) {
    let view = null;
    let timer = null;
    let reachable = true;
    let flight = null;

    function set(next, ok = true) {
        const changed = JSON.stringify(next) !== JSON.stringify(view) || ok !== reachable;
        view = next;
        reachable = ok;
        if (changed) { try { onChange(state()); } catch { /* a listener never stops the beat */ } }
    }
    const state = () => ({ view, reachable });
    const refusal = (result) => ({ ok: false, code: result.code ?? null,
        error: FRIEND_MESSAGES[result.code] ?? (result.reason === 'rate-limited' ? FRIEND_MESSAGES.rate_limited : FRIEND_MESSAGES.unavailable) });

    async function call(route, body) {
        const gateway = client();
        if (!gateway || typeof gateway.friends !== 'function') return { ok: false, reason: 'not-configured' };
        return await gateway.friends(route, body, { renew: !active() });
    }

    /** One beat now: presence out, the list back. Overlapping beats share one request. */
    function beat() {
        if (flight) return flight;
        flight = (async () => {
            const now = presence();
            const body = { playing: now.playing === true, sharing: now.sharing === true,
                ...(now.sharing && typeof now.version === 'string' ? { version: now.version } : {}),
                ...(now.sharing && Number.isSafeInteger(now.protocol) ? { protocol: now.protocol } : {}),
                // The host's own Minecraft name, for its friend page (heyaro.app/p/<code>); public, as decision 13 says.
                ...(now.sharing && typeof now.hostName === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(now.hostName) ? { hostName: now.hostName } : {}) };
            const result = await call('presence', body).catch(() => ({ ok: false, reason: 'network' }));
            if (!result.ok) {
                log(`friends: beat failed (${result.code ?? result.reason})`);
                set(view, false);
                return state();
            }
            const next = friendsView(result.json);
            set(next, next !== null);
            return state();
        })().finally(() => { flight = null; });
        return flight;
    }

    return {
        state,
        beat,
        start() {
            if (timer) return;
            void beat();
            timer = timers.setInterval(() => { void beat(); }, FRIENDS_BEAT_MS);
        },
        /** Signed out or quitting: no more beats and no list. */
        stop() {
            if (timer) { timers.clearInterval(timer); timer = null; }
            set(null, true);
        },
        /** A friend action from the window; answers { ok: true, state } or { ok: false, error }. */
        async action(route, body) {
            if (!FRIEND_ACTIONS.includes(route)) return { ok: false, error: 'Invalid request.' };
            const result = await call(route, body).catch(() => ({ ok: false, reason: 'network' }));
            if (!result.ok) return refusal(result);
            if (route === 'search') return { ok: true, results: searchResults(result.json) };
            const next = friendsView(result.json);
            if (next) set(next, true);
            return { ok: true, state: state() };
        },
        /** A guest proof for this player's Aro to enter the friend's shared world, or { ok: false, error }. */
        async guestProof(ref) {
            const result = await call('guest', { ref }).catch(() => ({ ok: false, reason: 'network' }));
            if (!result.ok) return refusal(result);
            const proof = guestProofOf(result.json);
            return proof ? { ok: true, ...proof } : { ok: false, error: FRIEND_MESSAGES.unavailable };
        }
    };
}
