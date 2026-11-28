import path from 'node:path';
import { ROUTES } from './memory-routes.js';

// The companion's virtual data root: an in-RAM file tree with the subset of fs behavior that
// the companion's persistence code uses (atomic writes by rename, append-and-sync logs, listing
// and stat). Memory files are mirrored to the server through `sink.submit(op)`, which
// resolves when the server has stored the operation. A durable write resolves only after
// that acknowledgement; a batched write updates RAM at once and uploads in the background.
// Nothing here touches the disk. Paths are absolute and must lie under `root`.

export const MEMORY_ERRORS = Object.freeze({
    PATH: 'ERR_ARO_MEMORY_PATH',
    UNSUPPORTED: 'ERR_ARO_MEMORY_UNSUPPORTED',
    SYNC: 'ERR_ARO_MEMORY_SYNC',
    CAPACITY: 'ENOSPC'
});
export const DEFAULT_MEMORY_LIMITS = Object.freeze({
    maxBytes: 512 * 1024 * 1024,
    // The companion's trace uploader keeps unsent records in this folder; a full outbox drops new ones.
    prefixes: Object.freeze([Object.freeze({ prefix: 'trace-outbox/', maxBytes: 8 * 1024 * 1024 })])
});

const ERROR_TEXT = { ENOENT: 'no such file or directory', EEXIST: 'file already exists', EISDIR: 'illegal operation on a directory',
    ENOTDIR: 'not a directory', ENOTEMPTY: 'directory not empty', EPERM: 'operation not permitted', EBADF: 'bad file descriptor',
    ENOSPC: 'no space left in companion memory', EXDEV: 'cross-device link not permitted' };

function bytesOf(data, options) {
    if (typeof data === 'string') return Buffer.from(data, (typeof options === 'string' ? options : options?.encoding) ?? 'utf8');
    if (Buffer.isBuffer(data)) return Buffer.from(data);
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    throw Object.assign(new TypeError('The "data" argument must be a string, Buffer or TypedArray'), { code: 'ERR_INVALID_ARG_TYPE' });
}
const encodingOf = (options) => (typeof options === 'string' ? options : options?.encoding) ?? null;
const flagOf = (options, fallback) => (typeof options === 'object' && options !== null && typeof options.flag === 'string' ? options.flag : fallback);

