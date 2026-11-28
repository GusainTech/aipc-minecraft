import { START_ERROR_MAX, createTransport, isSchematicFile } from './companion-transport.js';
import { prepareCompanion, startCompanion } from './companion-runtime.js';
import { createAroView, createViewModels } from './aro-view.js';
import { instrumentCompanion } from './companion-performance.js';
import { createLoopPerformance } from './loop-performance.js';
import { nativeViewState } from './native-view-state.js';

// Wires a parent port (Electron utility process: process.parentPort) to the companion. It says
// 'hello' once it listens; the main process then sends { type: 'start', options } and later
// { type: 'stop' }, answers the companion's requests with { type: 'reply', ... }, and ends the
// process by its PID after 'stopped' (or after its own timeout). A { type: 'schematic', name, bytes }
// message hands the companion a .litematic file the player dropped into the app; it answers with a
// 'schematic' event. A { type: 'player-positions', report } message is where the hosting game says the
// world's players are (src/core/player-positions.js); it goes to the engine's receiveHostPlayers. A
// { type: 'world-roles', roles } message says who owns the world and which players are friends' Aro; it goes to
// the engine's receiveWorldRoles.
// An { type: 'aro-view', id, camera } message starts or stops Aro's renderer (camera 'first' looks
// through Aro's eyes, anything else from behind); { type: 'aro-view-camera', camera } switches the
// running sampler's camera in place, without a new epoch.
// `overrides` exists for checks that inject a fake game.
// A { type: 'preload', options: { companionSourceDir, root, characterId } } message, sent before any 'start',
// prepares the process for that session root (companion-runtime.js prepareCompanion) and answers 'preloaded'
// or 'preload-failed'; the 'start' for the same root then uses it. A start that finds no preparation (or a
// failed one) prepares itself, as before.
export function hostCompanion(parent, { start = startCompanion, prepare = prepareCompanion, overrides = {} } = {}) {
    const transport = createTransport({ post: (message) => parent.postMessage(message) });
    const startupAbort = new AbortController();
    let starting = null, body = null, stopping = null, sourceDir = null, preparing = null;
    let viewRequest = null, viewTimer, stateTimer, viewSampler = null, viewModels = null, viewUnsubscribe = null;
    let performanceProbe = null;
    // Aro's renderer looks from behind Aro (third person) unless the view asked for Aro's eyes.
    let rear = true;
    let sessionProbe = null, loopProbe = null, performanceTimer = null;
    // Where the running game's client jar may lie, best first (src/core/game-jar.js); the main process
    // read it from the game before the start, so it is here before any view opens.
    let gameJars = [];
    // Aro's view reads block shapes and textures from the player's Minecraft jar in a worker that
    // lives for the game's version (aro-view.js); a reconnect on another version starts a new one.
    function models(game) {
        const version = game?.bot?.version ?? null;
        if (viewModels?.version !== version) {
            viewModels?.close();
            viewModels = createViewModels({ engineDir: sourceDir, version, gameVersion: game?.minecraftVersion ?? version,
                registry: game?.bot?.registry, gameJars });
        }
        return viewModels;
    }
    function setView(id, diagnostics = false, options) {
        viewRequest = Number.isSafeInteger(id) ? { id, diagnostics, options } : null;
        clearInterval(viewTimer); clearInterval(stateTimer);
        viewUnsubscribe?.(); viewUnsubscribe = null;
        performanceProbe?.close(); performanceProbe = null;
        viewSampler?.close();
        viewSampler = null;
        if (!Number.isSafeInteger(id) || !body || stopping) return;
        const game = body.app?.game;
        const fallback = options?.fallback;
        if (options?.nativeState === true) {
            const bot = game?.bot;
            let active = true;
            const send = () => { if (active) transport.send('aro-view', { id, nativeState: nativeViewState(bot) }); };
            const changed = entity => { if (entity === bot?.entity) send(); };
            bot?.on('entityEffect', changed); bot?.on('entityEffectEnd', changed); bot?.on('respawn', send);
            viewUnsubscribe = () => {
                active = false;
                bot?.off('entityEffect', changed); bot?.off('entityEffectEnd', changed); bot?.off('respawn', send);
            };
            stateTimer = setInterval(send, 1000); stateTimer.unref();
            send();
            if (!Number.isSafeInteger(fallback)) return;
        }
        if (diagnostics === true && !sessionProbe) performanceProbe = instrumentCompanion(body);
        const sample = () => createAroView(game, { models: models(game), rear });
        viewSampler = sample();
        let expectedAt = performance.now() + 50;
        viewTimer = setInterval(() => {
            let frame = null;
            const began = performance.now();
            const utilityLagMs = Math.max(0, began - expectedAt);
            expectedAt = began + 50;
            try {
                frame = viewSampler();
                if (frame) frame.sampleMs = performance.now() - began;
                if (frame && performanceProbe) frame.performance = { ...performanceProbe.take(), utilityLagMs, sampleMs: frame.sampleMs };
            } catch {
                viewSampler.close();
                viewSampler = sample();
            }
            transport.send('aro-view', { id, frame, ...(fallback === undefined ? {} : { fallback }) });
        }, 50);
        viewTimer.unref();
    }
    const describe = (error, max = 300) => ({ code: typeof error?.code === 'string' ? error.code : 'ERR_COMPANION', message: String(error?.message ?? error).slice(0, max) });
    parent.on('message', (event) => {
        const message = event?.data ?? event;
        if (transport.receive(message)) return;
        if (message?.type === 'preload' && !preparing && !starting && !stopping) {
            const { companionSourceDir, root, characterId } = message.options ?? {};
            preparing = Promise.resolve().then(() => prepare({ companionSourceDir, root, characterId, transport })).then((prepared) => {
                transport.send('preloaded');
                return prepared;
            }, (error) => {
                transport.send('preload-failed', { error: describe(error) });
                return null;
            });
        } else if (message?.type === 'start' && !starting && !stopping) {
            sourceDir = typeof message.options?.companionSourceDir === 'string' ? message.options.companionSourceDir : null;
            gameJars = Array.isArray(message.options?.gameJars)
                ? message.options.gameJars.filter((file) => typeof file === 'string' && file.length <= 1024).slice(0, 16) : [];
            starting = Promise.resolve(preparing).then((prepared) => start({ ...message.options, ...overrides,
                ...(prepared ? { prepared } : {}), transport, signal: startupAbort.signal,
                onReconnected: () => {
                    if (viewRequest && !stopping) setView(viewRequest.id, viewRequest.diagnostics, viewRequest.options);
                } })).then((started) => {
                body = started;
                if (stopping) return;
                if (message.options?.performanceDiagnostics === true) {
                    sessionProbe = instrumentCompanion(body);
                    loopProbe = createLoopPerformance();
                    let expected = performance.now() + 50, since = performance.now(), lag = 0;
                    performanceTimer = setInterval(() => {
                        const time = performance.now();
                        loopProbe.tick(time);
                        sessionProbe.sample();
                        lag = Math.max(lag, Math.max(0, time - expected)); expected = time + 50;
                        if (time - since < 1000) return;
                        transport.send('performance', { metrics: { ...sessionProbe.take(), ...loopProbe.take(), utilityLagMs: lag, utilityWindowMs: time - since } });
                        since = time; lag = 0;
                    }, 50);
                    performanceTimer.unref();
                }
                transport.send('ready');
            }, (error) => {
                if (!startupAbort.signal.aborted || error !== startupAbort.signal.reason) {
                    transport.send('failed', { error: describe(error, START_ERROR_MAX) });
                }
            });
        } else if (message?.type === 'player-positions') {
            // The engine's own entry for what the hosting game says about its players; an engine pinned
            // before it existed has none, and nothing happens.
            if (body && !stopping) { try { body.app?.game?.receiveHostPlayers?.(message.report); } catch { /* A report cannot stop the companion. */ } }
        } else if (message?.type === 'world-roles') {
            // Who is who in the world (multiplayer roles, owner decision 2026-11-14); an engine without the entry ignores it.
            if (body && !stopping) { try { body.app?.game?.receiveWorldRoles?.(message.roles); } catch { /* Roles cannot stop the companion. */ } }
        } else if (message?.type === 'aro-view-camera') {
            rear = message.camera !== 'first';
            viewSampler?.setRear?.(rear);
        } else if (message?.type === 'aro-view') {
            rear = message.camera !== 'first';
            setView(message.id, message.diagnostics === true, { nativeState: message.nativeState === true,
                fallback: Number.isSafeInteger(message.fallback) && message.nativeState === true ? message.fallback : undefined });
        } else if (message?.type === 'schematic') {
            const name = typeof message.name === 'string' ? message.name.slice(0, 200) : '';
            const bytes = message.bytes instanceof ArrayBuffer ? new Uint8Array(message.bytes) : message.bytes;
            if (!isSchematicFile(name, bytes)) { transport.send('schematic', { name, ok: false, error: { code: 'ERR_SCHEMATIC_INVALID', message: 'Not a .litematic file Aro can take.' } }); return; }
            void Promise.resolve(starting).then(() => {
                if (!body || stopping) return { ok: false, error: { code: 'ERR_COMPANION_NOT_READY', message: 'Aro is not in the world.' } };
                return body.addSchematic(name, bytes);
            }).then((result) => transport.send('schematic', { name, ...result }), (error) => transport.send('schematic', { name, ok: false, error: describe(error) }));
        } else if (message?.type === 'stop' && !stopping) {
            setView(null);
            clearInterval(performanceTimer); sessionProbe?.close(); sessionProbe = null;
            loopProbe?.close(); loopProbe = null;
            viewModels?.close();
            if (!body) startupAbort.abort();
            stopping = (async () => {
                await starting;
                const result = body ? await body.stop() : { saved: true, error: null };
                transport.send('stopped', { result });
            })().catch((error) => transport.send('stopped', { result: { saved: false, error: describe(error) } }));
        }
    });
    transport.send('hello');
    return { transport };
}
