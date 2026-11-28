/**
 * The friend's Multiplayer list (owner decision 14, docs/multiplayer-launch-plan.md 2.5): when a friend presses Join
 * with no game running, the app puts the host's world at the top of that player's servers.dat, so it is the first
 * entry under Multiplayer when the game starts.
 *
 * servers.dat is uncompressed NBT: a root compound with a list "servers" of compounds ("name", "ip", and optional
 * "icon", "acceptTextures", "hidden" the game writes). The reader below keeps every tag it does not change as the
 * exact bytes it read, so the player's other servers, icons and settings come back unchanged. Strings it writes are
 * Java's modified UTF-8. A file that is not this shape is never written. The write is atomic: a temporary file, the
 * old file kept as servers.dat_old (as the game itself does), then a rename.
 */

import fs from 'node:fs';
import path from 'node:path';

export const SERVER_LIST_MAX_BYTES = 1024 * 1024;
const DEPTH_MAX = 32;
const ENTRIES_MAX = 10_000;

// ---- NBT, kept as bytes ----

function parse(buf) {
    let o = 0;
    const need = (n) => { if (n < 0 || o + n > buf.length) throw new Error('short NBT'); };
    const u8 = () => { need(1); return buf[o++]; };
    const u16 = () => { need(2); const v = buf.readUInt16BE(o); o += 2; return v; };
    const i32 = () => { need(4); const v = buf.readInt32BE(o); o += 4; return v; };
    const raw = (n) => { need(n); const v = buf.subarray(o, o + n); o += n; return v; };
    const name = () => raw(u16());
    // Leaf payloads stay as their bytes; lists and compounds become arrays of children.
    function payload(type, depth) {
        if (depth > DEPTH_MAX) throw new Error('NBT too deep');
        const start = o;
        switch (type) {
            case 1: raw(1); break;
            case 2: raw(2); break;
            case 3: case 5: raw(4); break;
            case 4: case 6: raw(8); break;
            case 7: raw(i32()); break;
            case 8: raw(u16()); break;
            case 11: raw(4 * i32()); break;
            case 12: raw(8 * i32()); break;
            case 9: {
                const inner = u8(), length = i32();
                if (length < 0 || length > ENTRIES_MAX || (length > 0 && (inner < 1 || inner > 12))) throw new Error('bad NBT list');
                const items = [];
                for (let i = 0; i < length; i++) items.push(payload(inner, depth + 1));
                return { inner, items };
            }
            case 10: {
                const tags = [];
                for (;;) {
                    const tagType = u8();
                    if (tagType === 0) break;
                    if (tagType > 12) throw new Error('bad NBT type');
                    tags.push({ type: tagType, name: name(), value: payload(tagType, depth + 1) });
                }
                return tags;
            }
            default: throw new Error('bad NBT type');
        }
        return buf.subarray(start, o);
    }
    const rootType = u8();
    if (rootType !== 10) throw new Error('not an NBT compound');
    const root = { type: 10, name: name(), value: payload(10, 0) };
    if (o !== buf.length) throw new Error('trailing bytes');
    return root;
}

function write(root) {
    const parts = [];
    const u8 = (v) => parts.push(Buffer.from([v]));
    const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); parts.push(b); };
    const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); parts.push(b); };
    function payload(type, value) {
        if (type === 9) { u8(value.inner); i32(value.items.length); for (const item of value.items) payload(value.inner, item); return; }
        if (type === 10) { for (const tag of value) { u8(tag.type); u16(tag.name.length); parts.push(tag.name); payload(tag.type, tag.value); } u8(0); return; }
        parts.push(value);
    }
    u8(root.type); u16(root.name.length); parts.push(root.name); payload(root.type, root.value);
    return Buffer.concat(parts);
}

/** Java's modified UTF-8 (a string's NBT bytes): UTF-16 units, NUL as two bytes, no 4-byte forms. */
export function modifiedUtf8(text) {
    const out = [];
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c >= 1 && c <= 0x7f) out.push(c);
        else if (c <= 0x7ff) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    if (out.length > 0xffff) throw new Error('string too long');
    return Buffer.from(out);
}

