/**
 * The player's consent to share one world with friends through e4mc (F-discovery-friend-share,
 * design docs/e4mc-friend-play-design.md, phase 1). The Helper opens a world it refused for e4mc
 * only while <sessionsDir>/share-<pid>.json names that game's pid and the startedAt of the session
 * file the app is showing. With the friends' Aro lists (aro-guests.js) these are the app's only writes in the
 * sessions directory: one small file per game, written through a temp file and a rename, and deleted to stop sharing. Session files
 * (<pid>.json) are never touched. The file system and the random suffix are injectable; nothing
 * runs at import time.
 */

import { promises as fsPromises } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { RELAY_REQUEST_ID, SHARE_VIA } from './session-registry.js';

export const SHARE_CONSENT_SCHEMA = 1;
// The Helper reads at most this much; the file is far smaller.
export const MAX_SHARE_CONSENT_BYTES = 1024;
const SHARE_FILE_PATTERN = /^share-[1-9]\d*\.json$/;
// e4mc (the Helper opens a world it refused) or the app's own friend relay (src/core/friend-relay-share.js: the world
// is open as usual and the Helper turns its guard on).
export const CONSENT_VIAS = Object.freeze([SHARE_VIA, 'relay']);
const PRINTABLE_ASCII = /^[\x20-\x7e]{1,64}$/;
const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 50;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * True for "share-<digits>.json" (no leading zero) only.
 * @param {unknown} name Directory entry name.
 * @returns {boolean} Whether the name is a consent file name.
 */
export function isShareFileName(name) {
    return typeof name === 'string' && SHARE_FILE_PATTERN.test(name);
}

function checkPid(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError('A share needs a game process id.');
}

/**
 * @param {number} pid Game process id.
 * @returns {string} The consent file name for that pid.
 */
export function shareFileName(pid) {
    checkPid(pid);
    return `share-${pid}.json`;
}

/**
 * The consent file's text: schema, pid, the session file's startedAt and the way friends come in.
 * @param {{ pid: number, startedAt: string, via?: string, requestId?: string }} target The session the player chose to share.
 * @returns {string} UTF-8 JSON under MAX_SHARE_CONSENT_BYTES.
 */
export function shareConsentText({ pid, startedAt, via = SHARE_VIA, requestId } = {}) {
    checkPid(pid);
    if (typeof startedAt !== 'string' || !PRINTABLE_ASCII.test(startedAt)) throw new TypeError('A share needs the session start time.');
    if (!CONSENT_VIAS.includes(via)) throw new TypeError('A share needs a known way in.');
    if (via === 'relay' && (typeof requestId !== 'string' || !RELAY_REQUEST_ID.test(requestId))) {
        throw new TypeError('A relay share needs a fresh request id.');
    }
    const text = JSON.stringify({ schema: SHARE_CONSENT_SCHEMA, pid, startedAt, via, ...(via === 'relay' ? { requestId } : {}) });
    if (Buffer.byteLength(text, 'utf8') >= MAX_SHARE_CONSENT_BYTES) throw new RangeError('The share consent is too large.');
    return text;
}

async function checkDirectory(dir, fsImpl) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new TypeError('The sessions folder must be an absolute path.');
    const stat = await fsImpl.lstat(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('The sessions folder is not a plain folder.');
}

async function retrying(operation, sleep) {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await operation();
        } catch (error) {
            if (attempt >= RENAME_ATTEMPTS || !RETRYABLE_FS_CODES.has(error?.code)) throw error;
            await sleep(RENAME_RETRY_MS);
        }
    }
}

/**
 * Write <dir>/share-<pid>.json atomically: a new temp file beside it (created exclusively), then a
 * rename over any older consent. The temp file never matches a session or consent file name and
 * is removed when the rename fails.
 * @param {object} options Options.
 * @param {string} options.dir Sessions directory.
 * @param {number} options.pid Game process id.
 * @param {string} options.startedAt startedAt of the session file the app shows for that pid.
 * @param {string} [options.via] 'e4mc' (default) or 'relay'.
 * @param {string} [options.requestId] Fresh relay consent id; required for 'relay'.
 * @param {object} [options.fsImpl] fs promises override.
 * @param {Function} [options.randomHex] Temp suffix override.
 * @param {Function} [options.sleep] Retry wait override.
 * @returns {Promise<string>} The consent file path.
 */
