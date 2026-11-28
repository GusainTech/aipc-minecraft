/**
 * Friends' Aro in the host's world (owner decision 25, docs/multiplayer-launch-plan.md 2.6). While the host shares a
 * world through the friend relay, the relay may announce a friend's Aro under the name the Aro server signed for it
 * (aro2, aro3, ...). Before that connection reaches the world from 127.0.0.3, this lists the name for the Helper in
 * <sessionsDir>/aro-guests-<pid>.json, {"version":1,"names":["aro2"]}: the Helper lets a player in without a
 * Microsoft sign-in only from that address and only under a listed name (companion-helper AroGuestList, at most 16
 * names of 1 to 16 characters [A-Za-z0-9_]). The same file reserves the player's name for their own Aro and its earlier
 * names as "protect" (owner decision 27), written as soon as sharing starts: Helper 0.16.0 refuses any relay login
 * under them, like the host's name and aro. Written through a temp file and a rename, like the share consent
 * (friend-share.js), and deleted when sharing ends. The file never passes isSessionFileName.
 */

import { promises as fsPromises } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export const ARO_GUESTS_VERSION = 1;
export const ARO_GUESTS_MAX = 16;
export const ARO_GUEST_NAME = /^[A-Za-z0-9_]{3,16}$/;
// The host's own Aro: never a guest name (the Helper protects it).
const HOST_ARO = 'aro';
const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 50;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function checkPid(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError('A guest list needs a game process id.');
}

/** @returns {string} aro-guests-<pid>.json */
export function aroGuestsFileName(pid) {
    checkPid(pid);
    return `aro-guests-${pid}.json`;
}

const nameList = (names) => Array.isArray(names) && names.length <= ARO_GUESTS_MAX
    && names.every((name) => typeof name === 'string' && ARO_GUEST_NAME.test(name));

/** @returns {string} The file's text for these names (protect only when there is one to reserve). */
export function aroGuestsText(names, protect = []) {
    if (!nameList(names) || !nameList(protect)) throw new TypeError('Guest names must be Minecraft names, at most 16.');
    return JSON.stringify({ version: ARO_GUESTS_VERSION, names, ...(protect.length ? { protect } : {}) });
}

/** The names to reserve for the host's Aro: valid, once each, never the default aro (the Helper protects it), at most 16. */
function reservedNames(protect) {
    let names = [];
    try { names = protect(); } catch { /* none */ }
    const seen = new Set(), out = [];
    for (const name of Array.isArray(names) ? names : []) {
        if (typeof name !== 'string' || !ARO_GUEST_NAME.test(name) || name.toLowerCase() === HOST_ARO || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase()); out.push(name);
        if (out.length === ARO_GUESTS_MAX) break;
    }
    return out;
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

async function writeList({ dir, pid, names, protect, fsImpl, randomHex, sleep }) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new TypeError('The sessions folder must be an absolute path.');
    const stat = await fsImpl.lstat(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('The sessions folder is not a plain folder.');
    const name = aroGuestsFileName(pid);
    const file = path.join(dir, name);
    const temp = path.join(dir, `${name}.${randomHex()}.tmp`);
    await fsImpl.writeFile(temp, aroGuestsText(names, protect), { encoding: 'utf8', flag: 'wx' });
    try {
        await retrying(() => fsImpl.rename(temp, file), sleep);
    } catch (error) {
        await fsImpl.unlink(temp).catch(() => {});
        throw error;
    }
}

async function removeList({ dir, pid, fsImpl, sleep }) {
    try {
        await retrying(() => fsImpl.unlink(path.join(dir, aroGuestsFileName(pid))), sleep);
        return true;
    } catch (error) {
        if (error?.code === 'ENOENT') return false;
        throw error;
    }
}

/**
 * The guest lists this app run holds, one per game pid, with every file operation run one at a time.
 * @param {object} options Options.
 * @param {string} options.dir Sessions directory.
 * @param {Function} [options.protect] Returns the names the player gave their own Aro, newest first.
 * @param {object} [options.fsImpl] fs promises override.
 * @param {Function} [options.randomHex] Temp suffix override.
 * @param {Function} [options.sleep] Retry wait override.
 * @returns {{ reserve: Function, refresh: Function, admit: Function, clear: Function, names: Function, dispose: Function }}
 */
export function createAroGuests({ dir, protect = () => [], fsImpl = fsPromises, randomHex = () => randomBytes(6).toString('hex'), sleep = wait } = {}) {
    const lists = new Map(); // pid -> names, in the order they came (sharing games, also with no friend's Aro yet)
    const write = (pid, names) => writeList({ dir, pid, names, protect: reservedNames(protect), fsImpl, randomHex, sleep });
    let chain = Promise.resolve();
    const serial = (operation) => {
        const next = chain.then(operation, operation);
        chain = next.catch(() => {});
        return next;
    };

    return {
        /**
         * Sharing starts for the game pid: reserves the host's Aro names before the relay opens. Writes nothing while
         * there is nothing to reserve or list. Rejects when the file cannot be written.
         */
        reserve(pid) {
            checkPid(pid);
            return serial(async () => {
                const names = lists.get(pid) ?? [];
                if (names.length || reservedNames(protect).length) await write(pid, names);
                lists.set(pid, names);
            });
        },
        /** The player renamed their Aro: every sharing game's file says the new names. */
        refresh() {
            return serial(async () => {
                for (const [pid, names] of lists) await write(pid, names).catch(() => {});
            });
        },
        /**
         * Lists name for the game pid; resolves true once the file says so, false for a name that cannot be a guest
         * or a full list (the relay's pairing then times out and the friend's Aro is not let in).
         */
        admit(pid, name) {
            checkPid(pid);
            if (typeof name !== 'string' || !ARO_GUEST_NAME.test(name) || name.toLowerCase() === HOST_ARO
                || reservedNames(protect).some((own) => own.toLowerCase() === name.toLowerCase())) return Promise.resolve(false);
            return serial(async () => {
                const names = lists.get(pid) ?? [];
                if (names.some((known) => known.toLowerCase() === name.toLowerCase())) return true;
                if (names.length >= ARO_GUESTS_MAX) return false;
                const next = [...names, name];
                await write(pid, next);
                lists.set(pid, next);
                return true;
            }).catch(() => false);
        },
        /** Sharing ended for that game: the file goes. */
        clear(pid) {
            checkPid(pid);
            return serial(() => {
                lists.delete(pid);
                return removeList({ dir, pid, fsImpl, sleep });
            });
        },
        names: (pid) => [...(lists.get(pid) ?? [])],
        async dispose() {
            for (const pid of [...lists.keys()]) await this.clear(pid).catch(() => {});
            await chain;
        }
    };
}
