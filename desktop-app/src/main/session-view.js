// A view failure never ends Aro's game session. Native pixels bypass the local
// voxel sampler while the player's Minecraft has Aro and the nearby chunks.
//
// On 26.3 two renderers can draw the open view: the attach renderer (the player's own Minecraft,
// `startNative`) and Aro's renderer (the engine process's voxel sampler, `legacy` with a fallback
// generation). Aro's renderer draws from the moment a view opens, so the view is never empty while
// the attach renderer starts (15–60 s on a busy PC, #508); the first attached frame takes over.
// Each renderer has its own deadline: the attach deadline (`startupMs`, then `readyMs`) decides when
// the attach renderer is given up for this open view, and Aro's-renderer deadline (`fallbackReadyMs`)
// runs only while Aro's renderer alone is responsible for the picture and has drawn nothing.
// Both renderers follow the view's camera ('third' behind Aro, 'first' through Aro's eyes). A camera
// change on an open view switches each renderer in place (`legacyCamera`, a new attach configuration);
// it never restarts Aro's renderer, which would send every section again and blank the view.
// A preview (the main window's view card, owner 2026-11-20) is drawn by Aro's renderer alone: it never
// starts or configures the attach renderer, so a glance at the main window never loads anything into the
// player's game. An attach already running from an earlier view stays idle (configured with no view).
import { validNativeEffects } from '../core/native-view-wire.js';

// From an attach attempt's start to the agent's handshake. With a prepared agent cache the start
// makes four Windows PowerShell reads of at most 30 s each (the cache's ACL batch, the client list,
// and the game process check before and after the attach) and has 20 s for the attach and handshake:
// 140 s, plus the two socket snapshots. One such read took 8–32 s on a busy PC (2026-11-12), so the
// earlier 45 s could give the game's renderer up while every step was still inside its own limit.
// Aro's renderer draws the view meanwhile, so waiting longer costs the player nothing.
export const ATTACH_STARTUP_MS = 150000;

const cameraOf = value => value === 'first' ? 'first' : 'third';