const stringBytes = (text) => { const body = modifiedUtf8(text); const head = Buffer.alloc(2); head.writeUInt16BE(body.length); return Buffer.concat([head, body]); };
const tagName = (text) => Buffer.from(text, 'ascii');
const sameAddress = (a, b) => a.trim().toLowerCase().replace(/:25565$/, '') === b.trim().toLowerCase().replace(/:25565$/, '');

/**
 * servers.dat bytes with the server added first, or null when the list already has that address.
 * @param {Buffer|null} bytes The current file, or null for none.
 * @param {{ name: string, address: string }} server The entry.
 * @returns {Buffer|null}
 */
export function withServer(bytes, { name, address }) {
    const root = bytes && bytes.length ? parse(bytes) : { type: 10, name: Buffer.alloc(0), value: [] };
    let list = root.value.find((tag) => tag.type === 9 && tag.name.toString('latin1') === 'servers');
    if (!list) { list = { type: 9, name: tagName('servers'), value: { inner: 10, items: [] } }; root.value.push(list); }
    if (list.value.items.length === 0) list.value.inner = 10;
    if (list.value.inner !== 10) throw new Error('servers is not a list of compounds');
    for (const entry of list.value.items) {
        const ip = entry.find((tag) => tag.type === 8 && tag.name.toString('latin1') === 'ip');
        if (ip && sameAddress(ip.value.subarray(2).toString('utf8'), address)) return null;
    }
    list.value.items.unshift([
        { type: 8, name: tagName('name'), value: stringBytes(name) },
        { type: 8, name: tagName('ip'), value: stringBytes(address) }
    ]);
    return write(root);
}

/** The addresses in a servers.dat, in order (for tests and checks). */
export function serverAddresses(bytes) {
    const root = parse(bytes);
    const list = root.value.find((tag) => tag.type === 9 && tag.name.toString('latin1') === 'servers');
    return (list?.value.items ?? []).map((entry) => entry.find((tag) => tag.type === 8 && tag.name.toString('latin1') === 'ip')?.value.subarray(2).toString('utf8') ?? null);
}

/**
 * Adds the server to <gameDir>/servers.dat. Answers { ok: true, added } or { ok: false, code } with code
 * 'no-folder' (the folder does not exist), 'unreadable' (a file that is not a server list, or too large) or 'failed'.
 * @param {{ gameDir: string, name: string, address: string, fsImpl?: object }} options Options.
 */
export function addToServerList({ gameDir, name, address, fsImpl = fs }) {
    if (typeof gameDir !== 'string' || !path.isAbsolute(gameDir)) return { ok: false, code: 'no-folder' };
    try { if (!fsImpl.statSync(gameDir).isDirectory()) return { ok: false, code: 'no-folder' }; } catch { return { ok: false, code: 'no-folder' }; }
    const file = path.join(gameDir, 'servers.dat');
    let bytes = null;
    try {
        const size = fsImpl.statSync(file).size;
        if (size > SERVER_LIST_MAX_BYTES) return { ok: false, code: 'unreadable' };
        bytes = fsImpl.readFileSync(file);
    } catch (error) {
        if (error?.code !== 'ENOENT') return { ok: false, code: 'unreadable' };
    }
    let next;
    try { next = withServer(bytes, { name, address }); } catch { return { ok: false, code: 'unreadable' }; }
    if (!next) return { ok: true, added: false };
    const temp = path.join(gameDir, 'servers.dat.aro-tmp');
    try {
        fsImpl.writeFileSync(temp, next);
        if (bytes) fsImpl.copyFileSync(file, path.join(gameDir, 'servers.dat_old'));
        fsImpl.renameSync(temp, file);
        return { ok: true, added: true };
    } catch {
        try { fsImpl.rmSync(temp, { force: true }); } catch { /* nothing left to clean */ }
        return { ok: false, code: 'failed' };
    }
}
