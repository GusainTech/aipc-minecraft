/**
 * Renaming Aro keeps its items (owner decision 27, docs/multiplayer-launch-plan.md 2.7). Aro joins a world without a
 * Microsoft sign-in, so the world keeps Aro's player file (its inventory, position and health) under the offline UUID
 * Minecraft makes from the name, and a new name is a new player there. Right before Aro enters a world on this PC,
 * this moves the newest player file of an earlier name of Aro in that save to the new name: it is copied to the new
 * name's file, then every earlier name's player files (.dat and the game's own .dat_old) are renamed to
 * <file>.aro-renamed, which the game never loads. So one Aro has one inventory: renaming back and forth cannot
 * duplicate its items, and nothing is deleted. A file the new name already has is never replaced, and nothing else
 * in the save is read or written.
 */

import { constants, promises as fsPromises } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const NAME = /^[A-Za-z0-9_]{1,16}$/;
// Player files are small NBT files; a bigger one is not Aro's.
const MAX_PLAYER_FILE_BYTES = 4 * 1024 * 1024;
// An earlier name's player files after the move: kept, under a name the game does not read.
export const RENAMED_SUFFIX = '.aro-renamed';

/** Minecraft's offline UUID for a player name (UUID.nameUUIDFromBytes("OfflinePlayer:" + name), version 3). */
export function offlinePlayerUuid(name) {
    if (typeof name !== 'string' || !NAME.test(name)) throw new TypeError('A Minecraft name is 1 to 16 letters, numbers or _.');
    const bytes = createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
    bytes[6] = (bytes[6] & 0x0f) | 0x30;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * @param {object} options
 * @param {string} options.worldDir The save folder (<game folder>/saves/<folder>).
 * @param {string} options.name The name Aro is about to join under.
 * @param {string[]} options.earlierNames Aro's earlier names (the default aro first); the name itself is skipped.
 * @param {object} [options.fsImpl] node:fs promises (tests).
 * @returns {Promise<{ copied: boolean, from?: string, retired?: number, reason?: 'same'|'exists'|'none'|'failed' }>} from is the
 *     earlier name; retired counts the earlier files set aside.
 */
export async function carryAroItems({ worldDir, name, earlierNames, fsImpl = fsPromises }) {
    if (typeof worldDir !== 'string' || !path.isAbsolute(worldDir)) throw new TypeError('worldDir must be an absolute save folder.');
    const target = path.join(worldDir, 'playerdata', `${offlinePlayerUuid(name)}.dat`);
    const others = [...new Set((earlierNames ?? []).filter((other) => typeof other === 'string' && NAME.test(other) && other !== name))];
    if (!others.length) return { copied: false, reason: 'same' };
    try {
        await fsImpl.lstat(target);
        return { copied: false, reason: 'exists' };
    } catch (error) { if (error?.code !== 'ENOENT') return { copied: false, reason: 'failed' }; }
    let newest = null;
    for (const other of others) {
        const file = path.join(worldDir, 'playerdata', `${offlinePlayerUuid(other)}.dat`);
        try {
            const stat = await fsImpl.lstat(file);
            if (!stat.isFile() || stat.size > MAX_PLAYER_FILE_BYTES) continue;
            if (!newest || stat.mtimeMs > newest.mtimeMs) newest = { file, name: other, mtimeMs: stat.mtimeMs };
        } catch { /* that name never played in this world */ }
    }
    if (!newest) return { copied: false, reason: 'none' };
    try {
        // COPYFILE_EXCL: a file that appeared in the meantime is never replaced.
        await fsImpl.copyFile(newest.file, target, constants.COPYFILE_EXCL);
    } catch (error) {
        return { copied: false, reason: error?.code === 'EEXIST' ? 'exists' : 'failed' };
    }
    // The items now live under the new name only: every earlier name's files are set aside (an older backup of the same
    // file is replaced). A file that cannot be moved stays where it was.
    let retired = 0;
    for (const other of others) {
        const base = path.join(worldDir, 'playerdata', offlinePlayerUuid(other));
        for (const file of [`${base}.dat`, `${base}.dat_old`]) {
            try {
                if (!(await fsImpl.lstat(file)).isFile()) continue;
                await fsImpl.rename(file, `${file}${RENAMED_SUFFIX}`);
                retired += 1;
            } catch { /* no such file, or it is in use */ }
        }
    }
    return { copied: true, from: newest.name, retired };
}
