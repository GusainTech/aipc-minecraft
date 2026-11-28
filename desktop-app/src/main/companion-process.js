import path from 'node:path';
import { TRANSPORT_REQUESTS, START_ERROR_MAX } from '../companion/companion-transport.js';

// Runs the companion (src/companion/companion-entry.js) in an Electron utility process and connects
// it to the main process. `fork` is Electron's utilityProcess.fork, passed in by main.js; nothing
// here imports electron. The companion process gets an allowlist of OS variables and a V8 heap cap (a utility
// process honours only --js-flags), and never the device token: its requests (memory operations
// and the companion's service requests, see companion-transport.js) come here and `onRequest` answers them.
// The companion is asked to stop by message and then ended by its own PID (with `killTree`, its child
// processes too), never by process name. giveSchematic hands it a .litematic file the player
// dropped into the app and resolves to the companion's answer. setHostPlayers passes on each report of
// where the world's players are; it has no answer. setView starts or stops Aro's renderer for an open
// view (options.camera 'first' looks through Aro's eyes, else from behind), and setViewCamera switches
// the camera of the running one without restarting it.

// Provisional until the companion is measured in real games (design 7.3, slice S3).
export const HEAP_MB = 1536;
const READY_MS = 120000;
const STOP_MS = 20000;
const EXIT_MS = 5000;

// APPDATA lets the companion find the game's own files (.minecraft versions, assets, options.txt), which
// it only reads. PATH holds only System32 and its PowerShell folder: at connect the companion runs one
// bounded powershell.exe to read the game window size, and that lookup cannot be redirected.
export function companionEnv(source = process.env) {
    const system = source.SystemRoot ?? source.SYSTEMROOT ?? 'C:\\Windows';
    const env = { SystemRoot: system, WINDIR: system,
        PATH: [path.win32.join(system, 'System32'), path.win32.join(system, 'System32', 'WindowsPowerShell', 'v1.0')].join(';') };
    for (const key of ['TEMP', 'TMP', 'APPDATA']) if (typeof source[key] === 'string') env[key] = source[key];
    return env;
}

const describe = (error) => ({ code: typeof error?.code === 'string' ? error.code : 'ERR_COMPANION_REQUEST',
    message: String(error?.message ?? error).slice(0, 300) });

const forkCompanion = (fork, entry, { heapMb, env }) => fork(entry, [], { serviceName: 'Aro companion', stdio: 'ignore', env,
    execArgv: [`--js-flags=--max-old-space-size=${heapMb}`] });

// A companion process started before the player invites (companion-session.js warm): once it says 'hello' it is
// asked to prepare one session root (preload: { companionSourceDir, root, characterId }, companion-runtime.js
// prepareCompanion), so the invite finds the process started and the engine read. launchCompanion({ spare })
// takes it over for that session; dispose() ends it unused. `prepared` resolves to whether the preparation worked.
export function spawnCompanion({ fork, entry, preload, heapMb = HEAP_MB, env = companionEnv(), stopMs = STOP_MS, exitMs = EXIT_MS, killTree = null }) {
    const child = forkCompanion(fork, entry, { heapMb, env });
    let exitCode, taken = false, hello = false, resolvePrepared;
    const prepared = new Promise((resolve) => { resolvePrepared = resolve; });
    const exited = new Promise((resolve) => {
        child.once('exit', (code) => { exitCode = code ?? 0; resolvePrepared(false); resolve(exitCode); });
    });
    const post = (message) => { if (exitCode === undefined) { try { child.postMessage(message); } catch { /* Its exit settles everything. */ } } };
    function onMessage(message) {
        if (taken || !message || typeof message !== 'object') return;
        if (message.type === 'hello') { hello = true; post({ type: 'preload', options: preload }); }
        else if (message.type === 'preloaded') resolvePrepared(true);
        else if (message.type === 'preload-failed') resolvePrepared(false);
    }
    child.on('message', onMessage);
    async function exitWithin(ms) {
        let timer;
        await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
        clearTimeout(timer);
    }
    return { preload, prepared, exited,
        // The process for launchCompanion, once: { child, hello } (hello: it already asked for its start), or null
        // when it exited or was taken.
        take() {
            if (taken || exitCode !== undefined) return null;
            taken = true;
            child.removeListener('message', onMessage);
            return { child, hello };
        },
        // Ends an unused process: it holds no session, so it is asked once and then ended by its PID.
        async dispose() {
            if (taken) return;
            taken = true;
            child.removeListener('message', onMessage);
            post({ type: 'stop' });
            await exitWithin(Math.min(stopMs, 2000));
            if (exitCode === undefined) {
                try { if (killTree && child.pid) await killTree(child.pid); else child.kill(); } catch { /* Already gone. */ }
                await exitWithin(exitMs);
            }
        },
        get pid() { return child.pid ?? null; }, get running() { return exitCode === undefined && !taken; } };
}

