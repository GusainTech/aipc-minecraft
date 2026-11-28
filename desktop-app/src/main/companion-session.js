import { EventEmitter } from 'node:events';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { isGatewayBaseUrl } from '../core/gateway-config.js';
import { classifyJoinFailure, describeJoinFailure } from '../core/join-failure.js';
import { cleanWorldName, deriveWorldId, deriveWorldNameId } from '../core/world-key.js';
import { MAX_GAME_JARS } from '../core/game-jar.js';
import { createCompanionFetchHandler, lostConnection } from './companion-fetch.js';
import { MEMORY_SYNC_ERRORS, createMemorySync } from './companion-memory-sync.js';
import { createSessionView } from './session-view.js';
import { VIEW_RENDER_SOURCE } from '../core/native-view-wire.js';
import { COMPANION_TRANSPORT, COMPANION_PATH, GATEWAY_CONTRACT_PATH, COMPANION_REF, POLL_MS, REQUEST_MS, SESSION_ID, SESSION_LEASE_MS,
    SESSION_STATES, createMemoryRoutes, findMinecraftVersion, isCompanionMemory, isCompanionInfo, memoryUploadMs, readLimit, PLAY_MODES, NEMESIS_CHARACTER_ID } from '@companion/protocol';

// The companion on this PC (owner decision 2026-10-19; the legacy cloud companion it replaced was
// removed on 2026-10-21): the service keeps the brain and all memory, this PC runs the companion in a
// utility process (src/companion/), and the main process holds the device token, the session lease
// and the RAM copy of memory. Nothing user-related is written to disk.
//   start: create the session (player-app-v1), fetch the memory
//   files and the world-key secret, key the world, start the companion, report in-game. The lease is
//   renewed every POLL_MS from creation on, so a slow first start keeps it.
//   running: keep renewing the lease, upload memory in order (companion-memory-sync.js), pass
//   the companion's service requests through the main-side checks (companion-fetch.js).
//   stop: the companion leaves in its own save order, the remaining memory uploads finish, and DELETE
//   confirms { stopped, saved }. Both waits last while uploads keep being stored: the leave gives up after
//   20 s and the remaining uploads after finalSaveMs in which no upload was in flight or answered (#497).
// `launch(params)` starts the companion process (companion-process.js launchCompanion with Electron's fork).

export const CHARACTER_ID = 'aro';
const HELLO_SECRET = /^[0-9a-f]{64}$/;
// A friend's Aro in a host's world (Bring my Aro): its numbered name and the world's key name (the host's address).
const GUEST_NAME = /^[A-Za-z0-9_]{3,16}$/;
const KEY_NAME = /^friend:(?:[a-z0-9]{6}|[a-z0-9]{1,12}-[a-z0-9]{4})$/;
const STATES = new Set(SESSION_STATES);
const FINAL_SAVE_MS = 10000;
const FILES_MS = 120000;
const GZIP_FROM_BYTES = 64 * 1024;
const gzip = promisify(zlib.gzip);

// The service plays only with the companion it runs. The updater downloads on its own and then shows
// its restart prompt (main marks the update urgent through onUpdateRequired).
const UPDATE_REQUIRED = 'Update Aro to keep playing: the update downloads by itself, then restart Aro to install it.';

// Why a stop did not save, as one code for the usage event play_stopped (#497: the player saw only "couldn't be
// saved", and nothing anywhere said why). The first cause in this order wins: the service refused a write
// (refused:<its code>), the service no longer had the session, Aro's leave did not finish, the last uploads did not
// finish, there was no session, or the service did not confirm the stop or the save.
const LEAVE_FAILURES = Object.freeze({ ERR_COMPANION_STOP_TIMEOUT: 'leave_timeout', ERR_COMPANION_EXITED: 'companion_exited',
    ERR_ARO_MEMORY_SYNC: 'leave_upload_failed' });
export function saveFailure({ left = null, uploadError = null, sync = null, hadSession = false, result = null }) {
    const refusal = sync?.stats().refusal;
    if (refusal) return `refused:${refusal}`;
    if (sync?.closed?.code === MEMORY_SYNC_ERRORS.ENDED) return 'session_ended';
    if (left && left.saved !== true) return LEAVE_FAILURES[left.error?.code] ?? 'leave_failed';
    if (uploadError) return uploadError.code === MEMORY_SYNC_ERRORS.TIMEOUT ? 'upload_timeout' : 'upload_stopped';
    if (!hadSession) return 'no_session';
    if (result?.stopped !== true) return 'stop_unconfirmed';
    return 'service_not_saved';
}

