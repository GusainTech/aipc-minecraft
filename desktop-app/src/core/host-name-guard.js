// Host-name guard: detect a companion name that collides with the host's player name.
//
// Pure module: synchronous, no imports, no I/O and no electron import, so it can
// be unit tested in Node. services.js runs it before every invitation.
//
// Why: the vanilla 26.3 integrated server hands a joining client whose requested
// name equals the host's name (case-insensitive) the host's own profile, with no
// check (ServerLoginPacketListenerImpl.handleHello). The companion must never use the
// host's name. The guard looks for the companion's name in the `players.sample` list of
// the server-list-ping status response.
//
// Residual risks:
// - A player shows up as the anonymous player (id 00000000-0000-0000-0000-000000000000,
//   name "Anonymous Player") for about 5 s after joining, and always while its
//   "Allow Server Listings" is off, so the host's real name is not visible.
//   The result is 'unknown' / 'anonymous'.
// - The sample is capped (12 entries in vanilla). With more players online than
//   sample entries, the host may be missing. The result is 'unknown' /
//   'partial-sample'.
// - A status with players.online 0 and an empty or missing sample checks no name
//   at all. An integrated server always has its host online, so this means the
//   status is stale or incomplete (seen right after publishing a 26.3 helper
//   world). The result is 'unknown' / 'empty-sample'; callers should re-poll the
//   status after a few seconds or refuse, never treat it as clear.
// - The check is point-in-time: the host can join after the ping. Run it right
//   before the companion joins.
// - Helper 0.11.0+ writes the host's name hash into the session file (hostNameSha256).
//   When the status cannot name the host (anonymous, empty or partial sample, no
//   sample), checkHostNameHash decides from that hash instead (services.js).

export const ANONYMOUS_PLAYER_ID = '00000000-0000-0000-0000-000000000000';
export const ANONYMOUS_PLAYER_NAME = 'Anonymous Player';
export const MAX_SAMPLE_ENTRIES_CHECKED = 64;
// A Minecraft player name.
export const PLAYER_NAME_PATTERN = /^[A-Za-z0-9_]{1,16}$/;

function result(kind, conflictingName, reason, checked) {
    return Object.freeze({ kind, conflictingName, reason, checked });
}

function unknown(reason, checked) {
    return result('unknown', null, reason, checked);
}

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Compare two player names the way the vanilla server does: case-insensitive.
 * Uses toLowerCase, not toLocaleLowerCase, so the locale never changes the result
 * (for example the Turkish dotted i).
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean} true only when both are strings and equal ignoring case
 */
export function isSamePlayerName(a, b) {
    return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

/**
 * Check whether the companion's name collides with a player in the status sample.
 * Throws a TypeError for an invalid companionName; odd status input never throws.
 * @param {unknown} status server-list-ping status response, as an object or a JSON string
 * @param {string} companionName
 * @returns {Readonly<{kind: 'conflict', conflictingName: string, reason: null, checked: number}>
 *   | Readonly<{kind: 'clear', conflictingName: null, reason: null, checked: number}>
 *   | Readonly<{kind: 'unknown', conflictingName: null, reason: 'no-status'|'no-players'|'no-sample'|'anonymous'|'partial-sample'|'empty-sample', checked: number}>}
 */
export function checkHostNameConflict(status, companionName) {
    if (typeof companionName !== 'string' || !PLAYER_NAME_PATTERN.test(companionName)) {
        throw new TypeError('companionName must be 1-16 characters of A-Z a-z 0-9 _');
    }

    let parsed = status;
    if (typeof status === 'string') {
        try {
            parsed = JSON.parse(status);
        } catch (_err) {
            return unknown('no-status', 0);
        }
    }
    if (!isPlainObject(parsed)) {
        return unknown('no-status', 0);
    }

    const players = parsed.players;
    if (!isPlainObject(players)) {
        return unknown('no-players', 0);
    }

    const sample = Array.isArray(players.sample)
        ? players.sample.slice(0, MAX_SAMPLE_ENTRIES_CHECKED)
        : null;

    let checked = 0;
    let anonymous = 0;
    let real = 0;
    if (sample !== null) {
        for (const entry of sample) {
            if (!isPlainObject(entry) || typeof entry.name !== 'string') {
                continue;
            }
            checked += 1;
            if (isSamePlayerName(entry.name, companionName)) {
                return result('conflict', entry.name, null, checked);
            }
            if (entry.id === ANONYMOUS_PLAYER_ID || entry.name === ANONYMOUS_PLAYER_NAME) {
                anonymous += 1;
            } else {
                real += 1;
            }
        }
    }

    const online = Number.isInteger(players.online) && players.online >= 0 ? players.online : null;

    // 'clear' needs positive evidence: at least one real (non-anonymous) name was
    // checked and the real names cover players.online. An integrated server always
    // has its host online, so online 0 with no real name means the status is stale
    // or incomplete (seen on a freshly published 26.3 helper world), not "nobody
    // is here".
    if (sample === null) {
        return online === 0 ? unknown('empty-sample', 0) : unknown('no-sample', 0);
    }
    if (anonymous > 0) {
        return unknown('anonymous', checked);
    }
    if (real === 0 && online === 0) {
        return unknown('empty-sample', checked);
    }
    if (online === null || real < online) {
        return unknown('partial-sample', checked);
    }
    return result('clear', null, null, checked);
}

/**
 * Decide from the Helper's host name hash (SHA-256 of the host's lower-case name)
 * when the status cannot: `companionNameSha256` is the same hash of the
 * companion's name. Pure; the caller hashes.
 * @returns {Readonly<{kind: 'conflict'|'clear', conflictingName: null, reason: 'session-host', checked: 1}>|null}
 *   null when either hash is missing or malformed.
 */
export function checkHostNameHash(hostNameSha256, companionNameSha256) {
    const hex = /^[0-9a-f]{64}$/;
    if (typeof hostNameSha256 !== 'string' || typeof companionNameSha256 !== 'string'
        || !hex.test(hostNameSha256) || !hex.test(companionNameSha256)) {
        return null;
    }
    return result(hostNameSha256 === companionNameSha256 ? 'conflict' : 'clear', null, 'session-host', 1);
}
