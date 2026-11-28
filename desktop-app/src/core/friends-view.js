/**
 * Aro friends (docs/multiplayer-launch-plan.md 2.1, 2.5): the server's friends list (POST /account/friends, the
 * server's friends.js) checked before anything shows it. Entries that do not fit are dropped one by one; an answer
 * that is not a list at all reads as null. Friends are named by ref (fr_ + 24 hex), never by an account id.
 */
import { createHash } from 'node:crypto';
import { isAppearance, normalizeInviteWorld, normalizeNickname } from '@companion/protocol';

export const FRIEND_REF = /^fr_[0-9a-f]{24}$/;
export const FRIEND_STATUSES = Object.freeze(['offline', 'online', 'playing', 'invited', 'sharing']);
const INVITE_ID = /^[0-9a-f]{16}$/;
const ADDRESS = /^(?:[a-z0-9]{6}|[a-z0-9]{1,12}-[a-z0-9]{4})\.[a-z0-9.-]{3,240}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/;
const LIST_MAX = 500;
const MC_NAME = /^[A-Za-z0-9_]{1,16}$/;
const WORLD_AROS_MAX = 16;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const time = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const protocolOf = (value) => (Number.isSafeInteger(value) && value > 0 && value < 2 ** 31 ? value : null);

function person(value) {
    if (!object(value) || typeof value.ref !== 'string' || !FRIEND_REF.test(value.ref)) return null;
    const nickname = typeof value.nickname === 'string' && normalizeNickname(value.nickname) === value.nickname ? value.nickname : null;
    return { ref: value.ref, nickname, appearance: isAppearance(value.appearance) ? { ...value.appearance } : null };
}

// A shared world: its address, version and protocol, and who is who there for this player's Aro (Bring my Aro): the
// host's Minecraft name and the Aros' names (the host's and other friends').
function sharingOf(value) {
    if (!object(value) || typeof value.address !== 'string' || !ADDRESS.test(value.address)) return null;
    return { address: value.address, version: typeof value.version === 'string' && VERSION.test(value.version) ? value.version : null,
        protocol: protocolOf(value.protocol), hostName: typeof value.hostName === 'string' && MC_NAME.test(value.hostName) ? value.hostName : null,
        aros: (Array.isArray(value.aros) ? value.aros : []).filter((name) => typeof name === 'string' && MC_NAME.test(name)).slice(0, WORLD_AROS_MAX) };
}

/**
 * Who is who in a friend's shared world for this player's Aro there (Bring my Aro; multiplayer roles): the world owner as
 * the hash of the host's Minecraft name in any case (the Helper's form, never the name itself) and the other Aros, never
 * this Aro's own name. Null when the share names neither. The engine's receiveWorldRoles takes it as it is. It names no
 * inviter (inviter_sha256): the guest's own Minecraft name is not known here, so in a friend's world Aro treats every
 * player as one who did not invite it (decide.prompt.md).
 * @param {{ hostName?: string|null, aros?: string[] }|null} sharing A checked sharing entry (sharingOf).
 * @param {string} ownName The name this player's Aro plays under there.
 * @returns {{ owner_sha256: string|null, aros: string[] }|null}
 */
export function guestWorldRoles(sharing, ownName) {
    const owner = typeof sharing?.hostName === 'string' && MC_NAME.test(sharing.hostName)
        ? createHash('sha256').update(sharing.hostName.toLowerCase(), 'utf8').digest('hex') : null;
    const own = String(ownName ?? '').toLowerCase();
    const aros = (Array.isArray(sharing?.aros) ? sharing.aros : []).filter((name) => typeof name === 'string' && MC_NAME.test(name) && name.toLowerCase() !== own);
    return owner || aros.length ? { owner_sha256: owner, aros } : null;
}

function friend(value) {
    const base = person(value);
    if (!base || !FRIEND_STATUSES.includes(value.status)) return null;
    const sharing = value.status === 'sharing' ? sharingOf(value.sharing) : null;
    return { ...base, status: value.status === 'sharing' && !sharing ? 'playing' : value.status, sharing };
}

function request(value) {
    const base = person(value);
    return base ? { ...base, at: time(value.at) } : null;
}

function invite(value) {
    const base = person(value);
    if (!base || typeof value.id !== 'string' || !INVITE_ID.test(value.id) || normalizeInviteWorld(value.world) !== value.world
        || typeof value.version !== 'string' || !VERSION.test(value.version)) return null;
    return { ...base, id: value.id, world: value.world, version: value.version,
        address: typeof value.address === 'string' && ADDRESS.test(value.address) ? value.address : null, at: time(value.at), expires: time(value.expires) };
}

const listOf = (value, check) => (Array.isArray(value) ? value.slice(0, LIST_MAX).map(check).filter(Boolean) : []);

/**
 * @param {unknown} json The server's answer.
 * @returns {{ me: { ref: string, nickname: string|null }, friends: object[], requests: { incoming: object[], outgoing: object[] },
 *     invites: { incoming: object[], outgoing: object[] } } | null}
 */
export function friendsView(json) {
    if (!object(json) || !object(json.me) || typeof json.me.ref !== 'string' || !FRIEND_REF.test(json.me.ref)) return null;
    const nickname = typeof json.me.nickname === 'string' && normalizeNickname(json.me.nickname) === json.me.nickname ? json.me.nickname : null;
    return {
        me: { ref: json.me.ref, nickname },
        friends: listOf(json.friends, friend),
        requests: { incoming: listOf(json.requests?.incoming, request), outgoing: listOf(json.requests?.outgoing, request) },
        invites: { incoming: listOf(json.invites?.incoming, invite), outgoing: listOf(json.invites?.outgoing, invite) }
    };
}

const SEARCH_STATES = Object.freeze(['friend', 'requested', 'requested_you', 'none']);
const MASKED_EMAIL = /^[^\s@]\*\*\*@[^\s@]{1,253}$/;

/**
 * Nickname search results (POST /account/friends/search): { ref, nickname, appearance, state, email? } each.
 * @param {unknown} json The server's answer.
 * @returns {object[]}
 */
export function searchResults(json) {
    return listOf(object(json) ? json.results : null, (value) => {
        const base = person(value);
        if (!base || !base.nickname) return null;
        return { ...base, state: SEARCH_STATES.includes(value.state) ? value.state : 'none',
            ...(typeof value.email === 'string' && MASKED_EMAIL.test(value.email) ? { email: value.email } : {}) };
    });
}

/**
 * A guest proof answer (POST /account/friends/guest), or null.
 * @param {unknown} json The server's answer.
 * @returns {{ proof: string, relay: { host: string, port: number, secure: true }, ttlSeconds: number, name: string } | null}
 */
export function guestProofOf(json) {
    const relay = object(json) && object(json.relay) ? json.relay : null;
    if (!relay || typeof json.proof !== 'string' || !/^[A-Za-z0-9_-]{1,900}\.[A-Za-z0-9_-]{43}$/.test(json.proof)
        || typeof relay.host !== 'string' || !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(relay.host)
        || !Number.isSafeInteger(relay.port) || relay.port < 1 || relay.port > 65535 || relay.secure !== true
        || !Number.isSafeInteger(json.ttlSeconds) || json.ttlSeconds < 30 || json.ttlSeconds > 3600
        || typeof json.name !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(json.name)) return null;
    return { proof: json.proof, relay: { host: relay.host, port: relay.port, secure: true }, ttlSeconds: json.ttlSeconds, name: json.name };
}