// What the player reads when the service paused Aro mid-game (the companion's codes from companion-runtime.js).
const PAUSES = Object.freeze({
    DAILY_ALLOWANCE: 'Aro reached today’s play limit on this PC and left your world. Aro can join again tomorrow.',
    GLOBAL_DAILY_ALLOWANCE: 'Aro is taking a short break: the Aro service reached its limit for now, so Aro left your world. Try again later.',
    TESTING_PAUSED: 'Aro is paused for maintenance, so Aro left your world. Try again a little later.'
});
// The steps of a start in order, and the usage event field for the time from one step to the next (the analytics
// event invite_timing, products/server/src/runtime/analytics-events.js): created after start is the session, files
// Aro's memory, loaded the companion process with the engine's modules (from the memory's arrival), configured the
// service's configuration and the engine's init, connecting the engine's own preparation, ready Minecraft's login and
// spawn, in_game the in-game report.
const START_STEPS = Object.freeze([['created', 'create_ms'], ['files', 'files_ms'], ['loaded', 'load_ms'], ['configured', 'config_ms'],
    ['connecting', 'prepare_ms'], ['ready', 'join_ms'], ['in_game', 'report_ms']]);
// Why a start failed, as one code: the join failure's own code (join-failure.js), else what the companion said.
function startError(run) {
    if (run.limit) return 'limit';
    if (run.updateRequired) return 'update_required';
    if (run.joinFailure?.code) return run.joinFailure.code;
    const message = String(run.joinError?.message ?? '');
    if (run.joinError?.code === 'ERR_COMPANION_TIMEOUT') return 'start_timeout';
    if (run.joinError?.code === 'ERR_COMPANION_EXITED' || run.companionFailed) return 'companion_exited';
    if (/rejected the invitation/i.test(message)) return 'kicked';
    if (/closed before entering the world/i.test(message)) return 'closed';
    if (/connection refused/i.test(message)) return 'refused';
    if (/^Could not join Minecraft/i.test(message)) return 'join_timeout';
    if (run.joinError) return 'join_other';
    return run.id ? 'other' : 'no_session';
}
export function startTiming(run, now) {
    const marks = run.marks ?? {};
    const timing = { result: marks.in_game !== undefined ? 'in_game' : run.cancelled && !run.failed ? 'stopped' : 'failed',
        stage: 'start', warm: run.warm === true, ...(Number.isSafeInteger(run.launch) ? { launch: run.launch } : {}),
        ...(run.id ? { session: run.id } : {}), total_ms: Math.max(0, now - marks.start) };
    let previous = marks.start;
    for (const [stage, field] of START_STEPS) {
        if (marks[stage] === undefined) continue;
        timing[field] = Math.max(0, marks[stage] - previous);
        previous = marks[stage];
        timing.stage = stage;
    }
    if (timing.result === 'failed') timing.error = startError(run);
    return timing;
}

export class CompanionSession extends EventEmitter {
    // onUpdateRequired: the service refused this app's companion; main starts the update right away.
    // spawn({ preload }): a companion process prepared before the player invites (companion-process.js spawnCompanion);
    // without it every start launches its own process.
    constructor({ launch, spawn = null, companionRef, companionSourceDir, fetchImpl = fetch, pollMs = POLL_MS, leaseMs = SESSION_LEASE_MS,
        characterId = CHARACTER_ID, finalSaveMs = FINAL_SAVE_MS, now = Date.now, onUpdateRequired = () => {}, diagnostics = false, nativeView = null }) {
        super();
        if (typeof launch !== 'function' || !COMPANION_REF.test(companionRef ?? '') || !path.isAbsolute(companionSourceDir ?? '')) {
            throw new Error('Aro isn’t available in this version yet.');
        }
        Object.assign(this, { launch, spawn: typeof spawn === 'function' ? spawn : null, companionRef, companionSourceDir, fetch: fetchImpl,
            pollMs, leaseMs, characterId, finalSaveMs, now, onUpdateRequired });
        // The prepared companion process waiting for the next invite: { preload, handle }, or null.
        this.spare = null;
        // Companion processes this app run has launched, prepared ones included (the timing's `launches`).
        this.launches = 0;
        this.diagnostics = diagnostics === true;
        this.nativeView = nativeView;
        // services pass the open save's identity (SessionSource.identifyWorld) only to a session that keys worlds.
        this.wantsWorldIdentity = true;
        this.state = 'idle';
        this.detail = '';
        this.run = null;
        // The limit that refused or ended the last session ({ code, resetAt }), or null.
        this.limit = null;
    }

