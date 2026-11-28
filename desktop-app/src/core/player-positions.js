/**
 * Where the players of an open world are, as the Helper inside the player's game reports them
 * (companion-helper docs/session-contract.md, "Player positions"): `<pid>.players.json` beside the
 * session files, rewritten about once a second while more than one player is in the world.
 *
 * The app only reads the file and hands each new report to the engine, so Aro can go to a player
 * whose body the server does not send it (beyond about 192 blocks) on every Minecraft version. Like a
 * session file it is a hint: any program of this Windows user could write one. It is read only for
 * the one process that owns the listener of the world Aro joined, and all it can do is tell Aro where
 * to walk. Positions are never logged, stored or sent anywhere but the engine. Never imports
 * electron, never writes, renames or deletes anything in the sessions directory, and runs nothing at
 * import.
 */

import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { isLoopbackAddress, isUnspecifiedAddress, snapshotTcp as tcpSnapshot } from '@companion/minecraft-lan/netstat.js';

// The Helper writes once a second (its poll interval); reading as often never misses a report by more than one.
export const PLAYER_POSITIONS_POLL_MS = 1000;
export const MAX_PLAYER_POSITIONS_BYTES = 16 * 1024;
export const MAX_REPORTED_PLAYERS = 64;
// The game keeps every player within 30,000,000 blocks of the origin.
export const COORDINATE_LIMIT = 30_000_000;
// Polls between tries to find the game process while it is unknown: each try is one netstat run.
export const PID_LOOKUP_EVERY = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A resource location, for example minecraft:the_nether.
const DIMENSION = /^[a-z0-9_.-]{1,64}:[a-z0-9_./-]{1,128}$/;

const fail = (reason) => ({ ok: false, reason });
const coordinate = (value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= COORDINATE_LIMIT;

export function playerPositionsFileName(pid) {
    return `${pid}.players.json`;
}

/**
 * Parses and validates one report. One bad player refuses the whole file: a half-read report could
 * place a player in the wrong dimension.
 * @param {string} text File text.
 * @param {{ pid: number }} expected The game process the file must name.
 * @returns {{ ok: true, report: { at: number, players: Array<object> } } | { ok: false, reason: string }}
 */
export function parsePlayerPositions(text, { pid } = {}) {
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        return fail(String(text).trim() === '' ? 'empty' : 'invalid-json');
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return fail('not-an-object');
    if (value.schema !== 1) return fail('bad-schema');
    if (!Number.isSafeInteger(value.pid) || value.pid !== pid) return fail('bad-pid');
    if (!Number.isSafeInteger(value.at) || value.at <= 0) return fail('bad-time');
    if (!Array.isArray(value.players) || value.players.length > MAX_REPORTED_PLAYERS) return fail('bad-players');
    const players = [];
    for (const player of value.players) {
        if (player === null || typeof player !== 'object' || typeof player.uuid !== 'string' || !UUID.test(player.uuid)
            || !coordinate(player.x) || !coordinate(player.y) || !coordinate(player.z)
            || typeof player.dimension !== 'string' || !DIMENSION.test(player.dimension)) {
            return fail('bad-player');
        }
        players.push({ uuid: player.uuid.toLowerCase(), x: player.x, y: player.y, z: player.z, dimension: player.dimension,
            ...(Number.isSafeInteger(player.deaths) && player.deaths >= 0 && player.deaths <= 2147483647 ? { deaths: player.deaths } : {}) });
    }
    return { ok: true, report: { at: value.at, players } };
}

/**
 * Reads the report of one game process. A missing file is the usual case (no Helper in that game, an
 * older Helper, or the player is alone in the world); a file the Helper is replacing reads as
 * 'unreadable' and the next poll tries again.
 * @param {{ dir: string, pid: number, fsImpl?: object }} options Sessions directory and game process.
 * @returns {Promise<{ ok: true, report: object } | { ok: false, reason: string }>} The report or why not.
 */
export async function readPlayerPositions({ dir, pid, fsImpl = fsPromises } = {}) {
    if (typeof dir !== 'string' || !dir || !Number.isSafeInteger(pid) || pid <= 0) return fail('bad-request');
    const file = path.join(dir, playerPositionsFileName(pid));
    try {
        // lstat: a link is not followed, so it is never a file here.
        const stat = await fsImpl.lstat(file);
        if (!stat.isFile()) return fail('not-a-file');
        if (stat.size > MAX_PLAYER_POSITIONS_BYTES) return fail('too-large');
        const raw = await fsImpl.readFile(file);
        if (raw.length > MAX_PLAYER_POSITIONS_BYTES) return fail('too-large');
        return parsePlayerPositions(typeof raw === 'string' ? raw : raw.toString('utf8'), { pid });
    } catch (error) {
        return fail(error?.code === 'ENOENT' ? 'missing' : 'unreadable');
    }
}

/**
 * The one process listening on this PC's `port` (loopback or every address), or null when there is
 * none or more than one. A Helper world and an Open to LAN world are found the same way, as their
 * save is (src/core/local-world.js).
 * @param {number} port World port.
 * @param {{ snapshotTcp?: Function }} [options] TCP snapshot override.
 * @returns {Promise<number | null>} The process id.
 */
export async function findListenerPid(port, { snapshotTcp = () => tcpSnapshot() } = {}) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const rows = await snapshotTcp();
    const owners = new Set((Array.isArray(rows) ? rows : [])
        .filter((row) => row?.state === 'LISTENING' && row.local?.port === port
            && (isLoopbackAddress(row.local.address) || isUnspecifiedAddress(row.local.address)))
        .map((row) => row.pid)
        .filter((pid) => Number.isSafeInteger(pid) && pid > 0));
    return owners.size === 1 ? [...owners][0] : null;
}

