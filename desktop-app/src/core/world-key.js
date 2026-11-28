import fs from 'node:fs';
import path from 'node:path';
import { createHmac } from 'node:crypto';

// Per-world memory keys. CompanionSession (src/main/companion-session.js) derives a world's key
// with the account's secret from the service: from its save when the app identifies it, else from
// its name, so a world keeps its memories on every invite. A world leaves this PC only as an opaque
// key and a display name: the key
// is an HMAC with an account secret, so the game folder, the save folder and the player's name can
// never be read back from it.
const CONTEXT = 'aro-world-v1';
const MAX_SAVES = 2000;
const BACKSLASH = String.fromCharCode(92);
export const WORLD_ID = /^[a-f0-9]{64}$/;
export const WORLD_SECRET = /^[A-Za-z0-9_-]{43}$/;
export const WORLD_NAME_MAX = 64;
// Display text only. A backslash or a drive prefix is refused so a path can never pass as a name.
export function isWorldName(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= WORLD_NAME_MAX
        && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
        && !value.includes(BACKSLASH) && !/^[A-Za-z]:/.test(value);
}

// Display text for a world name, as isWorldName accepts it, or the fallback.
export function cleanWorldName(raw, fallback = 'Minecraft world') {
    if (typeof raw !== 'string') return fallback;
    let text = raw.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').split(BACKSLASH).join(' ')
        .replace(/^\s*[A-Za-z]:/, ' ').replace(/\s+/g, ' ').trim();
    if (text.length > WORLD_NAME_MAX) {
        let cut = '';
        for (const char of text) { if (cut.length + char.length > WORLD_NAME_MAX) break; cut += char; }
        text = cut.trim();
    }
    return isWorldName(text) ? text : fallback;
}

// A vanilla "Open to LAN" world advertises "<player> - <world>". Only the world part is suggested,
// so the player's name never becomes a world name.
export function suggestLanWorldName(motd) {
    if (typeof motd !== 'string') return '';
    const at = motd.indexOf(' - ');
    return at > 0 ? cleanWorldName(motd.slice(at + 3), '') : '';
}

// The same save folder of the same game folder always gives the same key for one account.
export function deriveWorldId({ secret, gameDir, folder }) {
    if (!WORLD_SECRET.test(secret ?? '') || typeof gameDir !== 'string' || !path.win32.isAbsolute(gameDir)
        || typeof folder !== 'string' || !folder || folder.includes('/') || folder.includes(BACKSLASH)) {
        throw new Error('Invalid world identity');
    }
    // Windows paths compare without case; a trailing separator is not part of the folder.
    const canonical = (text) => text.normalize('NFC').toLowerCase();
    const dir = path.win32.normalize(gameDir).replace(/[/\\]+$/, '');
    return createHmac('sha256', secret).update(`${CONTEXT}\0${canonical(dir)}\0${canonical(folder)}`).digest('hex');
}

// A world whose save cannot be identified is keyed by its display name (cleanWorldName), so it
// still keeps its memories from one invite to the next. Two such worlds with the same name share
// them; a save key and a name key never collide.
export function deriveWorldNameId({ secret, name }) {
    if (!WORLD_SECRET.test(secret ?? '') || !isWorldName(name)) throw new Error('Invalid world name');
    return createHmac('sha256', secret).update(`${CONTEXT}\0name\0${name.normalize('NFC').toLowerCase()}`).digest('hex');
}

// Which save folder of this game folder is open now. While a world is open, Minecraft holds an
// exclusive byte-range lock on its saves/<folder>/session.lock; reading that byte from another
// process then fails with EBUSY on Windows. Exactly one locked world identifies the open world;
// several leave it unknown, and the world is keyed by its name. Nothing is written or locked here.
// Before 1.16 the game writes session.lock (the time) when it opens a world but never locks it
// (owner decision 2026-10-28, "any modpack"): with no locked save and the game's start time given,
// the one save whose session.lock was written last, after the game started, is the open one,
// since every open rewrites it. A tie or nothing written since the start leaves it unknown.
export function findOpenWorldFolder(gameDir, { fsImpl = fs, notBeforeMs = null } = {}) {
    const saves = path.join(gameDir, 'saves');
    let entries;
    try { entries = fsImpl.readdirSync(saves, { withFileTypes: true }); } catch { return { ok: false, reason: 'no-saves' }; }
    const open = [], written = [];
    for (const entry of entries.slice(0, MAX_SAVES)) {
        // A link is never followed: Dirent reports it as a link, not a directory.
        if (!entry.isDirectory()) continue;
        const folder = path.join(saves, entry.name);
        let fd = null;
        try {
            const lock = fsImpl.lstatSync(path.join(folder, 'session.lock'));
            if (!fsImpl.lstatSync(path.join(folder, 'level.dat')).isFile() || !lock.isFile()) continue;
            fd = fsImpl.openSync(path.join(folder, 'session.lock'), 'r');
            fsImpl.readSync(fd, Buffer.alloc(1), 0, 1, 0);
            if (Number.isFinite(lock.mtimeMs)) written.push({ folder: entry.name, at: lock.mtimeMs });
        } catch (error) {
            if (error?.code === 'EBUSY') open.push(entry.name);
        } finally {
            if (fd !== null) { try { fsImpl.closeSync(fd); } catch { /* Already closed. */ } }
        }
    }
    if (open.length === 1) return { ok: true, folder: open[0] };
    if (open.length) return { ok: false, reason: 'several-open' };
    if (Number.isFinite(notBeforeMs)) {
        const since = written.filter((save) => save.at >= notBeforeMs).sort((a, b) => b.at - a.at);
        if (since.length && (since.length === 1 || since[0].at > since[1].at)) return { ok: true, folder: since[0].folder, by: 'session-lock-time' };
    }
    return { ok: false, reason: 'none-open' };
}

// A process creation time as the active-game probe reports it (Windows FILETIME, 100 ns since
// 1601, as a decimal string) in Unix milliseconds, or null.
export function fileTimeToMs(fileTime) {
    if (typeof fileTime !== 'string' || !/^\d{1,19}$/.test(fileTime)) return null;
    const ms = Number(BigInt(fileTime) / 10000n) - 11644473600000;
    return ms > 0 ? ms : null;
}
