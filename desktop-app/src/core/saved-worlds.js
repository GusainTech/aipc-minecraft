/**
 * The player's own Minecraft worlds for the Friends tab (owner decision 20, docs/multiplayer-launch-plan.md 2.1):
 * each save folder's name, version and last play time from its level.dat, and its icon.png (64 x 64) as the
 * thumbnail. Read on this PC only and never sent anywhere: the window gets an opaque id per world, never a path.
 *
 * The game folders come from the official launcher (its default folder and every profile's gameDir in
 * launcher_profiles.json) and the instance folders of Prism Launcher, CurseForge and the Modrinth App. level.dat is
 * gzip NBT; the small reader below takes only Data.LevelName, Data.LastPlayed and Data.Version.Name and refuses
 * anything larger or deeper than a level.dat is. Everything is injectable (file system, environment).
 *
 * The listing runs in the app's main process, so it does not block it: files are read asynchronously a few at a time,
 * level.dat is unzipped on Node's thread pool, and a reader (createSavedWorldsReader) reads a save's level.dat and
 * icon again only when their size or modification time changed since its last listing.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

export const SAVED_WORLDS_MAX = 300;
export const GAME_DIRS_MAX = 60;
const LEVEL_DAT_MAX = 4 * 1024 * 1024;
const LEVEL_DAT_UNZIPPED_MAX = 16 * 1024 * 1024;
const ICON_MAX = 128 * 1024;
const NBT_DEPTH_MAX = 64;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const NAME_MAX = 128;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z .+_()-]{0,47}$/;

// ---- level.dat (gzip NBT) ----

function nbtReader(buf) {
    let o = 0;
    const need = (n) => { if (o + n > buf.length) throw new Error('short NBT'); };
    const u8 = () => { need(1); return buf[o++]; };
    const u16 = () => { need(2); const v = buf.readUInt16BE(o); o += 2; return v; };
    const i32 = () => { need(4); const v = buf.readInt32BE(o); o += 4; return v; };
    const i64 = () => { need(8); const v = buf.readBigInt64BE(o); o += 8; return v; };
    const str = () => { const n = u16(); need(n); const v = buf.toString('utf8', o, o + n); o += n; return v; };
    const skip = (n) => { if (n < 0) throw new Error('bad NBT length'); need(n); o += n; };
    // A payload of the given type: numbers and strings as values, compounds as objects, lists as arrays, and
    // byte/int/long arrays skipped (null).
    function payload(type, depth) {
        if (depth > NBT_DEPTH_MAX) throw new Error('NBT too deep');
        switch (type) {
            case 1: return u8();
            case 2: { need(2); const v = buf.readInt16BE(o); o += 2; return v; }
            case 3: return i32();
            case 4: return i64();
            case 5: { need(4); const v = buf.readFloatBE(o); o += 4; return v; }
            case 6: { need(8); const v = buf.readDoubleBE(o); o += 8; return v; }
            case 7: skip(i32()); return null;
            case 8: return str();
            case 9: {
                const inner = u8(), length = i32();
                if (length < 0 || length > 1_000_000) throw new Error('bad NBT list');
                const out = [];
                for (let i = 0; i < length; i++) out.push(payload(inner, depth + 1));
                return out;
            }
            case 10: {
                const out = {};
                for (;;) {
                    const inner = u8();
                    if (inner === 0) return out;
                    const name = str();
                    out[name] = payload(inner, depth + 1);
                }
            }
            case 11: skip(i32() * 4); return null;
            case 12: skip(i32() * 8); return null;
            default: throw new Error('bad NBT type');
        }
    }
    return {
        root() {
            if (u8() !== 10) throw new Error('NBT root is not a compound');
            str();
            return payload(10, 0);
        }
    };
}

const gzipped = (bytes) => bytes[0] === 0x1f && bytes[1] === 0x8b;
const gunzip = (bytes) => new Promise((resolve, reject) => {
    zlib.gunzip(bytes, { maxOutputLength: LEVEL_DAT_UNZIPPED_MAX }, (error, raw) => (error ? reject(error) : resolve(raw)));
});

// The name, version and last play time from unzipped level.dat NBT, or null; throws on NBT it cannot read.
function levelInfoOf(raw) {
    const data = nbtReader(raw).root()?.Data;
    if (!data || typeof data !== 'object') return null;
    const name = typeof data.LevelName === 'string' && data.LevelName.trim() && !/[\p{Cc}\p{Cf}]/u.test(data.LevelName)
        ? data.LevelName.trim().slice(0, NAME_MAX) : null;
    const versionName = data.Version && typeof data.Version.Name === 'string' && VERSION.test(data.Version.Name) ? data.Version.Name : null;
    const lastPlayed = typeof data.LastPlayed === 'bigint' && data.LastPlayed > 0n && data.LastPlayed < 10n ** 15n ? Number(data.LastPlayed) : null;
    return { name, version: versionName, lastPlayed };
}

/**
 * The world's name, version and last play time from level.dat bytes (gzip NBT), or null.
 * @param {Buffer} bytes level.dat as read.
 * @returns {{ name: string|null, version: string|null, lastPlayed: number|null } | null}
 */