    // Prepares a companion process for the next invite while a world is listed and Aro is not playing (services
    // warmCompanion): it starts and reads the engine now (companion-runtime.js prepareCompanion), so an invite
    // starts with that work done. It gets only the engine folder, a fresh memory root and the character id; a
    // session's memory, token and world come with its start. A process serves one session and is never reused.
    warm() {
        if (!this.spawn || this.run || this.spare?.handle.running) return false;
        const preload = { companionSourceDir: this.companionSourceDir, root: path.resolve(`/aro-memory-${randomUUID()}`), characterId: this.characterId };
        let handle;
        try { handle = this.spawn({ preload }); } catch { this.spare = null; return false; }
        this.launches += 1;
        const spare = { preload, handle };
        this.spare = spare;
        void handle.exited.then(() => { if (this.spare === spare) this.spare = null; });
        return true;
    }

    // Ends the prepared process (no world listed for a while, or the app quits).
    async coolDown() {
        const spare = this.spare;
        this.spare = null;
        await spare?.handle.dispose();
    }

    getStatus() {
        return { state: this.state, detail: this.detail, pid: this.run?.body?.pid ?? null, logs: [], ...(this.run?.reconnecting && this.state === 'in-game' ? { reconnecting: true } : {}),
            ...(this.run?.nemesisMode ? { mode: PLAY_MODES.NEMESIS } : {}), ...(this.limit ? { limit: { ...this.limit } } : {}) };
    }

    // Main-process only: reuse the running session's token for chat.
    getAccess() {
        return this.run && !this.run.cancelled ? { baseUrl: this.run.baseUrl, token: this.run.token } : null;
    }

    setState(state, detail) {
        this.state = state;
        this.detail = detail;
        this.emit('state', { state, detail, ...(this.run?.reconnecting && state === 'in-game' ? { reconnecting: true } : {}),
            ...(this.run?.nemesisMode ? { mode: PLAY_MODES.NEMESIS } : {}), ...(this.limit ? { limit: { ...this.limit } } : {}) });
    }

    // One request to the companion session API. Every call here is safe to send twice (request
    // ids, memory seq numbers, stop results), so one that lost its connection is sent once more.
    // timeoutMs may be a function of the JSON body's bytes (memoryUploadMs); the time starts after gzip.
    async request(access, method, suffix, body, { signal, timeoutMs = REQUEST_MS } = {}) {
        if (!isGatewayBaseUrl(access.baseUrl, { allowLoopbackHttp: true }) || !access.token) {
            throw new Error('Aro isn’t available in this version yet.');
        }
        signal?.throwIfAborted();
        let payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const limitMs = typeof timeoutMs === 'function' ? timeoutMs(payload?.length ?? 0) : timeoutMs;
        const headers = { authorization: `Bearer ${access.token}`, 'content-type': 'application/json' };
        if (payload && payload.length >= GZIP_FROM_BYTES) { payload = await gzip(payload); headers['content-encoding'] = 'gzip'; }
        const deadline = AbortSignal.timeout(limitMs);
        const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const send = () => this.fetch(`${access.baseUrl}${COMPANION_PATH}${suffix}`, { method, redirect: 'error', signal: combined, headers,
            ...(payload ? { body: payload } : {}) });
        let response;
        try {
            try { response = await send(); }
            catch (error) { if (!lostConnection(error) || combined.aborted) throw error; response = await send(); }
        } catch (error) { throw Object.assign(new Error('Could not reach Aro.', { cause: error }), { transient: true }); }
        if (!response.ok) {
            const error = new Error('Aro refused the request.');
            error.status = response.status;
            error.transient = response.status >= 500 || response.status === 429;
            error.permanent = !error.transient;
            let refusal = null;
            try { const text = await response.text(); refusal = text.length <= 4096 ? JSON.parse(text) : null; } catch { refusal = null; }
            error.code = typeof refusal?.error === 'string' ? refusal.error : null;
            error.through = Number.isSafeInteger(refusal?.through) ? refusal.through : null;
            error.limit = readLimit(refusal);
            throw error;
        }
        return await response.json();
    }

    async describe(access, { signal } = {}) {
        const value = await this.request(access, 'GET', '', undefined, { signal });
        signal?.throwIfAborted();
        if (!isCompanionInfo(value) || !value.transports?.includes(COMPANION_TRANSPORT)) {
            throw new Error('Update Aro to play.');
        }
        return value;
    }

