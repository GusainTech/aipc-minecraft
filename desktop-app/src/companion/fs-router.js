import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MEMORY_ERRORS } from './memory-tree.js';

// Routes the companion process's fs calls (owner decision 2026-10-19: memory lives on the
// server, the PC keeps it in RAM only, nothing user-related is written to disk):
//   - a path under the memory tree's root is served by the tree (the companion's data root);
//   - any write to a real path is refused (`ERR_ARO_DISK_WRITE`), so the companion cannot
//     write to disk by mistake; creating a folder that already exists is a harmless no-op;
//   - reads of real paths (the companion's own files, the game JAR, options.txt) pass through.
// The companion imports `node:fs/promises` by name. Replacing the functions on the builtin
// module and calling `syncBuiltinESMExports()` updates those bindings without editing
// the companion's code. Worker threads have their own module instances and only read files.

export const DISK_WRITE_ERROR = 'ERR_ARO_DISK_WRITE';
const { O_WRONLY = 1, O_RDWR = 2, O_CREAT = 0x100, O_TRUNC = 0x200, O_APPEND = 0x8 } = fs.constants;
const WRITE_FLAG_BITS = O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND;

let installed = null;

function writesWithFlags(flags) {
    if (flags === undefined || flags === null) return false;
    if (typeof flags === 'number') return (flags & WRITE_FLAG_BITS) !== 0;
    return /[wa+x]/.test(String(flags));
}
function pathOf(value) {
    if (typeof value === 'string') return path.resolve(value);
    if (Buffer.isBuffer(value)) return path.resolve(value.toString());
    if (value instanceof URL) return value.protocol === 'file:' ? path.resolve(fileURLToPath(value)) : null;
    return null;
}