export function readLevelInfo(bytes) {
    try {
        if (!Buffer.isBuffer(bytes) || bytes.length > LEVEL_DAT_MAX) return null;
        return levelInfoOf(gzipped(bytes) ? zlib.gunzipSync(bytes, { maxOutputLength: LEVEL_DAT_UNZIPPED_MAX }) : bytes);
    } catch {
        return null;
    }
}

/** readLevelInfo without blocking the main process: the unzip runs on Node's thread pool. */
export async function readLevelInfoAsync(bytes) {
    try {
        if (!Buffer.isBuffer(bytes) || bytes.length > LEVEL_DAT_MAX) return null;
        return levelInfoOf(gzipped(bytes) ? await gunzip(bytes) : bytes);
    } catch {
        return null;
    }
}

// ---- where the game folders are ----

function childDirs(dir, fsImpl) {
    try {
        return fsImpl.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
    } catch {
        return [];
    }
}

/**
 * The official launcher's game folders: its default folder and every profile's own gameDir (launcher_profiles.json).
 * @param {object} [options] Options.
 * @param {Record<string, string|undefined>} [options.env] Environment (APPDATA).
 * @param {object} [options.fsImpl] fs override (sync API).
 * @returns {string[]}
 */
export function officialGameDirs({ env = process.env, fsImpl = fs } = {}) {
    if (!env.APPDATA) return [];
    const official = path.join(env.APPDATA, '.minecraft');
    const out = [official];
    try {
        const doc = JSON.parse(fsImpl.readFileSync(path.join(official, 'launcher_profiles.json'), 'utf8').replace(/^\uFEFF/, ''));
        for (const profile of Object.values(doc?.profiles ?? {})) if (typeof profile?.gameDir === 'string' && path.isAbsolute(profile.gameDir)) out.push(profile.gameDir);
    } catch { /* no launcher profiles: the default folder only */ }
    return out;
}

/**
 * The game folders whose saves the Friends tab lists, without duplicates, at most GAME_DIRS_MAX.
 * @param {object} [options] Options.
 * @param {Record<string, string|undefined>} [options.env] Environment (APPDATA, USERPROFILE).
 * @param {object} [options.fsImpl] fs override (sync API).
 * @returns {string[]}
 */
export function gameDirs({ env = process.env, fsImpl = fs } = {}) {
    const out = [];
    const seen = new Set();
    const add = (dir) => {
        if (typeof dir !== 'string' || !path.isAbsolute(dir) || out.length >= GAME_DIRS_MAX) return;
        const key = path.resolve(dir).toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(path.resolve(dir));
    };
    const appData = env.APPDATA, home = env.USERPROFILE;
    for (const dir of officialGameDirs({ env, fsImpl })) add(dir);
    if (appData) {
        for (const instance of childDirs(path.join(appData, 'PrismLauncher', 'instances'), fsImpl)) {
            add(path.join(instance, '.minecraft'));
            add(path.join(instance, 'minecraft'));
        }
        for (const root of ['ModrinthApp', 'com.modrinth.theseus']) for (const profile of childDirs(path.join(appData, root, 'profiles'), fsImpl)) add(profile);
    }
    if (home) for (const instance of childDirs(path.join(home, 'curseforge', 'minecraft', 'Instances'), fsImpl)) add(instance);
    return out;
}

/** The opaque id the window gets for a save folder. */
export function savedWorldId(folder) {
    return `sw_${createHash('sha256').update(path.resolve(folder).toLowerCase()).digest('hex').slice(0, 24)}`;
}

// ---- listing the saves ----

// Save folders whose level.dat is looked at, at most (the newest SAVED_WORLDS_MAX of them are read).
const FOUND_MAX = SAVED_WORLDS_MAX * 2;
const READ_AT_ONCE = 8;
const fileKey = (stat) => `${stat.mtimeMs}:${stat.size}`;