export function createSessionView({ world, startNative, legacy, legacyCamera = () => {}, onFrame, onStatus = () => {}, onPerformance = () => {}, current = () => true,
    readyMs = 15000, startupMs = ATTACH_STARTUP_MS, fallbackReadyMs = 15000, now = Date.now }) {
    let id = null, native = null, starting = null, disposed = false, failed = false, size, controller, sizeTimer, attempt = 0;
    let attachTimer = null, sampleTimer = null;
    let effects = null, effectsAt = 0, diagnosticFlag = false, camera = 'third';
    // fallback: the generation of Aro's renderer drawing the open view (null: it is not drawing).
    // hasSample: its last event for this generation carried a frame.
    let fallback = null, fallbackGeneration = 0, aroOnly = false, hasSample = false, preview = false;
    const supported = world.gameVersion === '26.3' && typeof startNative === 'function';
    let lastStatus = null, lastStatusId = null, failureCode = 'native-unavailable';
    const status = code => {
        if (disposed || !current() || id === null || (lastStatus === code && lastStatusId === id)) return;
        lastStatus = code; lastStatusId = id; onStatus({ id, code });
    };
    const clearAttach = () => { clearTimeout(attachTimer); attachTimer = null; };
    const clearSample = () => { clearTimeout(sampleTimer); sampleTimer = null; };
    // Binary-cache installation and JVM discovery are view-only preparation; their cold start
    // (`startupMs`) is separate from waiting for the first image (`readyMs`) and never delays Aro.
    const armAttach = ms => { clearAttach(); clearSample(); attachTimer = setTimeout(useAroRenderer, ms); };
    // Aro's renderer alone is responsible for the picture and has nothing yet: on 26.3 only once the
    // attach renderer is given up or its agent says it cannot see Aro (status 2/3/4).
    function checkSample() {
        if (disposed || failed || id === null || hasSample || sampleTimer) return;
        if (supported && (fallback === null || attachTimer !== null)) return;
        sampleTimer = setTimeout(() => fail(), fallbackReadyMs);
    }
    function startSampler() {
        if (fallback !== null) return;
        fallback = ++fallbackGeneration; hasSample = false;
        status('native-loading');
        legacy(id, diagnosticFlag, { nativeState: true, fallback, camera });
    }
    function closeAttach() {
        attempt++; starting = null; clearAttach(); clearTimeout(sizeTimer); controller?.abort(); native?.close(); native = null;
    }
    // The player's Minecraft could not draw this open view (agent preparation, attach, capture or
    // display failed, or its first image is late): Aro's renderer draws it instead of an error (owner,
    // 2026-11-12: a fallback is fine, an empty view is not). When Aro's renderer is already drawing it
    // keeps going untouched. Reopening the view tries the Minecraft renderer again. With no view open
    // the dead attach is only dropped, so the next open starts a fresh one.
    function useAroRenderer() {
        if (disposed || failed) return;
        closeAttach(); effects = null;
        if (id === null) return;
        aroOnly = true;
        startSampler();
        checkSample();
    }
    // The hard error: a restart request, or Aro's renderer drawing nothing either.
    function fail(code = 'native-unavailable') {
        if (disposed || failed) return;
        failed = true; closeAttach(); clearSample();
        effects = fallback = null; hasSample = false;
        if (supported) legacy(null, diagnosticFlag, { nativeState: true });
        else legacy(null, diagnosticFlag);
        failureCode = code; status(code);
    }
    function configure() {
        if (!native || disposed) return;
        native.configure({ id: preview ? null : id, ...(size ? { size } : {}), camera });
        if (id !== null && !preview && effects) {
            const elapsed = Math.max(0, Math.floor((now() - effectsAt) / 50));
            const remaining = effects.map(([duration, amplifier]) => {
                const ticks = duration === -1 ? -1 : Math.max(0, duration - elapsed);
                return [ticks, ticks === 0 ? 0 : amplifier];
            });
            native.updateState?.({ epoch: id, effects: remaining });
        }
    }
    return {
        setView(next, diagnostics, value, { preview: previewView = false } = {}) {
            if (disposed) return;
            diagnosticFlag = diagnostics === true;
            if (next !== null) camera = cameraOf(value);
            const wasPreview = preview;
            preview = next !== null && previewView === true;
            if (aroOnly && !failed && next !== null && next === id && preview === wasPreview) { legacy(id, diagnosticFlag, { nativeState: true, fallback, camera }); return; }
            clearAttach(); clearSample(); if (id !== next) effects = null; id = next; fallback = null; aroOnly = false; hasSample = false;
            if (!supported) {
                failed = false;
                checkSample();
                if (next === null) legacy(null, diagnostics);
                else legacy(next, diagnostics, { camera });
                return;
            }
            if (failed && id !== null) { status(failureCode); return; }
            if (id === null) { legacy(null, diagnostics, { nativeState: true }); failed = false; lastStatus = null; effects = null; configure(); return; }
            if (preview) {
                // Aro's renderer alone, as after a given-up attach; an idle attach learns it has no view.
                aroOnly = true; configure();
                startSampler(); checkSample();
                return;
            }
            // Aro's renderer draws at once; the attach renderer starts beside it.
            startSampler();
            if (native) { armAttach(readyMs); configure(); return; }
            armAttach(startupMs);
            if (starting) return;
            controller = new AbortController();
            const ownController = controller;
            const ownAttempt = ++attempt;
            starting = Promise.resolve().then(() => {
                if (disposed || failed || ownAttempt !== attempt || !current() || ownController.signal.aborted) return null;
                return startNative({ world, signal: ownController.signal,
                onFrame(frame) {
                    if (disposed || failed || ownAttempt !== attempt || !current() || frame.epoch !== id) return;
                    if (fallback !== null) {
                        fallback = null; hasSample = false; clearSample();
                        legacy(id, diagnosticFlag, { nativeState: true });
                    }
                    clearAttach(); status('native-ready'); onFrame({ id, frame });
                },
                onStatus(metrics) {
                    if (disposed || ownAttempt !== attempt || !current()) return;
                    const dead = metrics.statusCode === 5 || metrics.statusCode >= 10;
                    if (id === null) { if (dead) useAroRenderer(); return; }
                    const values = {};
                    for (const field of ['statusCode', 'renderMs', 'readbackMs', 'transmitMs', 'primaryFrameMs', 'sourceGapMs',
                        'frames', 'frameBytes', 'captured', 'primaryRestores', 'errors', 'renderCalls', 'transformMask', 'failureStage', 'readbackBusy',
                        'primaryGapMs', 'ackWaitMs', 'skipReadback', 'skipDeadline', 'skipAck', 'extraPolls', 'assemblyMs', 'handoffMs',
                        'sendBufferBytes', 'receiveHighWaterBytes', 'captureWidth', 'captureHeight', 'pixelBudget']) {
                        const number = metrics[field];
                        if (Number.isFinite(number) && number >= 0 && number <= 1e9) values[`native${field[0].toUpperCase()}${field.slice(1)}`] = number;
                    }
                    onPerformance(values);
                    if (dead) useAroRenderer();
                    else if ([2, 3, 4].includes(metrics.statusCode) && !failed) {
                        // The agent is alive but cannot see Aro: Aro's renderer draws until an attached frame returns.
                        clearAttach(); startSampler(); checkSample();
                    }
                }
                });
            }).then(value => {
                if (!value) return;
                if (disposed || failed || ownAttempt !== attempt || !current()) { value.close(); return; }
                native = value;
                if (id !== null && attachTimer !== null) armAttach(readyMs);
                configure();
            }).catch(error => {
                if (disposed || ownAttempt !== attempt) return;
                if (error?.code === 'ENATIVE_RESTART_REQUIRED') fail('native-restart-required');
                else useAroRenderer();
            }).finally(() => { if (ownAttempt === attempt) starting = null; });
        },
        receiveLegacy(event) {
            if (disposed || failed || !current() || id === null || event.id !== id) return;
            if (supported && (fallback === null || event.fallback !== fallback)) return;
            // A sampled frame never touches the attach deadline.
            if (event.frame) { hasSample = true; clearSample(); status('voxel-ready'); }
            else { hasSample = false; checkSample(); }
            onFrame(event);
        },
        ack(value) { if (!disposed && !failed && current() && value?.epoch === id) native?.ack(value); },
        updateState(value) {
            if (!supported || disposed || failed || !current() || id === null || preview || value?.id !== id || !validNativeEffects(value.nativeState?.effects)) return;
            effects = value.nativeState.effects.map(pair => [...pair]);
            effectsAt = now();
            native?.updateState?.({ epoch: id, effects });
        },
        resize(value) {
            if (disposed || failed || !supported || id === null || preview || value?.epoch !== id
                || ![value.width, value.height].every(n => Number.isInteger(n) && n > 0 && n <= 32768)) return;
            if (size?.width === value.width && size?.height === value.height) return;
            size = { width: value.width, height: value.height }; clearTimeout(sizeTimer); sizeTimer = setTimeout(configure, 120);
        },
        unavailable() { if (supported) useAroRenderer(); },
        // The open view's camera changed: Aro's renderer moves its eye in place and the attach renderer
        // gets a new configuration. A closed view only keeps it for the next open.
        setCamera(value) {
            const next = cameraOf(value);
            if (disposed || next === camera) return;
            camera = next;
            if (id === null) return;
            legacyCamera(camera);
            configure();
        },
        close() {
            if (disposed) return;
            disposed = true; attempt++; id = null; clearAttach(); clearSample(); clearTimeout(sizeTimer); controller?.abort(); native?.close(); native = null;
            effects = null; if (supported) legacy(null, diagnosticFlag, { nativeState: true });
        }
    };
}