    // world: { host, port, protocol, gameVersion, name?, identity?, loader?, knownModded?, noHelper?, hello? }, where identity
    // ({ gameDir, folder }: SessionSource.identifyWorld or identifyLocalWorld) keys the same save to the
    // same memories (without it the world's name does), and
    // loader (the mod loader the Helper or the status ping named) and knownModded (Aro already failed to
    // join it as a modded world) only explain a failed join (src/core/join-failure.js), as does noHelper (found
    // without the Helper, so a modded refusal asks for a Minecraft restart). hello is the
    // world's aro:hello secret (64 hex) when the Helper bridge is on; only the companion process gets it. A friend's Aro
    // entering a host's world (Bring my Aro) adds username (its numbered name, aro2) and keyName (friend:<host code>):
    // the world is then keyed by the host's fixed address, whatever its shown name.
    // gameJars (src/core/game-jar.js) are where the running game's client jar may lie, for Aro's view only.
    // renameAro(name) is the account rename of the app's Name field (services saveAroName); given for the player's own
    // world, it lets Aro's set_my_name save a name the inviting player gave it in game. A friend's Aro (Bring my Aro)
    // and Rival Mode never get it.
    async start({ baseUrl, token, world, mode = PLAY_MODES.NORMAL, prepareNemesis, renameAro = null, checkReconnectWorld = null, measureResponse = false }) {
        const nemesis = mode === PLAY_MODES.NEMESIS;
        const characterId = nemesis ? NEMESIS_CHARACTER_ID : this.characterId;
        const routes = createMemoryRoutes(characterId);
        if (this.run) return { ok: false, error: 'The companion is already starting or running.' };
        if (world?.host !== '127.0.0.1' || !Number.isInteger(world.port) || world.port < 1 || world.port > 65535
            || findMinecraftVersion(world.gameVersion, world.protocol) === null) {
            return { ok: false, error: 'The companion needs a local Java world on a supported version.' };
        }
        const run = { baseUrl, token, id: null, nemesisMode: nemesis, cancelled: false, failed: false, timer: null, companion: null, sync: null, limit: null,
            connected: false, worldClosed: false, reconnecting: false, reconnectFailed: false, checkReconnectWorld, companionFailed: false, updateRequired: false, lastLease: this.now(),
            hints: { loader: world.loader ?? null, knownModded: world.knownModded === true }, noHelper: world.noHelper === true, joinError: null, joinFailure: null,
            renameAro: !nemesis && !GUEST_NAME.test(world.username ?? '') && typeof renameAro === 'function' ? renameAro : null };
        this.run = run;
        // When each step of this start was reached (startTiming); the services add their own checks before it.
        run.marks = { start: this.now() };
        run.mark = (stage) => {
            if (run.marks[stage] !== undefined || run.cancelled) return;
            run.marks[stage] = this.now();
            if (this.run === run) this.emit('start-progress', { stage });
        };
        const current = () => this.run === run && !run.cancelled && this.state === 'in-game';
        const onFrame = (event, source) => this.emit('aro-view', this.diagnostics && event.frame ? { ...event, source } : event);
        const onStatus = event => this.emit('aro-view-status', event);
        const onPerformance = metrics => { if (this.diagnostics && this.run === run && !run.cancelled) this.emit('performance', { metrics }); };
        run.view = createSessionView({ world, startNative: nemesis ? null : this.nativeView,
            legacy: (id, diagnostics, options) => run.companion?.setView?.(id, diagnostics, options),
            legacyCamera: camera => run.companion?.setViewCamera?.(camera),
            current, onPerformance, onStatus,
            onFrame: event => onFrame(event, event.frame?.type === 'native' ? VIEW_RENDER_SOURCE.ATTACHED : VIEW_RENDER_SOURCE.ARO) });
        this.limit = null;
        this.setState('starting', 'Getting Aro ready.');
        // A lost creation response is sent once more with the same identity.
        const body = { request_id: randomUUID(), protocol: world.protocol, game_version: world.gameVersion,
            transport: COMPANION_TRANSPORT, companion_ref: this.companionRef, ...(nemesis ? { mode } : {}) };
        run.creation = this.request(run, 'POST', '/sessions', body)
            .catch((error) => { if (error.permanent || run.cancelled) throw error; return this.request(run, 'POST', '/sessions', body); });
        try {
            const created = await run.creation;
            if (!SESSION_ID.test(created.id ?? '')) throw new Error('Invalid session.');
            run.id = created.id;
            run.mark('created');
            if (run.cancelled) return this.halted(run);
            // The lease runs from creation, so it is renewed from now on, not only in-game: a first
            // start (launching the companion, loading it, joining) can outlast it (live test 2026-10-20).
            run.lastLease = this.now();
            run.timer = setTimeout(() => { void this.poll(run); }, this.pollMs);
            const memory = await this.request(run, 'GET', `/sessions/${run.id}/files`, undefined, { timeoutMs: FILES_MS });
            if (!isCompanionMemory(memory, routes)) throw new Error('The service sent invalid companion memory.');
            run.mark('files');
            if (run.cancelled) return this.halted(run);
            const files = memory.files.map((file) => ({ path: file.path, data: Buffer.from(file.data, 'base64') }));
            // The world's key leaves this PC only inside the companion's memory; folder names never do.
            // A world keeps its memories on every invite: keyed by its save when the services identified
            // it, else by its name.
            const name = cleanWorldName(world.name);
            const key = world.identity ? deriveWorldId({ secret: memory.world_secret, gameDir: world.identity.gameDir, folder: world.identity.folder })
                : deriveWorldNameId({ secret: memory.world_secret, name: KEY_NAME.test(world.keyName ?? '') ? world.keyName : name });
            const worldInfo = { id: `w${key.slice(0, 40)}`, name };
            // A session or account the service no longer has (ended, deleted, signed out) takes no more writes.
            if (nemesis) {
                try { run.nemesis = await prepareNemesis(); }
                catch (error) { run.spawnError = error?.message; throw error; }
            }
            if (run.cancelled) return this.halted(run);
            run.sync = createMemorySync({ characterId, upload: (ops) => this.request(run, 'POST', `/sessions/${run.id}/files`, { ops },
                { timeoutMs: memoryUploadMs })
                .catch((error) => { throw Object.assign(error, { ended: [401, 403, 404, 410].includes(error.status) || error.code === 'session_ended' }); }),
            onState: ({ state }) => this.connectionState(run, state) });
            run.sync.load(files);
            run.fetchHandler = createCompanionFetchHandler({ base: new URL(GATEWAY_CONTRACT_PATH, run.baseUrl).href, token: () => run.token,
                fetchImpl: this.fetch, diagnostics: this.diagnostics || measureResponse });
            // The process prepared before the invite (warm) when it waits for this character; Rival Mode and a
            // process that already exited start their own.
            const spare = this.spare?.handle.running && this.spare.preload.characterId === characterId ? this.spare : null;
            if (spare) this.spare = null;
            else this.launches += 1;
            run.warm = Boolean(spare);
            run.launch = this.launches;
            run.companion = this.launch({ ...(spare ? { spare: spare.handle } : {}),
                options: { companionSourceDir: this.companionSourceDir, root: spare ? spare.preload.root : path.resolve(`/aro-memory-${randomUUID()}`), characterId,
                    ...(run.nemesis ? { nemesisOpponent: run.nemesis.opponent } : {}),
                    ...(run.renameAro ? { canRename: true } : {}),
                    ...(typeof checkReconnectWorld === 'function' && !nemesis ? { canReconnect: true } : {}),
                    world: worldInfo, port: world.port, serviceBase: new URL(GATEWAY_CONTRACT_PATH, run.baseUrl).href, files,
                    ...(HELLO_SECRET.test(world.hello ?? '') ? { hello: world.hello } : {}),
                    ...(GUEST_NAME.test(world.username ?? '') ? { minecraftUsername: world.username } : {}),
                    ...(Array.isArray(world.gameJars) && world.gameJars.length
                        ? { gameJars: world.gameJars.filter((file) => typeof file === 'string').slice(0, MAX_GAME_JARS) } : {}),
                    ...(this.diagnostics ? { performanceDiagnostics: true } : {}),
                    ...(measureResponse ? { measureResponse: true } : {}) },
                onRequest: (message, { signal }) => this.answer(run, message, signal),
                onEvent: (event) => this.companionEvent(run, event)
            });
            void run.companion.exited.then(() => {
                if (run.cancelled) return;
                run.failed = true;
                run.companionFailed = true;
                void this.stopRun(run);
            });
            run.mark('launched');
            try { await run.companion.ready; }
            catch (error) {
                // What the companion said when it could not join, unless the player stopped it (join-failure.js reads it).
                if (!run.stopRequested) run.joinError = { code: error?.code, message: error?.message };
                throw error;
            }
            run.mark('ready');
            if (run.cancelled) return this.halted(run);
            await this.reportInGame(run);
            if (run.cancelled) return this.halted(run);
            run.mark('in_game');
            run.lastLease = this.now();
            this.setState('in-game', 'Aro is in your world.');
            return { ok: true };
        } catch (error) {
            if (!run.cancelled) run.failed = true;
            if (error?.limit) run.limit = error.limit;
            if (error?.code === 'update_required') {
                run.updateRequired = true;
                try { this.onUpdateRequired(); } catch { /* The refusal below still tells the player. */ }
            }
            // A modded world Aro cannot join, or one that checks accounts or keeps a whitelist, fails the same
            // way every time, so it is told as such.
            const joined = run.joinError ? classifyJoinFailure(run.joinError, run.hints) : null;
            if (joined) run.joinFailure = { ...describeJoinFailure({ ...joined, noHelper: run.noHelper }), loader: joined.loader, said: joined.said };
            await this.stopRun(run);
            // A start that failed once the companion was joining the world, and not by a limit, an update or the player's stop:
            // what the companion said goes to the problem report (src/core/problem-report.js), never to the player.
            if (run.companion && !run.limit && !run.updateRequired && !run.stopRequested) {
                this.emit('start-failed', { code: run.joinFailure?.code ?? null, cause: typeof run.joinError?.message === 'string' ? run.joinError.message : '' });
            }
            if (run.updateRequired) return { ok: false, error: UPDATE_REQUIRED };
            return this.startFailure(run);
        } finally {
            await run.nemesis?.close();
            this.emit('start-timing', startTiming(run, this.now()));
        }
    }