// fn over items, at most limit at a time; the results keep the items' order.
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const index = next++;
            out[index] = await fn(items[index]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

async function childDirsAsync(dir, fsImpl) {
    try {
        return (await fsImpl.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
    } catch {
        return [];
    }
}

/**
 * A lister of the saves under game folders that keeps what it read: a save's level.dat and icon are read again only
 * when their size or modification time changed, and saves no longer listed are forgotten.
 * @param {object} [options] Options.
 * @param {object} [options.fsImpl] fs promises override (readdir, stat, readFile).
 * @returns {{ list: (dirs: string[]) => Promise<{ worlds: Array<{ id, name, version, lastPlayed, icon }>, folders: Map<string, string> }> }}
 *     list(gameDirs()) answers every save with a readable level.dat, newest play first; folders maps id to the save
 *     folder (main process only).
 */
export function createSavedWorldsReader({ fsImpl = fs.promises } = {}) {
    const cache = new Map(); // save folder -> { key, info, iconKey, icon }
    async function levelDat(folder) {
        try {
            const stat = await fsImpl.stat(path.join(folder, 'level.dat'));
            return stat.isFile() && stat.size <= LEVEL_DAT_MAX ? { folder, stat } : null;
        } catch {
            return null;
        }
    }
    async function iconOf(folder, entry) {
        const iconPath = path.join(folder, 'icon.png');
        let stat;
        try { stat = await fsImpl.stat(iconPath); } catch { entry.iconKey = null; entry.icon = null; return null; }
        const key = fileKey(stat);
        if (entry.iconKey === key) return entry.icon;
        let icon = null;
        if (stat.isFile() && stat.size <= ICON_MAX) {
            let bytes;
            try { bytes = await fsImpl.readFile(iconPath); } catch { return null; }
            if (bytes.subarray(0, 8).equals(PNG)) icon = `data:image/png;base64,${bytes.toString('base64')}`;
        }
        entry.iconKey = key;
        entry.icon = icon;
        return icon;
    }
    async function read({ folder, stat }) {
        const key = fileKey(stat);
        let entry = cache.get(folder);
        if (entry?.key !== key) {
            // A failed read is not kept: the next listing tries again.
            let bytes;
            try { bytes = await fsImpl.readFile(path.join(folder, 'level.dat')); } catch { return null; }
            entry = { key, info: await readLevelInfoAsync(bytes), iconKey: entry?.iconKey ?? null, icon: entry?.icon ?? null };
            cache.set(folder, entry);
        }
        if (!entry.info) return null;
        return { folder, mtime: stat.mtimeMs, info: entry.info, icon: await iconOf(folder, entry) };
    }
    return {
        async list(dirs) {
            const found = [];
            for (const dir of dirs) {
                if (found.length >= FOUND_MAX) break;
                const saves = await childDirsAsync(path.join(dir, 'saves'), fsImpl);
                for (let at = 0; at < saves.length && found.length < FOUND_MAX;) {
                    const batch = saves.slice(at, at + FOUND_MAX - found.length);
                    at += batch.length;
                    for (const row of await mapLimit(batch, READ_AT_ONCE, levelDat)) if (row) found.push(row);
                }
            }
            found.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
            const kept = found.slice(0, SAVED_WORLDS_MAX);
            const rows = await mapLimit(kept, READ_AT_ONCE, read);
            const listed = new Set(kept.map((row) => row.folder));
            for (const folder of cache.keys()) if (!listed.has(folder)) cache.delete(folder);
            const worlds = [];
            const folders = new Map();
            for (const row of rows) {
                if (!row) continue;
                const id = savedWorldId(row.folder);
                if (folders.has(id)) continue;
                folders.set(id, row.folder);
                worlds.push({ id, name: row.info.name ?? path.basename(row.folder), version: row.info.version,
                    lastPlayed: row.info.lastPlayed ?? Math.round(row.mtime), icon: row.icon });
            }
            worlds.sort((a, b) => b.lastPlayed - a.lastPlayed);
            return { worlds, folders };
        }
    };
}

/**
 * Every save under the given game folders that has a readable level.dat, newest play first, read once (nothing kept).
 * @param {{ dirs: string[], fsImpl?: object }} options Game folders (gameDirs()) and an fs promises override.
 */
export function listSavedWorlds({ dirs, fsImpl }) {
    return createSavedWorldsReader({ fsImpl }).list(dirs);
}