export function createMemoryTree({ root, routes, sink, limits = DEFAULT_MEMORY_LIMITS, now = Date.now, platform = process.platform }) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const base = paths.resolve(root);
    const files = new Map();
    const dirs = new Map([['', { rel: '', mtimeMs: now() }]]);
    const broken = new Map();
    const pending = new Set();
    let seq = 0;
    let total = 0;
    let failure = null;
    const counts = { durable: 0, batched: 0, refused: 0, discarded: 0 };
    const key = (rel) => (platform === 'win32' ? rel.toLowerCase() : rel);
    const shown = (rel) => (rel ? `<memory>/${rel}` : '<memory>');

    function error(code, syscall, rel, cause) {
        const message = code === MEMORY_ERRORS.PATH ? `This path is not part of companion memory: ${shown(rel)}`
            : code === MEMORY_ERRORS.UNSUPPORTED ? `Companion memory does not support ${syscall}: ${shown(rel)}`
                : code === MEMORY_ERRORS.SYNC ? `Companion memory could not be saved to the server: ${shown(rel)}`
                    : `${code}: ${ERROR_TEXT[code] ?? 'error'}, ${syscall} '${shown(rel)}'`;
        return Object.assign(new Error(message, cause ? { cause } : undefined), { code, syscall, path: shown(rel) });
    }
    function contains(absolute) {
        const relative = paths.relative(base, paths.resolve(absolute));
        return relative === '' || (!relative.startsWith('..') && !paths.isAbsolute(relative));
    }
    function relOf(absolute, syscall) {
        const relative = paths.relative(base, paths.resolve(String(absolute)));
        if (relative !== '' && (relative.startsWith('..') || paths.isAbsolute(relative))) throw error(MEMORY_ERRORS.PATH, syscall, String(absolute));
        return relative.split(paths.sep).join('/');
    }
    const parentOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
    const nameOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
    const absoluteOf = (rel) => (rel ? paths.join(base, ...rel.split('/')) : base);
    const file = (rel) => files.get(key(rel)) ?? null;
    const isDir = (rel) => dirs.has(key(rel));
    function routeOf(rel, syscall) {
        const kind = routes.route(rel);
        if (!kind) { counts.refused++; throw error(MEMORY_ERRORS.PATH, syscall, rel); }
        return kind;
    }
    function requireParent(rel, syscall) {
        const parent = parentOf(rel);
        if (!isDir(parent)) throw error(file(parent) ? 'ENOTDIR' : 'ENOENT', syscall, rel);
    }
    function usage(prefix) {
        let used = 0;
        for (const entry of files.values()) if (entry.rel.startsWith(prefix)) used += entry.data.length;
        return used;
    }
    function setFile(rel, data, opSeq = 0) {
        const previous = file(rel);
        const growth = data.length - (previous?.data.length ?? 0);
        if (growth > 0) {
            if (total + growth > limits.maxBytes) throw error(MEMORY_ERRORS.CAPACITY, 'write', rel);
            for (const { prefix, maxBytes } of limits.prefixes) {
                if (rel.startsWith(prefix) && usage(prefix) + growth > maxBytes) throw error(MEMORY_ERRORS.CAPACITY, 'write', rel);
            }
        }
        total += growth;
        files.set(key(rel), { rel: previous?.rel ?? rel, data, mtimeMs: now(), seq: Math.max(opSeq, previous?.seq ?? 0) });
    }
    function dropFile(rel) {
        const previous = file(rel);
        if (previous) { total -= previous.data.length; files.delete(key(rel)); }
    }
    // Every memory operation goes to the sink in creation order; the sink keeps that order.
    function submit(op, durable) {
        op.seq = ++seq;
        let promise;
        try { promise = Promise.resolve(sink.submit(op)); } catch (cause) { promise = Promise.reject(cause); }
        pending.add(promise);
        const settled = promise.then(() => { pending.delete(promise); }, (cause) => {
            pending.delete(promise);
            failure ??= cause;
            throw error(MEMORY_ERRORS.SYNC, op.op, op.path, cause);
        });
        counts[durable ? 'durable' : 'batched']++;
        // A batched upload failure surfaces through failure/flush(), not as an unhandled rejection.
        if (!durable) settled.catch(() => {});
        return settled;
    }
    async function put(rel, data, kind) {
        const op = { seq: 0, op: 'put', path: rel, data };
        if (kind === ROUTES.BATCHED) {
            setFile(rel, data);
            void submit(op, false);
            return;
        }
        await submit(op, true);
        // Acknowledgements may return out of order; RAM keeps the newest acknowledged write.
        if (op.seq > (file(rel)?.seq ?? 0)) setFile(rel, data, op.seq);
    }
    function append(rel, data, kind, waiters) {
        const stopped = broken.get(key(rel));
        if (stopped) throw error(MEMORY_ERRORS.SYNC, 'write', rel, stopped);
        const current = file(rel)?.data ?? Buffer.alloc(0);
        setFile(rel, Buffer.concat([current, data]));
        if (kind !== ROUTES.DURABLE && kind !== ROUTES.BATCHED) return null;
        const promise = submit({ seq: 0, op: 'append', path: rel, offset: current.length, data }, kind === ROUTES.DURABLE)
            .catch((cause) => {
                // The server copy no longer matches RAM; later appends to this file would fail anyway.
                broken.set(key(rel), cause);
                throw cause;
            });
        // Callers observe the result through await or sync(); never as an unhandled rejection.
        promise.catch(() => {});
        waiters?.push(promise);
        return promise;
    }

    function mkdirSync(absolute, options = {}) {
        const rel = relOf(absolute, 'mkdir');
        const recursive = typeof options === 'object' && options?.recursive === true;
        if (file(rel)) throw error('EEXIST', 'mkdir', rel);
        if (isDir(rel)) { if (recursive) return undefined; throw error('EEXIST', 'mkdir', rel); }
        if (!recursive) {
            requireParent(rel, 'mkdir');
            dirs.set(key(rel), { rel, mtimeMs: now() });
            return undefined;
        }
        const parts = rel.split('/');
        let first;
        for (let index = 1; index <= parts.length; index++) {
            const step = parts.slice(0, index).join('/');
            if (file(step)) throw error('ENOTDIR', 'mkdir', step);
            if (!isDir(step)) { dirs.set(key(step), { rel: step, mtimeMs: now() }); first ??= absoluteOf(step); }
        }
        return first;
    }
    function readFileSync(absolute, options) {
        const rel = relOf(absolute, 'open');
        const entry = file(rel);
        if (!entry) throw error(isDir(rel) ? 'EISDIR' : 'ENOENT', isDir(rel) ? 'read' : 'open', rel);
        const encoding = encodingOf(options);
        return encoding ? entry.data.toString(encoding) : Buffer.from(entry.data);
    }
    function readdirSync(absolute, options) {
        const rel = relOf(absolute, 'scandir');
        if (typeof options === 'object' && options?.recursive) throw error(MEMORY_ERRORS.UNSUPPORTED, 'readdir recursive', rel);
        if (!isDir(rel)) throw error(file(rel) ? 'ENOTDIR' : 'ENOENT', 'scandir', rel);
        const entries = [];
        for (const entry of dirs.values()) if (entry.rel && key(parentOf(entry.rel)) === key(rel)) entries.push([nameOf(entry.rel), true]);
        for (const entry of files.values()) if (key(parentOf(entry.rel)) === key(rel)) entries.push([nameOf(entry.rel), false]);
        entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        const withTypes = typeof options === 'object' && options?.withFileTypes === true;
        const folder = absoluteOf(rel);
        return entries.map(([name, directory]) => (withTypes ? direntOf(name, folder, directory) : name));
    }
    function statSync(absolute, options) {
        const rel = relOf(absolute, 'stat');
        if (typeof options === 'object' && options?.bigint) throw error(MEMORY_ERRORS.UNSUPPORTED, 'stat bigint', rel);
        const entry = file(rel);
        if (entry) return statsOf(entry.data.length, entry.mtimeMs, false);
        const folder = dirs.get(key(rel));
        if (folder) return statsOf(0, folder.mtimeMs, true);
        throw error('ENOENT', 'stat', rel);
    }
    function existsSync(absolute) {
        const rel = relOf(absolute, 'access');
        return Boolean(file(rel)) || isDir(rel);
    }
    function accessSync(absolute) {
        if (!existsSync(absolute)) throw error('ENOENT', 'access', relOf(absolute, 'access'));
    }
    function realpathSync(absolute) {
        const rel = relOf(absolute, 'realpath');
        const entry = file(rel) ?? dirs.get(key(rel));
        if (!entry) throw error('ENOENT', 'realpath', rel);
        return absoluteOf(entry.rel);
    }
    function rmdirSync(absolute) {
        const rel = relOf(absolute, 'rmdir');
        if (!isDir(rel)) throw error(file(rel) ? 'ENOTDIR' : 'ENOENT', 'rmdir', rel);
        if (!rel) throw error('EPERM', 'rmdir', rel);
        if (readdirSync(absolute).length) throw error('ENOTEMPTY', 'rmdir', rel);
        dirs.delete(key(rel));
    }

    async function writeFile(absolute, data, options) {
        const rel = relOf(absolute, 'open');
        const flag = flagOf(options, 'w');
        if (flag.startsWith('a')) return appendFile(absolute, data, options);
        if (!['w', 'wx', 'w+', 'wx+'].includes(flag)) throw error(MEMORY_ERRORS.UNSUPPORTED, `writeFile flag ${flag}`, rel);
        const kind = routeOf(rel, 'open');
        requireParent(rel, 'open');
        if (isDir(rel)) throw error('EISDIR', 'open', rel);
        if (flag.includes('x') && file(rel)) throw error('EEXIST', 'open', rel);
        const bytes = bytesOf(data, options);
        if (kind === ROUTES.DISCARD) { counts.discarded++; return undefined; }
        if (kind === ROUTES.LOCAL) { setFile(rel, bytes); return undefined; }
        await put(rel, bytes, kind);
        return undefined;
    }
    async function appendFile(absolute, data, options) {
        const rel = relOf(absolute, 'open');
        const kind = routeOf(rel, 'open');
        requireParent(rel, 'open');
        if (isDir(rel)) throw error('EISDIR', 'open', rel);
        const bytes = bytesOf(data, options);
        if (kind === ROUTES.DISCARD) { counts.discarded++; return undefined; }
        await append(rel, bytes, kind, null);
        return undefined;
    }
    async function rename(from, to) {
        const source = relOf(from, 'rename');
        const target = relOf(to, 'rename');
        const entry = file(source);
        if (!entry) throw error(isDir(source) ? MEMORY_ERRORS.UNSUPPORTED : 'ENOENT', 'rename', source);
        if (routes.synced(source)) throw error(MEMORY_ERRORS.UNSUPPORTED, 'rename of a memory file', source);
        const kind = routeOf(target, 'rename');
        requireParent(target, 'rename');
        if (isDir(target)) throw error('EPERM', 'rename', target);
        const data = entry.data;
        if (kind === ROUTES.DISCARD) { counts.discarded++; dropFile(source); return; }
        if (kind === ROUTES.LOCAL) { dropFile(source); setFile(target, data); return; }
        // The staged copy becomes the stored file only once the server has it.
        await put(target, data, kind);
        dropFile(source);
    }
    async function unlink(absolute) {
        const rel = relOf(absolute, 'unlink');
        if (isDir(rel)) throw error('EPERM', 'unlink', rel);
        if (!file(rel)) throw error('ENOENT', 'unlink', rel);
        const kind = routeOf(rel, 'unlink');
        if (kind === ROUTES.DURABLE) await submit({ seq: 0, op: 'unlink', path: rel }, true);
        else if (kind === ROUTES.BATCHED) void submit({ seq: 0, op: 'unlink', path: rel }, false);
        dropFile(rel);
    }
    async function rm(absolute, options = {}) {
        const rel = relOf(absolute, 'rm');
        if (!file(rel) && !isDir(rel)) {
            if (options?.force) return;
            throw error('ENOENT', 'rm', rel);
        }
        if (file(rel)) { await unlink(absolute); return; }
        if (!options?.recursive) throw Object.assign(error('EISDIR', 'rm', rel), { code: 'ERR_FS_EISDIR' });
        if (!rel) throw error('EPERM', 'rm', rel);
        const inside = (candidate) => key(candidate).startsWith(`${key(rel)}/`);
        for (const entry of [...files.values()].filter((item) => inside(item.rel)).sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
            await unlink(absoluteOf(entry.rel));
        }
        for (const entry of [...dirs.values()].filter((item) => inside(item.rel))) dirs.delete(key(entry.rel));
        dirs.delete(key(rel));
    }

    class MemoryFileHandle {
        constructor(rel, kind, writable) {
            this.rel = rel;
            this.kind = kind;
            this.writable = writable;
            this.closed = false;
            this.waiters = [];
            this.fd = -1;
        }
        check(syscall) {
            if (this.closed) throw error('EBADF', syscall, this.rel);
        }
        writeFile(data, options) {
            try {
                this.check('write');
                if (!this.writable) throw error('EBADF', 'write', this.rel);
                const bytes = bytesOf(data, options);
                if (this.kind === ROUTES.DISCARD) { counts.discarded++; return Promise.resolve(); }
                append(this.rel, bytes, this.kind, this.waiters);
                return Promise.resolve();
            } catch (cause) { return Promise.reject(cause); }
        }
        appendFile(data, options) { return this.writeFile(data, options); }
        async write(data, ...rest) {
            // Only sequential writes: the companion's logs are append-only. Positions or ranges fail loudly.
            if (rest.length) throw error(MEMORY_ERRORS.UNSUPPORTED, 'positional write', this.rel);
            const bytes = bytesOf(data);
            await this.writeFile(bytes);
            return { bytesWritten: bytes.length, buffer: data };
        }
        async sync() {
            this.check('fsync');
            const waiting = this.waiters.splice(0);
            const results = await Promise.allSettled(waiting);
            const rejected = results.find((result) => result.status === 'rejected');
            if (rejected) throw rejected.reason;
        }
        datasync() { return this.sync(); }
        async close() {
            if (this.closed) return;
            try { await this.sync(); } finally { this.closed = true; }
        }
        readFile(options) {
            try { this.check('read'); return Promise.resolve(readFileSync(absoluteOf(this.rel), options)); } catch (cause) { return Promise.reject(cause); }
        }
        stat() {
            try { this.check('fstat'); return Promise.resolve(statSync(absoluteOf(this.rel))); } catch (cause) { return Promise.reject(cause); }
        }
        [Symbol.asyncDispose]() { return this.close(); }
    }

    function open(absolute, flags = 'r') {
        try {
            const rel = relOf(absolute, 'open');
            if (typeof flags !== 'string') throw error(MEMORY_ERRORS.UNSUPPORTED, 'open with numeric flags', rel);
            if (flags === 'r' || flags === 'rs') {
                if (isDir(rel)) throw error('EISDIR', 'open', rel);
                if (!file(rel)) throw error('ENOENT', 'open', rel);
                return Promise.resolve(new MemoryFileHandle(rel, routes.route(rel), false));
            }
            const appendMode = ['a', 'a+', 'as', 'as+', 'ax', 'ax+'].includes(flags);
            const writeMode = ['w', 'w+', 'wx', 'wx+'].includes(flags);
            if (!appendMode && !writeMode) throw error(MEMORY_ERRORS.UNSUPPORTED, `open flag ${flags}`, rel);
            const kind = routeOf(rel, 'open');
            requireParent(rel, 'open');
            if (isDir(rel)) throw error('EISDIR', 'open', rel);
            if (flags.includes('x') && file(rel)) throw error('EEXIST', 'open', rel);
            if (kind === ROUTES.DISCARD) return Promise.resolve(new MemoryFileHandle(rel, kind, true));
            if (writeMode) {
                // Memory files are replaced by atomic rename and extended by append, never rewritten in place.
                if (kind !== ROUTES.LOCAL) throw error(MEMORY_ERRORS.UNSUPPORTED, 'open for rewrite of a memory file', rel);
                setFile(rel, Buffer.alloc(0));
            } else if (!file(rel)) setFile(rel, Buffer.alloc(0));
            return Promise.resolve(new MemoryFileHandle(rel, kind, true));
        } catch (cause) { return Promise.reject(cause); }
    }

    // Files the server sent for this session. Only memory files the routes accept.
    function load(entries) {
        for (const { path: rel, data } of entries) {
            if (!routes.synced(rel)) throw error(MEMORY_ERRORS.PATH, 'load', rel);
            mkdirSync(absoluteOf(parentOf(rel)), { recursive: true });
            setFile(rel, Buffer.from(data));
        }
    }
    // Current RAM content of every file, for diagnostics and tests.
    const entries = () => [...files.values()].map((entry) => ({ path: entry.rel, data: Buffer.from(entry.data) }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    // Waits for every upload that has been started, batched ones included.
    async function flush() {
        while (pending.size) await Promise.allSettled([...pending]);
        if (failure) throw error(MEMORY_ERRORS.SYNC, 'flush', '', failure);
    }
    const isHandle = (value) => value instanceof MemoryFileHandle;
    return { root: base, contains, mkdirSync, readFileSync, readdirSync, statSync, existsSync, accessSync, realpathSync, rmdirSync,
        writeFile, appendFile, rename, unlink, rm, open, load, entries, flush, isHandle,
        stats: () => ({ files: files.size, bytes: total, ops: seq, pending: pending.size, ...counts, failed: Boolean(failure) }) };
}

function statsOf(size, mtimeMs, directory) {
    const time = new Date(mtimeMs);
    return { dev: 0, ino: 0, mode: directory ? 0o40700 : 0o100600, nlink: 1, uid: 0, gid: 0, rdev: 0, size, blksize: 4096,
        blocks: Math.ceil(size / 512), atimeMs: mtimeMs, mtimeMs, ctimeMs: mtimeMs, birthtimeMs: mtimeMs,
        atime: time, mtime: time, ctime: time, birthtime: time,
        isFile: () => !directory, isDirectory: () => directory, isSymbolicLink: () => false, isBlockDevice: () => false,
        isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false };
}
function direntOf(name, parentPath, directory) {
    return { name, parentPath, path: parentPath, isFile: () => !directory, isDirectory: () => directory, isSymbolicLink: () => false,
        isBlockDevice: () => false, isCharacterDevice: () => false, isFIFO: () => false, isSocket: () => false };
}
