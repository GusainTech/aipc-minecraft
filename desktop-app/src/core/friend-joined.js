/**
 * The friend's world this player is in, seen from Minecraft (owner 2026-11-16). Helper 0.17.0 keeps
 * <sessionsDir>/joined-<pid>.json, {"version":1,"address":"mira-k7m2.play.heyaro.app"}, while the game is in a world on
 * a friend relay (only a host a join request may name; any other server's address is never written), and removes it
 * otherwise. A player who joined a friend with Direct Connection instead of the app's Join is matched here to that
 * friend's open world, so the window can bring their Aro along. Read only; the app never writes these files.
 */

import { promises as fsPromises } from 'node:fs';
import path from 'node:path';

export const JOINED_VERSION = 1;
const FILE = /^joined-(\d{1,10})\.json$/;
const MAX_BYTES = 1024;
const ADDRESS = /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/;

/** The address as Helper writes it and the relay hands it out: lowercase, no trailing dot, no :25565. */
export function sameAddressKey(address) {
    if (typeof address !== 'string') return null;
    let key = address.trim().toLowerCase();
    if (key.endsWith(':25565')) key = key.slice(0, -':25565'.length);
    if (key.endsWith('.')) key = key.slice(0, -1);
    return ADDRESS.test(key) ? key : null;
}

/** The address in one joined file's text, or null when it is malformed. */
export function parseJoined(text) {
    if (typeof text !== 'string' || text.length > MAX_BYTES) return null;
    let value = null;
    try { value = JSON.parse(text); } catch { return null; }
    if (!value || value.version !== JOINED_VERSION) return null;
    return sameAddressKey(value.address);
}

/** Every game's joined address in the sessions folder: [{ pid, address }], newest file first. Never throws. */
export async function readJoined(dir, { fs = fsPromises } = {}) {
    if (typeof dir !== 'string' || !dir) return [];
    let names = [];
    try { names = await fs.readdir(dir); } catch { return []; }
    const found = [];
    for (const name of names) {
        const match = FILE.exec(name);
        if (!match) continue;
        try {
            const file = path.join(dir, name);
            const stat = await fs.stat(file);
            if (!stat.isFile() || stat.size > MAX_BYTES) continue;
            const address = parseJoined(await fs.readFile(file, 'utf8'));
            if (address) found.push({ pid: Number(match[1]), address, at: stat.mtimeMs });
        } catch { /* gone or locked: read again next time */ }
    }
    return found.sort((a, b) => b.at - a.at).map(({ pid, address }) => ({ pid, address }));
}

/**
 * The friend whose open world one of these games is in: { ref, nickname, address } or null. Friends sharing a world
 * come first; an invite's address counts too (a friend list read before the invite arrived).
 */
export function friendWorldJoined(joined, view) {
    if (!Array.isArray(joined) || !joined.length || !view) return null;
    const keys = new Set(joined.map((entry) => entry.address));
    for (const friend of Array.isArray(view.friends) ? view.friends : []) {
        const key = sameAddressKey(friend?.sharing?.address);
        if (key && keys.has(key) && typeof friend.ref === 'string') return { ref: friend.ref, nickname: friend.nickname ?? null, address: key };
    }
    for (const invite of Array.isArray(view.invites?.incoming) ? view.invites.incoming : []) {
        const key = sameAddressKey(invite?.address);
        if (key && keys.has(key) && typeof invite.ref === 'string') return { ref: invite.ref, nickname: invite.nickname ?? null, address: key };
    }
    return null;
}

/** Joined reads in a row without the guest's world before this player's Aro leaves it (about 6 s at 3 s a read). */
export const LEAVE_AFTER_MISSES = 2;

/**
 * Whether this player's Aro should leave the friend's world it was brought into, because this player left it (owner
 * 2026-11-16). `guest` is the friend relay address Aro went to (null when Aro is not a guest), `joined` this read's
 * readJoined list, and `step` the last answer ({ address, seen, misses }). Aro leaves only after a game was seen in that
 * world: an Aro brought before its player's game got there, or sent on its own, stays. A file rewritten between two
 * reads is one miss, not a leave.
 */
export function guestLeaveStep(guest, joined, step = null) {
    const address = sameAddressKey(guest);
    if (!address) return { address: null, seen: false, misses: 0, leave: false };
    const last = step?.address === address ? step : { seen: false, misses: 0 };
    const here = Array.isArray(joined) && joined.some((entry) => entry?.address === address);
    if (here) return { address, seen: true, misses: 0, leave: false };
    if (!last.seen) return { address, seen: false, misses: 0, leave: false };
    const misses = last.misses + 1;
    return { address, seen: true, misses, leave: misses >= LEAVE_AFTER_MISSES };
}
