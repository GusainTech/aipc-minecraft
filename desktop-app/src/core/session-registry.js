/**
 * Reader for the session files that companion-helper.jar writes
 * (<dir>/<pid>.json, schema 1; see companion-helper/docs/session-contract.md).
 * This module only parses and reads files. It never writes, renames or deletes
 * anything in the sessions directory; the friend-share consent files there (share-<pid>.json)
 * belong to src/core/friend-share.js and the friends' Aro lists (aro-guests-<pid>.json) to
 * src/core/aro-guests.js, and neither passes isSessionFileName. The directory is an
 * argument (the caller picks the default), the file system and the sleep function are injectable,
 * and nothing runs at import time.
 */

import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

export const SESSION_SCHEMA = 1;
export const MAX_SESSION_FILE_BYTES = 4096;
// Why Helper 0.4.0+ left a world closed ("refused" state): a world-sharing mod (e4mc, e4all, World
// Host), another mod's hook on the listener, or a check that could not finish.
export const REFUSAL_REASONS = Object.freeze(['tunnel-mod', 'listener-hooked', 'mod-check-failed']);
export const MAX_REFUSAL_MODS = 8;
// Helper 0.6.0+ on a mod loader: the bridge on the world's listener asks every loopback login the
// aro:hello question (docs/modpack-stage2-design.md). Only this exact value turns it on here.
export const BRIDGE_VERSION = 1;
export const BRIDGE_READY = 'ready';
const MOD_ID = /^[a-z0-9_.-]{1,64}$/;
// A published world the player chose to share with friends (F-discovery-friend-share) carries the
// share block the Helper reports: through which mod, its state and the address friends type.
export const SHARE_VIA = 'e4mc';
export const SHARE_STATES = Object.freeze(['starting', 'live', 'unhealthy', 'stopped']);
// At least three lowercase labels (word-word.<relay>.<domain>), 253 characters at most.
const SHARE_ADDRESS = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){2,}$/;
// v2 acknowledges synchronous connection-bound authentication, not the old v1 polling spike.
export const RELAY_GUARD_VERSION = 2;
// A fresh consent id is acknowledged only after the Helper enables its relay guard.
export const RELAY_REQUEST_ID = /^[a-f0-9]{32}$/;

// No leading zeros: "01234.json" would map to the same pid as "1234.json".
const FILE_NAME_PATTERN = /^[1-9]\d*\.json$/;
const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
// Printable ASCII only, for the short machine-ish fields.
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
// Instant.toString() output: seconds always present, 0-9 fraction digits, Z.
// A numeric offset is accepted too. A string without any zone is refused,
// because Date.parse would read it as local time.
const ISO_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

const defaultSleep = (ms) => new Promise((resolve) => {
    setTimeout(resolve, ms);
});

/**
 * True for "<digits>.json" (no leading zero) and nothing else (so *.tmp files and any other
 * name are ignored).
 * @param {unknown} name Directory entry name.
 * @returns {boolean} Whether the name can be a session file.
 */
export function isSessionFileName(name) {
    return typeof name === 'string' && FILE_NAME_PATTERN.test(name);
}

function parseStartedAt(text) {
    const match = ISO_TIMESTAMP.exec(text);
    if (!match) {
        return null;
    }
    // Date.parse is only guaranteed for 3 fraction digits; the agent writes 3,
    // 6 or 9. Normalize to exactly 3 (truncate, never round).
    const fraction = (match[2] ?? '').padEnd(3, '0').slice(0, 3);
    const ms = Date.parse(`${match[1]}.${fraction}${match[3]}`);
    return Number.isFinite(ms) ? ms : null;
}

const HOST_NAME_SHA256 = /^[0-9a-f]{64}$/;

/**
 * The share block of a published session, or null when it is absent or anything about it is off
 * (another mod, an unknown state, an address that is not a plain lowercase host name). Only the
 * three known fields are copied; a missing address reads as null. A bad block is ignored, never
 * a reason to refuse the session: the world itself stays valid.
 * @param {unknown} value The file's share value.
 * @returns {{ via: string, state: string, address: string|null }|null} A frozen copy, or null.
 */
export function parseShareBlock(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    if (value.via !== SHARE_VIA || !SHARE_STATES.includes(value.state)) {
        return null;
    }
    const address = value.address ?? null;
    if (address !== null && (typeof address !== 'string' || address.length > 253 || !SHARE_ADDRESS.test(address))) {
        return null;
    }
    return Object.freeze({ via: value.via, state: value.state, address });
}

