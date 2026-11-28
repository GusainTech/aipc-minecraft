// Ordered memory file operations sent from the companion to the server (through the main
// process). The same rules apply wherever a copy is kept: the main-process mirror and
// the server's account folder. Each operation names a memory file the routes allow.
//   put    { seq, op: 'put', path, data }          replace the whole file
//   append { seq, op: 'append', path, offset, data } add bytes at the current end
//   unlink { seq, op: 'unlink', path }              remove the file
// seq increases with every operation of one session and starts again at 1 in the next.
// A copy applies an operation once: within a session, a seq at or below the file's last
// applied seq is a duplicate and is acknowledged without change, and an append must start
// exactly at the file's current length. startSession() begins a new session's numbering;
// only the session that holds the account's lease may write (the server fences the rest).

import { MEMORY_OPS, MAX_MEMORY_FILE_BYTES, MAX_MEMORY_BYTES } from '@companion/protocol';

export { MEMORY_OPS, MAX_MEMORY_FILE_BYTES, MAX_MEMORY_BYTES };

export class MemoryOpError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'MemoryOpError';
        this.code = code;
    }
}

export function isMemoryOp(value, routes) {
    if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.seq) || value.seq < 1) return false;
    if (!MEMORY_OPS.includes(value.op) || typeof value.path !== 'string' || !routes.synced(value.path)) return false;
    const keys = Object.keys(value).sort().join(',');
    if (value.op === 'unlink') return keys === 'op,path,seq';
    if (!(value.data instanceof Uint8Array) || value.data.length > MAX_MEMORY_FILE_BYTES) return false;
    if (value.op === 'put') return keys === 'data,op,path,seq';
    return keys === 'data,offset,op,path,seq' && Number.isSafeInteger(value.offset) && value.offset >= 0;
}

// A copy of one account's memory files: path -> bytes, plus the last applied seq per path.
export function createMemoryCopy({ routes, maxBytes = MAX_MEMORY_BYTES } = {}) {
    const files = new Map();
    const applied = new Map();
    let total = 0;
    function load(entries) {
        for (const { path, data } of entries) {
            if (!routes.synced(path) || !(data instanceof Uint8Array)) throw new MemoryOpError('ERR_MEMORY_PATH', 'Not a memory file');
            total += data.length - (files.get(path)?.length ?? 0);
            files.set(path, Buffer.from(data));
        }
    }
    function apply(op) {
        if (!isMemoryOp(op, routes)) throw new MemoryOpError('ERR_MEMORY_OP', 'Invalid memory operation');
        if (op.seq <= (applied.get(op.path) ?? 0)) return { applied: false, duplicate: true };
        const current = files.get(op.path) ?? null;
        let next = current;
        if (op.op === 'put') next = Buffer.from(op.data);
        else if (op.op === 'unlink') next = null;
        else {
            const length = current?.length ?? 0;
            if (op.offset < length) {
                // A resent append that is already present is acknowledged without change.
                if (op.offset + op.data.length <= length && current.subarray(op.offset, op.offset + op.data.length).equals(Buffer.from(op.data))) {
                    applied.set(op.path, op.seq);
                    return { applied: false, duplicate: true };
                }
                throw new MemoryOpError('ERR_MEMORY_CONFLICT', 'Append does not match the stored file');
            }
            if (op.offset > length) throw new MemoryOpError('ERR_MEMORY_CONFLICT', 'Append leaves a gap in the stored file');
            next = current ? Buffer.concat([current, op.data]) : Buffer.from(op.data);
        }
        const size = (next?.length ?? 0) - (current?.length ?? 0);
        if (next && next.length > MAX_MEMORY_FILE_BYTES) throw new MemoryOpError('ERR_MEMORY_CAPACITY', 'Memory file is too large');
        if (total + size > maxBytes) throw new MemoryOpError('ERR_MEMORY_CAPACITY', 'Memory capacity reached');
        total += size;
        if (next) files.set(op.path, next); else files.delete(op.path);
        applied.set(op.path, op.seq);
        return { applied: true, duplicate: false };
    }
    const startSession = () => { applied.clear(); };
    return { load, apply, startSession, files, get bytes() { return total; } };
}
