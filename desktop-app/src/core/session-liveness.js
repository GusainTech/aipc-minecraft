/**
 * Liveness checks for a published session (companion-helper session contract,
 * "Consumer validation"). The file is only a hint; this module decides whether
 * the world it names is really there. All inputs are snapshots passed by the
 * caller (process list, TCP rows) plus an injectable status ping, so nothing
 * here spawns, binds or runs at import time.
 */

import { pingServer } from '@companion/minecraft-lan/status-ping.js';
import { isJavaProcessName } from '@companion/minecraft-lan/processes.js';
import { isUnspecifiedAddress } from '@companion/minecraft-lan/netstat.js';

const LOOPBACK = '127.0.0.1';
const PING_TIMEOUT_MS = 2000;
const FILETIME_UNIX_EPOCH = 116444736000000000n;
const FILETIME_TICKS_PER_MS = 10000n;
// startedAt is the time the world was published, not the JVM start (contract:
// "taken when this world was published"). A JVM is therefore always older than
// startedAt, and this is the slack for clock rounding.
const CREATION_SLACK_MS = 5000;

/**
 * Convert a FILETIME string (100 ns ticks since 1601, UTC, as printed by
 * ToFileTimeUtc) to Unix milliseconds. BigInt is used so the 18-digit value
 * never goes through a lossy Number.
 * @param {unknown} text FILETIME as a decimal string.
 * @returns {number|null} Unix milliseconds, or null when the text is not a valid FILETIME.
 */
export function filetimeToMs(text) {
    if (typeof text !== 'string' || !/^\d{1,19}$/.test(text)) {
        return null;
    }
    const ticks = BigInt(text);
    if (ticks < FILETIME_UNIX_EPOCH) {
        return null;
    }
    return Number((ticks - FILETIME_UNIX_EPOCH) / FILETIME_TICKS_PER_MS);
}

/**
 * Check the TCP table for a LISTENING socket on <port> that the pid owns, bound to 127.0.0.1 (a world the
 * Helper opened) or to every address, 0.0.0.0 or :: (a world the player opened to LAN, which the Helper adopts
 * from agent 0.19.2, owner 2026-11-27: the app refused those, so a modded world opened to LAN never reached Aro).
 * The file is refused when another pid also listens on the port or when a listener is bound to one other
 * address (a LAN address, 127.0.0.2).
 * @param {Array<{ local: {address: string, port: number}, state: string, pid: number }>} tcpRows Rows from snapshotTcp.
 * @param {{ port: number, pid: number }} target Port and owning pid.
 * @returns {{ ok: true }|{ ok: false, reason: string }} Result.
 */
export function findGameListener(tcpRows, { port, pid } = {}) {
    const listeners = (Array.isArray(tcpRows) ? tcpRows : [])
        .filter((row) => row?.state === 'LISTENING' && row.local?.port === port);
    if (listeners.length === 0) {
        return { ok: false, reason: 'no-listener' };
    }
    if (listeners.some((row) => row.pid !== pid)) {
        return { ok: false, reason: 'port-owned-by-other-pid' };
    }
    if (listeners.some((row) => row.local.address !== LOOPBACK && !isUnspecifiedAddress(row.local.address))) {
        return { ok: false, reason: 'listener-not-loopback' };
    }
    return { ok: true };
}

/**
 * Whether the version name from a status ping fits the mcVersion in the file.
 * @param {unknown} versionName Version name from the status response.
 * @param {string} mcVersion mcVersion from the session file.
 * @returns {boolean} True for "unknown", an exact match, or a whitespace token match.
 */
export function versionFits(versionName, mcVersion) {
    if (mcVersion === 'unknown') {
        return true;
    }
    if (typeof versionName !== 'string' || typeof mcVersion !== 'string' || mcVersion.length === 0) {
        return false;
    }
    return versionName === mcVersion || versionName.split(/\s+/).includes(mcVersion);
}