/**
 * Validate the Helper's own-relay capability and acknowledgement. Old or malformed blocks do not
 * permit sharing; they do not invalidate the local world. Never forward extra session fields.
 * @param {unknown} value Session relay block.
 * Helper 0.16.0 adds the host's Minecraft name while the guard is on (friends' server lists); a malformed name is left
 * out, never the block.
 * @returns {{ version: number, requestId: string|null, guarded: boolean, hostName?: string }|null} Validated copy.
 */
export function parseRelayBlock(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== RELAY_GUARD_VERSION
        || typeof value.guarded !== 'boolean') return null;
    const requestId = value.requestId;
    if (requestId !== null && (typeof requestId !== 'string' || !RELAY_REQUEST_ID.test(requestId))) return null;
    if (value.guarded !== (requestId !== null)) return null;
    const hostName = value.guarded && typeof value.hostName === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(value.hostName) ? value.hostName : null;
    return Object.freeze({ version: RELAY_GUARD_VERSION, requestId, guarded: value.guarded, ...(hostName ? { hostName } : {}) });
}

/**
 * Parse and validate the text of one session file.
 * @param {string} text File text (a leading BOM is removed).
 * @param {{ fileName: string }} options Name of the file the text came from.
 * @returns {{ ok: true, session: object }|{ ok: false, reason: string }} Result.
 */
function bridgeReady(bridge) {
    return bridge !== null && typeof bridge === 'object' && !Array.isArray(bridge)
        && bridge.version === BRIDGE_VERSION && bridge.state === BRIDGE_READY;
}

export function parseSessionText(text, { fileName } = {}) {
    if (!isSessionFileName(fileName)) {
        return { ok: false, reason: 'bad-file-name' };
    }
    let body = String(text ?? '');
    if (body.charCodeAt(0) === 0xFEFF) {
        body = body.slice(1);
    }
    if (body.trim().length === 0) {
        return { ok: false, reason: 'empty' };
    }
    let data;
    try {
        data = JSON.parse(body);
    } catch {
        return { ok: false, reason: 'invalid-json' };
    }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, reason: 'not-an-object' };
    }
    if (data.schema !== SESSION_SCHEMA) {
        return { ok: false, reason: 'bad-schema' };
    }
    if (!Number.isSafeInteger(data.pid) || data.pid <= 0 || `${data.pid}.json` !== fileName) {
        return { ok: false, reason: 'pid-mismatch' };
    }
    if (data.host !== '127.0.0.1') {
        return { ok: false, reason: 'bad-host' };
    }
    // A refused world was never opened, so its file carries port 0; every other state names a real port.
    const refused = data.state === 'refused';
    if (refused ? data.port !== 0 : (!Number.isInteger(data.port) || data.port < 1024 || data.port > 65535)) {
        return { ok: false, reason: 'bad-port' };
    }
    if (data.state !== 'published' && data.state !== 'closed' && !refused) {
        return { ok: false, reason: 'bad-state' };
    }
    if (refused && !REFUSAL_REASONS.includes(data.reason)) {
        return { ok: false, reason: 'bad-reason' };
    }
    if (refused && (!Array.isArray(data.mods) || data.mods.length > MAX_REFUSAL_MODS
        || !data.mods.every((id) => typeof id === 'string' && MOD_ID.test(id)))) {
        return { ok: false, reason: 'bad-mods' };
    }
    if (typeof data.mcVersion !== 'string' || data.mcVersion.length > 64 || !PRINTABLE_ASCII.test(data.mcVersion)) {
        return { ok: false, reason: 'bad-mc-version' };
    }
    if (typeof data.loader !== 'string' || data.loader.length > 64 || !PRINTABLE_ASCII.test(data.loader)) {
        return { ok: false, reason: 'bad-loader' };
    }
    if (data.world !== null && typeof data.world !== 'string') {
        return { ok: false, reason: 'bad-world' };
    }
    if (typeof data.agentVersion !== 'string' || data.agentVersion.length > 32 || !PRINTABLE_ASCII.test(data.agentVersion)) {
        return { ok: false, reason: 'bad-agent-version' };
    }
    const startedAtMs = typeof data.startedAt === 'string' ? parseStartedAt(data.startedAt) : null;
    if (startedAtMs === null) {
        return { ok: false, reason: 'bad-started-at' };
    }
    // The world name is display text: remove control characters and cap it at
    // 128 characters instead of refusing a world with a long name.
    let world = null;
    if (typeof data.world === 'string') {
        const cleaned = Array.from(data.world.replace(CONTROL_CHARS, '')).slice(0, 128).join('');
        world = cleaned.length > 0 ? cleaned : null;
    }
    // Only an opened world can be shared; a share block on any other state is ignored.
    const share = data.state === 'published' && data.share !== undefined ? parseShareBlock(data.share) : null;
    const relay = data.state === 'published' && !share ? parseRelayBlock(data.relay) : null;
    return {
        ok: true,
        session: Object.freeze({
            schema: SESSION_SCHEMA,
            pid: data.pid,
            host: data.host,
            port: data.port,
            mcVersion: data.mcVersion,
            loader: data.loader,
            world,
            agentVersion: data.agentVersion,
            startedAt: data.startedAt,
            startedAtMs,
            state: data.state,
            ...(refused ? { reason: data.reason, mods: Object.freeze([...new Set(data.mods)]) } : {}),
            // Anything but a ready bridge of the known version reads as no bridge; it never refuses the file.
            ...(!refused && data.nemesisSpawn === 1 ? { nemesisSpawn: 1 } : {}),
            ...(!refused && bridgeReady(data.bridge) ? { bridge: BRIDGE_READY } : {}),
            // Helper 0.11.0+: SHA-256 of the host's lower-case name, for the host-name guard when the world's
            // status hides names. Anything but 64 lower-case hex digits reads as absent; it never refuses the file.
            ...(!refused && typeof data.hostNameSha256 === 'string' && HOST_NAME_SHA256.test(data.hostNameSha256)
                ? { hostNameSha256: data.hostNameSha256 } : {}),
            ...(share ? { share } : {}),
            ...(relay ? { relay } : {})
        })
    };
}