export async function writeShareConsent({ dir, pid, startedAt, via = SHARE_VIA, requestId, fsImpl = fsPromises, randomHex = () => randomBytes(6).toString('hex'), sleep = wait } = {}) {
    const name = shareFileName(pid);
    const text = shareConsentText({ pid, startedAt, via, requestId });
    await checkDirectory(dir, fsImpl);
    const file = path.join(dir, name);
    const temp = path.join(dir, `${name}.${randomHex()}.tmp`);
    await fsImpl.writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
    try {
        await retrying(() => fsImpl.rename(temp, file), sleep);
    } catch (error) {
        await fsImpl.unlink(temp).catch(() => {});
        throw error;
    }
    return file;
}

/**
 * Delete <dir>/share-<pid>.json. A missing file counts as done.
 * @param {object} options Options.
 * @param {string} options.dir Sessions directory.
 * @param {number} options.pid Game process id.
 * @param {object} [options.fsImpl] fs promises override.
 * @param {Function} [options.sleep] Retry wait override.
 * @returns {Promise<boolean>} True when a file was deleted.
 */
export async function removeShareConsent({ dir, pid, fsImpl = fsPromises, sleep = wait } = {}) {
    const name = shareFileName(pid);
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new TypeError('The sessions folder must be an absolute path.');
    try {
        await retrying(() => fsImpl.unlink(path.join(dir, name)), sleep);
        return true;
    } catch (error) {
        if (error?.code === 'ENOENT') return false;
        throw error;
    }
}

/**
 * The consents this app run holds, one per game pid, with their file operations run one at a time.
 * The caller says which sessions are still there (reconcile); a consent whose game or world went
 * away is deleted, and dispose deletes every one (best effort).
 * @param {object} options Options.
 * @param {string} options.dir Sessions directory.
 * @param {object} [options.fsImpl] fs promises override.
 * @param {Function} [options.randomHex] Temp suffix override.
 * @param {Function} [options.sleep] Retry wait override.
 * @returns {object} The controller.
 */
export function createFriendShare({ dir, fsImpl = fsPromises, randomHex, sleep } = {}) {
    // Pid -> startedAt the consent names.
    const consents = new Map();
    // "pid startedAt" the player stopped, so a share block still reported as live is not adopted again.
    const stopped = new Set();
    let chain = Promise.resolve();
    const serial = (operation) => {
        const next = chain.then(operation, operation);
        chain = next.catch(() => {});
        return next;
    };
    const io = { dir, fsImpl, ...(randomHex ? { randomHex } : {}), ...(sleep ? { sleep } : {}) };
    const removeQuietly = (pid) => removeShareConsent({ ...io, pid }).catch((error) => {
        console.warn(`Removing the friend share consent failed: ${error?.code ?? error?.message ?? error}`);
    });
    return {
        dir,
        // True while this run's consent for the pid names that startedAt.
        requested: (pid, startedAt) => consents.get(pid) === startedAt,
        has: (pid) => consents.has(pid),
        start: (pid, startedAt) => serial(async () => {
            await writeShareConsent({ ...io, pid, startedAt });
            consents.set(pid, startedAt);
            stopped.delete(`${pid} ${startedAt}`);
        }),
        stop: (pid, startedAt = consents.get(pid)) => serial(async () => {
            consents.delete(pid);
            if (typeof startedAt === 'string') stopped.add(`${pid} ${startedAt}`);
            await removeShareConsent({ ...io, pid });
        }),
        // A world already shared when this run started (an earlier run's consent) is cleaned up with
        // the rest once it closes. One the player stopped in this run is not taken back.
        adopt(pid, startedAt) {
            if (!consents.has(pid) && !stopped.has(`${pid} ${startedAt}`)) consents.set(pid, startedAt);
        },
        // lookup(pid) -> { state, startedAt } of the session file still there for that pid, or null.
        // A consent goes when its file is gone, closed or no longer that game, or the game refused
        // another world (a new startedAt). A published file may carry a new startedAt for the same
        // world, so that alone keeps the consent.
        reconcile(lookup) {
            const gone = [];
            for (const [pid, startedAt] of consents) {
                const session = lookup(pid);
                if (!session || session.state === 'closed' || (session.state === 'refused' && session.startedAt !== startedAt)) gone.push(pid);
            }
            for (const pid of gone) consents.delete(pid);
            return gone.length === 0 ? Promise.resolve(false)
                : serial(async () => { for (const pid of gone) await removeQuietly(pid); return true; });
        },
        dispose() {
            const pids = [...consents.keys()];
            consents.clear();
            stopped.clear();
            return serial(async () => { for (const pid of pids) await removeQuietly(pid); });
        }
    };
}