/**
 * Check that a published session is really alive: a java/javaw process, a
 * creation time that fits, an unchanged process identity, the pid's own loopback
 * listener and an answering status ping with a fitting version.
 *
 * CreationDate versus startedAt: startedAt is the world publish time, not the
 * JVM start, so "CreationDate matches startedAt" is two checks. (a) The JVM
 * must have been created no later than startedAt + 5 s; a process younger than
 * the file cannot have written it. (b) The caller pins the process identity at
 * the first successful validation, so a reused pid expires the world.
 * @param {object} session Frozen session from parseSessionText.
 * @param {object} options Options.
 * @param {Array<{ pid: number, name: string, createdAt: (string|null) }>} options.processes Process snapshot.
 * @param {Array<object>} options.tcpRows TCP snapshot from snapshotTcp.
 * @param {Function} [options.ping] Status ping, defaults to pingServer.
 * @param {string|null} [options.pinnedCreatedAt] Creation timestamp pinned at the first success.
 * @param {string|null} [options.pinnedProcessStartId] Linux boot-relative start ticks pinned at the first success.
 * @returns {Promise<{ ok: true, createdAt: string, processStartId?: string, version: {name: string, protocol: number} }|{ ok: false, reason: string }>} Result.
 */
export async function checkSessionLiveness(session, { processes, tcpRows, ping = pingServer, pinnedCreatedAt, pinnedProcessStartId } = {}) {
    const proc = checkSessionProcess(session, { processes, pinnedCreatedAt, pinnedProcessStartId });
    if (!proc.ok) {
        return proc;
    }
    const listener = findGameListener(tcpRows, { port: session.port, pid: session.pid });
    if (!listener.ok) {
        return listener;
    }
    let status;
    try {
        status = await ping({ host: LOOPBACK, port: session.port, timeoutMs: PING_TIMEOUT_MS, protocolVersion: -1 });
    } catch {
        return { ok: false, reason: 'ping-failed' };
    }
    if (!versionFits(status?.versionName, session.mcVersion)) {
        return { ok: false, reason: 'version-mismatch' };
    }
    return { ...proc, version: { name: status.versionName, protocol: status.protocol } };
}

/**
 * The process part of the liveness check: the pid is a java/javaw process whose creation time
 * fits the file (see checkSessionLiveness). Also the whole check for a "refused" file, which
 * names no listener.
 * @param {object} session Frozen session from parseSessionText.
 * @param {object} options Options.
 * @param {Array<{ pid: number, name: string, createdAt: (string|null) }>} options.processes Process snapshot.
 * @param {string|null} [options.pinnedCreatedAt] Creation timestamp pinned at the first success.
 * @param {string|null} [options.pinnedProcessStartId] Linux boot-relative start ticks pinned at the first success.
 * @returns {{ ok: true, createdAt: string, processStartId?: string }|{ ok: false, reason: string }} Result.
 */
export function checkSessionProcess(session, { processes, pinnedCreatedAt = null, pinnedProcessStartId = null } = {}) {
    const proc = (Array.isArray(processes) ? processes : []).find((entry) => entry?.pid === session.pid);
    if (!proc) {
        return { ok: false, reason: 'pid-missing' };
    }
    if (proc.inaccessible === true) {
        return { ok: false, reason: 'process-unreadable' };
    }
    const { processStartId } = proc;
    const isJava = processStartId === undefined ? isJavaProcessName(proc.name) : proc.name === 'java';
    if (!isJava) {
        return { ok: false, reason: 'not-java' };
    }
    // On Linux the boot time in wall-clock units can shift after clock correction.
    const createdAt = pinnedProcessStartId !== null ? (pinnedCreatedAt ?? proc.createdAt) : proc.createdAt;
    const createdMs = filetimeToMs(createdAt);
    if (createdMs === null) {
        return { ok: false, reason: 'no-creation-time' };
    }
    const identityChanged = pinnedProcessStartId !== null
        ? pinnedProcessStartId !== processStartId
        : pinnedCreatedAt !== null && pinnedCreatedAt !== proc.createdAt;
    if (identityChanged) {
        return { ok: false, reason: 'pid-reused' };
    }
    if (createdMs > session.startedAtMs + CREATION_SLACK_MS) {
        return { ok: false, reason: 'process-newer-than-session' };
    }
    return { ok: true, createdAt, ...(processStartId === undefined ? {} : { processStartId }) };
}