export function installFsRouter({ tree, fsModule = fs, syncExports = syncBuiltinESMExports, allowWrite = () => false }) {
    if (installed) throw new Error('The fs router is already installed');
    const promises = fsModule.promises;
    const originals = { promises: {}, sync: {}, callback: {} };
    const refusals = new Map();
    const virtual = (value) => { const resolved = pathOf(value); return resolved !== null && tree.contains(resolved); };
    function refusal(syscall) {
        refusals.set(syscall, (refusals.get(syscall) ?? 0) + 1);
        // No path in the message: errors can reach traces, and paths can hold the Windows user name.
        return Object.assign(new Error(`Aro companion: writing to disk is disabled (${syscall})`), { code: DISK_WRITE_ERROR, syscall });
    }
    const unsupported = (syscall) => Object.assign(new Error(`Companion memory does not support ${syscall}`), { code: MEMORY_ERRORS.UNSUPPORTED, syscall });
    // A real write is allowed only where the caller says so (the companion process allows none).
    const realWriteRefused = (value) => { const resolved = pathOf(value); return resolved === null ? false : !allowWrite(resolved); };
    const existingFolder = (value, statSync) => { try { return statSync(value).isDirectory(); } catch { return false; } };
    const later = (operation) => Promise.resolve().then(operation);

    const promiseRoutes = {
        readFile: (original) => (file, options) => (tree.isHandle(file) ? file.readFile(options)
            : virtual(file) ? later(() => tree.readFileSync(pathOf(file), options)) : original(file, options)),
        writeFile: (original) => (file, data, options) => (tree.isHandle(file) ? file.writeFile(data, options)
            : virtual(file) ? tree.writeFile(pathOf(file), data, options)
                : realWriteRefused(file) ? Promise.reject(refusal('writeFile')) : original(file, data, options)),
        appendFile: (original) => (file, data, options) => (tree.isHandle(file) ? file.appendFile(data, options)
            : virtual(file) ? tree.appendFile(pathOf(file), data, options)
                : realWriteRefused(file) ? Promise.reject(refusal('appendFile')) : original(file, data, options)),
        mkdir: (original) => (folder, options) => (virtual(folder) ? later(() => tree.mkdirSync(pathOf(folder), options))
            : realWriteRefused(folder) && !existingFolder(folder, originals.sync.statSync ?? fsModule.statSync) ? Promise.reject(refusal('mkdir'))
                : original(folder, options)),
        readdir: (original) => (folder, options) => (virtual(folder) ? later(() => tree.readdirSync(pathOf(folder), options)) : original(folder, options)),
        stat: (original) => (file, options) => (virtual(file) ? later(() => tree.statSync(pathOf(file), options)) : original(file, options)),
        lstat: (original) => (file, options) => (virtual(file) ? later(() => tree.statSync(pathOf(file), options)) : original(file, options)),
        access: (original) => (file, mode) => (virtual(file) ? later(() => tree.accessSync(pathOf(file))) : original(file, mode)),
        realpath: (original) => (file, options) => (virtual(file) ? later(() => tree.realpathSync(pathOf(file))) : original(file, options)),
        unlink: (original) => (file) => (virtual(file) ? tree.unlink(pathOf(file))
            : realWriteRefused(file) ? Promise.reject(refusal('unlink')) : original(file)),
        rm: (original) => (file, options) => (virtual(file) ? tree.rm(pathOf(file), options)
            : realWriteRefused(file) ? Promise.reject(refusal('rm')) : original(file, options)),
        rmdir: (original) => (folder, options) => (virtual(folder) ? later(() => tree.rmdirSync(pathOf(folder)))
            : realWriteRefused(folder) ? Promise.reject(refusal('rmdir')) : original(folder, options)),
        rename: (original) => (from, to) => {
            const [a, b] = [virtual(from), virtual(to)];
            if (a && b) return tree.rename(pathOf(from), pathOf(to));
            if (a || b) return Promise.reject(Object.assign(new Error('EXDEV: cross-device link not permitted, rename'), { code: 'EXDEV', syscall: 'rename' }));
            return realWriteRefused(to) || realWriteRefused(from) ? Promise.reject(refusal('rename')) : original(from, to);
        },
        open: (original) => (file, flags, mode) => (virtual(file) ? tree.open(pathOf(file), flags ?? 'r')
            : writesWithFlags(flags) && realWriteRefused(file) ? Promise.reject(refusal('open')) : original(file, flags, mode))
    };
    // Other path-taking functions: unsupported on memory paths; refused on real paths when they write.
    const promiseWrites = ['copyFile', 'cp', 'link', 'symlink', 'truncate', 'chmod', 'lchmod', 'chown', 'lchown', 'utimes', 'lutimes', 'mkdtemp'];
    const promiseReads = ['readlink', 'opendir', 'statfs', 'watch', 'glob'];
    for (const name of promiseWrites) {
        promiseRoutes[name] = (original) => (...args) => {
            const targets = name === 'copyFile' || name === 'cp' || name === 'link' ? args.slice(0, 2) : name === 'symlink' ? [args[1]] : [args[0]];
            if (targets.some(virtual)) return Promise.reject(unsupported(name));
            return targets.some(realWriteRefused) ? Promise.reject(refusal(name)) : original(...args);
        };
    }
    for (const name of promiseReads) {
        promiseRoutes[name] = (original) => (...args) => (virtual(args[0]) ? Promise.reject(unsupported(name)) : original(...args));
    }

    // Synchronous and callback APIs: the companion's persistence does not use them on memory paths,
    // so memory paths serve only cheap reads; every real write is refused.
    const syncReads = {
        readFileSync: (file, options) => tree.readFileSync(pathOf(file), options),
        existsSync: (file) => tree.existsSync(pathOf(file)),
        statSync: (file, options) => tree.statSync(pathOf(file), options),
        lstatSync: (file, options) => tree.statSync(pathOf(file), options),
        readdirSync: (folder, options) => tree.readdirSync(pathOf(folder), options),
        accessSync: (file) => tree.accessSync(pathOf(file)),
        realpathSync: (file) => tree.realpathSync(pathOf(file))
    };
    const syncWrites = { writeFileSync: [0], appendFileSync: [0], renameSync: [0, 1], copyFileSync: [1], cpSync: [1], linkSync: [1],
        symlinkSync: [1], unlinkSync: [0], rmSync: [0], rmdirSync: [0], truncateSync: [0], chmodSync: [0], chownSync: [0],
        lchownSync: [0], utimesSync: [0], lutimesSync: [0], mkdtempSync: [0] };
    const callbackWrites = { writeFile: [0], appendFile: [0], rename: [0, 1], copyFile: [1], cp: [1], link: [1], symlink: [1],
        unlink: [0], rm: [0], rmdir: [0], truncate: [0], chmod: [0], chown: [0], lchown: [0], utimes: [0], lutimes: [0], mkdtemp: [0] };
    const callbackReads = ['readFile', 'readdir', 'stat', 'lstat', 'access', 'realpath', 'exists', 'opendir', 'readlink', 'createReadStream'];

    function replace(target, store, name, wrapper) {
        if (typeof target[name] !== 'function') return;
        store[name] = target[name];
        target[name] = wrapper(store[name]);
    }
    for (const [name, wrapper] of Object.entries(promiseRoutes)) replace(promises, originals.promises, name, wrapper);
    for (const [name, read] of Object.entries(syncReads)) {
        replace(fsModule, originals.sync, name, (original) => {
            const routed = (file, ...rest) => (virtual(file) ? read(file, ...rest) : original(file, ...rest));
            if (typeof original.native === 'function') routed.native = (file, ...rest) => (virtual(file) ? read(file, ...rest) : original.native(file, ...rest));
            return routed;
        });
    }
    for (const [name, positions] of Object.entries(syncWrites)) {
        replace(fsModule, originals.sync, name, (original) => (...args) => {
            const targets = positions.map((index) => args[index]);
            if (targets.some(virtual)) throw unsupported(name);
            if (targets.some(realWriteRefused)) throw refusal(name);
            return original(...args);
        });
    }
    replace(fsModule, originals.sync, 'mkdirSync', (original) => (folder, options) => {
        if (virtual(folder)) return tree.mkdirSync(pathOf(folder), options);
        if (realWriteRefused(folder) && !existingFolder(folder, originals.sync.statSync)) throw refusal('mkdirSync');
        return original(folder, options);
    });
    replace(fsModule, originals.sync, 'openSync', (original) => (file, flags, mode) => {
        if (virtual(file)) throw unsupported('openSync');
        if (writesWithFlags(flags) && realWriteRefused(file)) throw refusal('openSync');
        return original(file, flags, mode);
    });
    const callbackFailure = (args, failure) => {
        const callback = args.findLast((value) => typeof value === 'function');
        if (!callback) throw failure;
        process.nextTick(callback, failure);
    };
    for (const [name, positions] of Object.entries(callbackWrites)) {
        replace(fsModule, originals.callback, name, (original) => (...args) => {
            const targets = positions.map((index) => args[index]);
            if (targets.some(virtual)) return callbackFailure(args, unsupported(name));
            if (targets.some(realWriteRefused)) return callbackFailure(args, refusal(name));
            return original(...args);
        });
    }
    replace(fsModule, originals.callback, 'mkdir', (original) => (folder, ...args) => {
        if (virtual(folder)) return callbackFailure(args, unsupported('mkdir'));
        if (realWriteRefused(folder) && !existingFolder(folder, originals.sync.statSync)) return callbackFailure(args, refusal('mkdir'));
        return original(folder, ...args);
    });
    replace(fsModule, originals.callback, 'open', (original) => (file, ...args) => {
        if (virtual(file)) return callbackFailure(args, unsupported('open'));
        const flags = typeof args[0] === 'function' ? undefined : args[0];
        if (writesWithFlags(flags) && realWriteRefused(file)) return callbackFailure(args, refusal('open'));
        return original(file, ...args);
    });
    for (const name of callbackReads) {
        replace(fsModule, originals.callback, name, (original) => (file, ...args) => {
            if (!virtual(file)) return original(file, ...args);
            if (name === 'exists') {
                const callback = args.findLast((value) => typeof value === 'function');
                process.nextTick(callback, tree.existsSync(pathOf(file)));
                return undefined;
            }
            if (name === 'createReadStream') throw unsupported(name);
            return callbackFailure(args, unsupported(name));
        });
    }
    replace(fsModule, originals.callback, 'createWriteStream', (original) => (file, options) => {
        if (virtual(file)) throw unsupported('createWriteStream');
        if (realWriteRefused(file)) throw refusal('createWriteStream');
        return original(file, options);
    });
    syncExports();

    function uninstall() {
        if (installed !== handle) return;
        Object.assign(promises, originals.promises);
        Object.assign(fsModule, originals.sync, originals.callback);
        syncExports();
        installed = null;
    }
    const handle = { uninstall, refusals: () => Object.fromEntries(refusals) };
    installed = handle;
    return handle;
}