/**
 * Polls the report of the game that hosts the world on `port` and calls `onReport({ at, players })`
 * for each one newer than the last. Nothing is reported while there is no file; the engine drops a
 * position that is no longer refreshed by itself. Never throws; `close()` ends it.
 * @param {object} options Options.
 * @param {string} options.dir Sessions directory (the caller resolves it).
 * @param {number} options.port The world's port on this PC.
 * @param {Function} options.onReport Receives each new report.
 * @param {number} [options.pollMs] Poll interval.
 * @param {object} [options.fsImpl] fs promises override.
 * @param {Function} [options.findPid] Listener lookup, defaults to findListenerPid.
 * @param {{ setInterval: Function, clearInterval: Function }} [options.timers] Timer override.
 * @returns {{ poll: Function, close: Function }} The running feed.
 */
export function startHostPlayerFeed({
    dir,
    port,
    onReport,
    pollMs = PLAYER_POSITIONS_POLL_MS,
    fsImpl = fsPromises,
    findPid = findListenerPid,
    timers = { setInterval, clearInterval }
} = {}) {
    let pid = null;
    let closed = false;
    let busy = false;
    let lastAt = 0;
    let sinceLookup = PID_LOOKUP_EVERY;

    // Single-flight: a poll while one runs returns at once.
    async function poll() {
        if (closed || busy) return;
        busy = true;
        try {
            if (pid === null) {
                sinceLookup += 1;
                if (sinceLookup <= PID_LOOKUP_EVERY) return;
                sinceLookup = 0;
                pid = await findPid(port);
                if (pid === null || closed) return;
            }
            const result = await readPlayerPositions({ dir, pid, fsImpl });
            if (closed || !result.ok || result.report.at <= lastAt) return;
            lastAt = result.report.at;
            onReport(result.report);
        } catch {
            // A failed lookup, read or receiver: the next poll tries again.
        } finally {
            busy = false;
        }
    }

    const timer = timers.setInterval(() => {
        void poll();
    }, pollMs);
    timer?.unref?.();
    void poll();
    return {
        poll,
        close() {
            closed = true;
            timers.clearInterval(timer);
        }
    };
}