/**
 * List the session files in a directory, sorted by pid. A missing directory
 * gives an empty list.
 * @param {{ dir: string, fsImpl?: object }} options Directory and fs override (promises API).
 * @returns {Promise<string[]>} File names that pass isSessionFileName.
 */
export async function listSessionFiles({ dir, fsImpl = fsPromises } = {}) {
    let names;
    try {
        names = await fsImpl.readdir(dir);
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            return [];
        }
        throw error;
    }
    return names
        .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
        .filter(isSessionFileName)
        .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
}

/**
 * Read one session file. Missing files, links, non-files and oversized files
 * fail at once. Momentary lock errors, empty text and truncated JSON are
 * retried after a short sleep and then reported with transient: true. The file
 * is read with plain fs calls (libuv opens with share-delete on Windows, so the
 * agent's rename is not blocked) and is not held open.
 * @param {object} options Options.
 * @param {string} options.dir Sessions directory.
 * @param {string} options.name File name (<digits>.json).
 * @param {object} [options.fsImpl] fs promises override.
 * @param {Function} [options.sleep] Sleep override, called with milliseconds.
 * @param {number} [options.retries] Extra attempts after the first one.
 * @param {number} [options.retryDelayMs] Wait between attempts.
 * @returns {Promise<{ ok: true, session: object, mtimeMs: number, size: number }|{ ok: false, reason: string, transient?: boolean }>} Result.
 */
export async function readSessionFile({
    dir,
    name,
    fsImpl = fsPromises,
    sleep = defaultSleep,
    retries = 3,
    retryDelayMs = 75
} = {}) {
    if (!isSessionFileName(name)) {
        return { ok: false, reason: 'bad-file-name' };
    }
    const file = path.join(dir, name);
    let last = { ok: false, reason: 'unreadable', transient: true };
    for (let attempt = 0; attempt <= retries; attempt += 1) {
        if (attempt > 0) {
            await sleep(retryDelayMs);
        }
        let stat;
        let raw;
        try {
            stat = await fsImpl.lstat(file);
            if (stat.isSymbolicLink() || !stat.isFile()) {
                return { ok: false, reason: 'not-a-file' };
            }
            if (stat.size > MAX_SESSION_FILE_BYTES) {
                return { ok: false, reason: 'too-large' };
            }
            raw = await fsImpl.readFile(file);
        } catch (error) {
            if (error?.code === 'ENOENT') {
                return { ok: false, reason: 'missing' };
            }
            if (RETRYABLE_FS_CODES.has(error?.code)) {
                last = { ok: false, reason: `locked:${error.code}`, transient: true };
                continue;
            }
            return { ok: false, reason: `read-error:${error?.code ?? 'unknown'}` };
        }
        const bytes = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.length;
        if (bytes > MAX_SESSION_FILE_BYTES) {
            return { ok: false, reason: 'too-large' };
        }
        const parsed = parseSessionText(typeof raw === 'string' ? raw : raw.toString('utf8'), { fileName: name });
        if (parsed.ok) {
            return { ok: true, session: parsed.session, mtimeMs: stat.mtimeMs, size: stat.size };
        }
        if (parsed.reason === 'empty' || parsed.reason === 'invalid-json') {
            last = { ok: false, reason: parsed.reason, transient: true };
            continue;
        }
        return { ok: false, reason: parsed.reason };
    }
    return last;
}