// options: what companion-runtime.js startCompanion needs (the companion folder, virtual root, character, world,
// port, service address, memory files). onRequest(message, { signal }) resolves to the reply value.
// onEvent(message) receives 'status' (and the other companion events) as they arrive. spare: a process from
// spawnCompanion prepared for options.root; without it, or when it is gone, a new process starts.
export function launchCompanion({ fork, entry, options, onRequest, onEvent = () => {}, heapMb = HEAP_MB, env = companionEnv(),
    readyMs = READY_MS, stopMs = STOP_MS, exitMs = EXIT_MS, killTree = null, spare = null }) {
    const reused = spare?.preload?.root === options?.root ? spare.take() : null;
    const child = reused?.child ?? forkCompanion(fork, entry, { heapMb, env });
    const requests = new Map();
    // Schematic name -> resolvers waiting for the companion's 'schematic' answers, in order.
    const schematics = new Map();
    const settleSchematics = () => {
        for (const [name, waiting] of schematics) for (const resolve of waiting) resolve({ name, ok: false, error: { code: 'ERR_COMPANION_EXITED', message: 'Aro is not in the world.' } });
        schematics.clear();
    };
    let started = false, exitCode, stopping = null, resolveReady, rejectReady, resolveStopped;
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const stopped = new Promise((resolve) => { resolveStopped = resolve; });
    ready.catch(() => {});
    const exited = new Promise((resolve) => {
        child.once('exit', (code) => {
            exitCode = code ?? 0;
            for (const controller of requests.values()) controller.abort(new Error('The companion exited'));
            settleSchematics();
            rejectReady(Object.assign(new Error('The companion exited'), { code: 'ERR_COMPANION_EXITED' }));
            resolveStopped(null);
            resolve(exitCode);
        });
    });
    const readyTimer = setTimeout(() => { rejectReady(Object.assign(new Error('The companion did not start in time'), { code: 'ERR_COMPANION_TIMEOUT' })); }, readyMs);
    ready.then(() => clearTimeout(readyTimer), () => clearTimeout(readyTimer));
    function post(message) {
        if (exitCode === undefined) { try { child.postMessage(message); } catch { /* The companion process is gone; its exit settles everything. */ } }
    }
    if (reused?.hello) { started = true; post({ type: 'start', options }); }
    child.on('message', (message) => {
        if (!message || typeof message !== 'object') return;
        if (message.type === 'abort') { requests.get(message.id)?.abort(new Error('The companion cancelled the request')); return; }
        if (TRANSPORT_REQUESTS.includes(message.type)) {
            if (!Number.isSafeInteger(message.id) || requests.has(message.id)) return;
            const controller = new AbortController();
            requests.set(message.id, controller);
            Promise.resolve().then(() => onRequest(message, { signal: controller.signal })).then(
                (value) => post({ type: 'reply', id: message.id, ok: true, value: value ?? null }),
                (error) => post({ type: 'reply', id: message.id, ok: false, error: describe(error) })
            ).finally(() => requests.delete(message.id));
            return;
        }
        if (message.type === 'hello') {
            if (!started && !stopping) { started = true; post({ type: 'start', options }); }
            return;
        }
        if (message.type === 'ready') resolveReady();
        else if (message.type === 'failed') {
            rejectReady(Object.assign(new Error(String(message.error?.message ?? 'The companion could not start').slice(0, START_ERROR_MAX)),
                { code: typeof message.error?.code === 'string' ? message.error.code : 'ERR_COMPANION_FAILED' }));
        } else if (message.type === 'stopped') resolveStopped(message.result ?? { saved: false, error: null });
        else if (message.type === 'schematic') {
            const waiting = schematics.get(message.name);
            waiting?.shift()?.({ name: message.name, ok: message.ok === true,
                ...(message.ok === true ? { summary: message.summary ?? null } : { error: describe(message.error ?? 'The companion refused the schematic') }) });
            if (waiting?.length === 0) schematics.delete(message.name);
            return;
        }
        try { onEvent(message); } catch { /* The caller's handler cannot break the companion's lifecycle. */ }
    });
    // The companion leaves the world in its own save order, then its process ends. Resolves to the companion's
    // { saved, error }, or saved: false when it exited or did not answer in time.
    // Resolves when the companion process exited, or after `ms`.
    async function exitWithin(ms) {
        let timer;
        await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
        clearTimeout(timer);
    }
    // progress(): the memory uploader's { uploading, answeredAt } (companion-memory-sync.js). The companion's last
    // writes wait until the service stored them, so stopMs counts from the last upload the service answered, and an
    // upload in flight (bounded by its own timeout) holds the wait: a large final save is no longer cut off (#497).
    function stop({ progress = null } = {}) {
        stopping ??= (async () => {
            post({ type: 'stop' });
            const started = Date.now();
            let timer;
            const late = new Promise((resolve) => {
                const check = () => {
                    const state = progress?.();
                    const quiet = state?.uploading ? 0 : Date.now() - Math.max(started, state?.answeredAt ?? 0);
                    if (quiet >= stopMs) resolve('timeout');
                    else timer = setTimeout(check, stopMs - quiet);
                };
                timer = setTimeout(check, stopMs);
            });
            const result = await Promise.race([stopped, late]);
            clearTimeout(timer);
            if (exitCode === undefined) {
                // A PowerShell lookup the companion started may still run under the companion process: end the whole tree.
                try { if (killTree && child.pid) await killTree(child.pid); else child.kill(); } catch { /* Already gone. */ }
                await exitWithin(exitMs);
            }
            if (exitCode === undefined) {
                try { child.kill(); } catch { /* Already gone. */ }
                await exitWithin(exitMs);
            }
            if (result && result !== 'timeout') return { saved: result.saved === true, error: result.error ?? null };
            return { saved: false, error: { code: result === 'timeout' ? 'ERR_COMPANION_STOP_TIMEOUT' : 'ERR_COMPANION_EXITED',
                message: result === 'timeout' ? 'The companion did not stop in time' : 'The companion exited before it saved' } };
        })();
        return stopping;
    }
    function giveSchematic(name, bytes) {
        if (exitCode !== undefined || stopping) return Promise.resolve({ name, ok: false, error: { code: 'ERR_COMPANION_EXITED', message: 'Aro is not in the world.' } });
        return new Promise((resolve) => {
            if (!schematics.has(name)) schematics.set(name, []);
            schematics.get(name).push(resolve);
            post({ type: 'schematic', name, bytes });
        });
    }
    return { ready, exited, stop, giveSchematic,
        // Where the hosting game says its players are (src/core/player-positions.js), for the engine.
        setHostPlayers: report => { if (!stopping) post({ type: 'player-positions', report }); },
        // Who is who in the world (the engine's engine/multiplayer): the Helper's hash of the owner's name and friends' Aro.
        setWorldRoles: roles => { if (!stopping) post({ type: 'world-roles', roles }); },
        setView: (id, diagnostics = false, viewOptions) => { if (!stopping) post({ type: 'aro-view', id,
            ...(diagnostics === true ? { diagnostics: true } : {}), ...(viewOptions?.nativeState === true ? { nativeState: true } : {}),
            ...(Number.isSafeInteger(viewOptions?.fallback) ? { fallback: viewOptions.fallback } : {}),
            ...(viewOptions?.camera === 'first' ? { camera: 'first' } : {}) }); },
        setViewCamera: camera => { if (!stopping) post({ type: 'aro-view-camera', camera: camera === 'first' ? 'first' : 'third' }); },
        get pid() { return child.pid ?? null; }, get running() { return exitCode === undefined; } };
}