    // joinFailure: { code, title, detail, error, loader, said } (join-failure.js); a limit wins over it.
    startFailure(run) {
        if (run.spawnError && !run.limit) return { ok: false, error: run.spawnError };
        if (run.joinFailure && !run.limit) return { ok: false, code: run.joinFailure.code, error: run.joinFailure.error, joinFailure: { ...run.joinFailure } };
        return { ok: false, error: 'Could not start Aro. Keep the world open and try again.', ...(run.limit ? { limit: { ...run.limit } } : {}) };
    }

    // The in-game report, once Aro is in the world. The service answers it after its account checks, which took
    // longer than one request on 2026-11-27 18:00-20:00 KST: the app gave up after REQUEST_MS while the service
    // recorded the session in game a few seconds later, and 165 players saw Aro leave right after joining. The
    // report is idempotent (a session already in game answers 200), so a lost connection, a timeout or a 5xx/429
    // is sent again while the lease would hold; a refusal still ends the start. Polling keeps the lease meanwhile.
    async reportInGame(run) {
        const until = this.now() + this.leaseMs;
        for (;;) {
            try { return await this.request(run, 'POST', `/sessions/${run.id}/in-game`); }
            catch (error) {
                if (run.cancelled) return null;
                if (!error?.transient || this.now() >= until) throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, Math.min(this.pollMs, 3000)));
            if (run.cancelled) return null;
        }
    }

    // A start that stopped between its steps: the player cancelled, or the renewal lost the lease.
    halted(run) {
        return run.failed ? this.startFailure(run) : { ok: false, error: 'The invitation was cancelled.' };
    }

    // The companion's requests: memory operations go to the uploader, service requests through
    // the main-side checks, which add the device token.
    answer(run, message, signal) {
        // A companion that outlived its session (an exit that was never confirmed) gets nothing more.
        if (run.closed) return Promise.reject(Object.assign(new Error('The companion session ended'), { code: 'ERR_COMPANION_SESSION_ENDED' }));
        if (message.type === 'memory-op') return run.sync.submit(message.op).then(() => null);
        if (message.type === 'fetch') return run.fetchHandler(message, { signal });
        if (message.type === 'check-reconnect-world') {
            if (this.run !== run || run.cancelled || run.serviceLost || run.nemesisMode || !run.reconnecting || run.sync?.closed
                || typeof run.checkReconnectWorld !== 'function') return 'closed';
            return run.checkReconnectWorld({ signal });
        }
        // set_my_name: the name goes through the Name field's own checks and account save; the answer is { ok, name }
        // or { ok: false, code } (codes the engine explains to Aro: short, long, characters, blocked, player, signed_out,
        // save_failed). Nothing of the player's account goes back to the companion.
        if (message.type === 'aro-name') {
            if (!run.renameAro || run.cancelled) return Promise.resolve({ ok: false, code: 'unavailable' });
            return Promise.resolve().then(() => run.renameAro(typeof message.name === 'string' ? message.name : ''))
                .then(answer => answer?.ok === true ? { ok: true, name: typeof answer.name === 'string' ? answer.name : null }
                    : { ok: false, code: typeof answer?.code === 'string' ? answer.code : 'save_failed' },
                () => ({ ok: false, code: 'save_failed' }));
        }
        if (message.type === 'nemesis-spawn' && run.nemesis && !run.cancelled) {
            return run.nemesis.complete(signal).catch(error => { run.spawnError = error?.message; throw error; });
        }
        return Promise.reject(new Error('Unknown companion request'));
    }

    // camera: 'third' (behind Aro, the default) or 'first' (through Aro's eyes), for both renderers.
    // preview: the main window's view card, drawn by Aro's renderer only (session-view.js).
    setView(id, diagnostics = false, camera = 'third', { preview = false } = {}) {
        if (id === null || this.state === 'in-game') this.run?.view?.setView(id, diagnostics === true, camera, { preview: preview === true });
    }

    // The open view's camera changed; both renderers switch without reopening the view.
    setViewCamera(camera) { this.run?.view?.setCamera(camera); }

    // Where the hosting game says the world's players are ({ at, players }, src/core/player-positions.js):
    // passed to the companion in the world, which hands it to the engine. Nothing is kept here.
    setHostPlayers(report) {
        if (this.state === 'in-game' && this.run && !this.run.cancelled) this.run.companion?.setHostPlayers?.(report);
    }

    // Who is who in the world ({ owner_sha256, aros }, the engine's engine/multiplayer): passed to the companion in the world.
    setWorldRoles(roles) {
        if (this.state === 'in-game' && this.run && !this.run.cancelled) this.run.companion?.setWorldRoles?.(roles);
    }

    acknowledgeView(value) { this.run?.view?.ack(value); }
    resizeView(value) { this.run?.view?.resize(value); }
    failView() { this.run?.view?.unavailable(); }

    companionEvent(run, event) {
        if (event.type === 'performance') {
            if (this.diagnostics && this.run === run && !run.cancelled) this.emit('performance', event);
            return;
        }
        if (event.type === 'game-chat-reply-timing') {
            if (this.run === run && !run.cancelled) this.emit('game-chat-reply-timing', event.metrics);
            return;
        }
        if (event.type === 'aro-view') {
            if (this.run === run && !run.cancelled && this.state === 'in-game') {
                if (Object.hasOwn(event, 'nativeState')) run.view?.updateState(event);
                else run.view?.receiveLegacy(event);
            }
            return;
        }
        if (event.type === 'progress') { if (['loaded', 'configured'].includes(event.stage)) run.mark(event.stage); return; }
        if (event.type === 'service-lost') { run.serviceLost = true; if (typeof event.pause === 'string' && Object.hasOwn(PAUSES, event.pause)) run.pause = event.pause; return; }
        if (event.type === 'world-reconnect') {
            if (this.run !== run || run.cancelled || run.serviceLost || this.state !== 'in-game') return;
            run.reconnecting = event.state === 'reconnecting';
            run.reconnectFailed = event.state === 'failed';
            if (run.reconnecting) this.setState('in-game', 'Aro lost its connection to the world. Reconnecting…');
            if (event.state === 'reconnected') this.setState('in-game', 'Aro is in your world.');
            return;
        }
        if (event.type !== 'status') return;
        this.emit('companion-status', event.status);
        const connection = event.status?.connection;
        if (connection === 'connecting') run.mark('connecting');
        if (connection === 'connected') run.connected = true;
        // The engine has left and saved. The utility process defers this status while it can rejoin.
        if (run.connected && connection === 'disconnected' && !run.cancelled) {
            run.worldClosed = !run.reconnectFailed;
            run.failed ||= run.reconnectFailed;
            void this.stopRun(run);
        }
    }

    // A .litematic file the player dropped into the app, for the companion in the world: resolves to
    // { ok, summary } or { ok: false, error }. Only an in-game companion takes one.
    async giveSchematic(name, bytes) {
        const run = this.run;
        if (!run?.companion?.giveSchematic || run.cancelled || run.reconnecting || this.state !== 'in-game') {
            return { ok: false, error: { code: 'ERR_COMPANION_NOT_READY', message: 'Aro is not in the world.' } };
        }
        return await run.companion.giveSchematic(name, bytes);
    }

    connectionState(run, state) {
        if (run.cancelled || this.run !== run || this.state !== 'in-game') return;
        if (run.reconnecting && state !== 'retrying') return;
        this.setState('in-game', state === 'retrying' ? 'Connection to Aro lost. Aro is paused.' : 'Aro is in your world.');
    }

    // Lease renewal. A failed renewal is retried until the lease would have run out; the service
    // ending the session (or its lease running out) ends it here too.
    async poll(run) {
        if (run.cancelled) return;
        try {
            const status = await this.request(run, 'GET', `/sessions/${run.id}`);
            if (run.cancelled) return;
            run.lastLease = this.now();
            run.limit ??= readLimit(status);
            if (!STATES.has(status.state) || ['stopping', 'stopped', 'error'].includes(status.state)) throw Object.assign(new Error('session ended'), { permanent: true });
        } catch (error) {
            if (run.cancelled) return;
            if (error?.permanent || this.now() - run.lastLease >= this.leaseMs) { run.failed = true; await this.stopRun(run); return; }
        }
        run.timer = setTimeout(() => { void this.poll(run); }, this.pollMs);
    }

    stop() {
        if (this.run) this.run.stopRequested = true;
        return this.stopRun(this.run);
    }

    stopRun(run) {
        if (!run) return Promise.resolve();
        if (run.stopping) return run.stopping;
        run.cancelled = true;
        run.view?.close();
        clearTimeout(run.timer);
        this.setState('stopping', 'Aro is leaving and saving memories.');
        run.stopping = (async () => {
            let confirmed = false, saved = false, left = null, uploadError = null, result = null;
            const startedAt = this.now(), retriesBefore = run.sync?.stats().retries ?? 0;
            try {
                // The companion's leave writes its last memories through the uploader before it answers.
                left = run.companion ? await run.companion.stop({ progress: () => run.sync?.progress() }) : { saved: true };
                run.closed = true;
                if (run.sync && !run.sync.closed) {
                    try { await run.sync.flush({ timeoutMs: this.finalSaveMs }); } catch (error) { uploadError = error ?? new Error('upload'); }
                }
                const created = await run.creation;
                if (SESSION_ID.test(created?.id ?? '')) run.id = created.id;
                if (run.id) {
                    result = await this.request(run, 'DELETE', `/sessions/${run.id}`);
                    confirmed = result.stopped === true;
                    saved = confirmed && result.saved === true && left.saved === true && !uploadError;
                    run.limit ??= readLimit(result);
                }
            } catch { /* The session lease is the service's backstop when cleanup cannot be confirmed. */ }
            finally {
                const stopInfo = { saveFailure: saved ? null : saveFailure({ left, uploadError, sync: run.sync, hadSession: Boolean(run.id), result }),
                    stopMs: Math.max(0, this.now() - startedAt), uploadRetries: Math.max(0, (run.sync?.stats().retries ?? 0) - retriesBefore) };
                run.sync?.close();
                if (this.run === run) {
                    this.run = null;
                    this.limit = run.limit;
                    const memories = saved ? 'Its memories were saved.' : "This session's latest memories couldn't be saved.";
                    if (run.updateRequired) this.setState('error', UPDATE_REQUIRED);
                    else if (run.limit) this.setState('error', `Aro left because of a play limit. ${memories}`);
                    // The service paused Aro and said why (owner, 2026-10-21: say the reason, not a lost connection).
                    else if (run.pause) this.setState('error', `${PAUSES[run.pause]} ${memories}`);
                    else if (run.companionFailed) this.setState('error', `Aro stopped unexpectedly. ${memories}`);
                    // The companion left because the service stopped answering, while the world may still be open.
                    else if (run.serviceLost) this.setState('error', `Aro lost its connection and left the world. Invite Aro again to keep playing. ${memories}`);
                    // A world Aro cannot join (modded, account check, whitelist): the reason, not "invite again"
                    // (it would fail the same way).
                    else if (run.joinFailure) this.setState('error', run.joinFailure.error);
                    else if (run.worldClosed) this.setState(saved ? 'stopped' : 'error', `Aro left the world. ${memories}`);
                    else if (run.failed) this.setState('error', `The connection to Aro ended. Invite Aro again to reconnect. ${memories}`);
                    else this.setState(saved ? 'stopped' : 'error', `Aro left. ${memories}`);
                    // Why play ended, as a code for the app's usage events (usage-events.js).
                    const reason = run.updateRequired ? 'update_required' : run.limit ? 'limit' : run.pause ? `pause_${String(run.pause).toLowerCase()}`
                        : run.companionFailed ? 'companion_failed' : run.serviceLost ? 'service_lost' : run.worldClosed ? 'world_closed' : run.failed ? 'connection_ended' : 'left';
                    this.emit('stopped', { reason, saved, ...stopInfo });
                }
            }
        })();
        return run.stopping;
    }
}
