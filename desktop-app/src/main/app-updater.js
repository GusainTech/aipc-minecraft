// Auto-update of the installed app through electron-updater's generic feed. The feed URL comes
// from resources/app-update.yml, which the release build writes (scripts/build-release.js).
// No electron import: main.js injects the updater, so the policy is unit tested in Node.
//
// Policy (owner decision 2026-10-19):
// - Check shortly after start and then every few hours; download in the background.
// - Install when the app quits normally, so the next launch runs the new version: electron-updater
//   starts the downloaded installer silently (--updated /S) once the app has exited.
// - Never quit for an update on our own. Every downloaded update offers Restart now in the app
//   (owner decision 2026-10-22); a release marked urgent (vendor.urgent in latest.yml) says it is
//   important. A restart is refused while a companion session is active.
// - Restart now runs the installer with its own window ("Installing, please wait...") and starts the
//   new version when it is done; a silent install showed nothing for minutes (#185). Aro stays open,
//   showing that it is updating, until that window takes over (handOff), then quits.
// - A version the service refuses to play with (update_required) checks at once, and every update
//   counts as urgent from then on (requireUpdate), so the player gets the restart prompt.
// - Unsigned releases work: without a publisherName in app-update.yml no signature is required.
//   When the installer is signed later, the builder records the publisher and later updates must match.

import { EventEmitter } from 'node:events';

export const UPDATE_CHECK_DELAY_MS = 15 * 1000;
export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const UPDATE_MESSAGES = Object.freeze({
    disabled: 'Updates are not available in this version.',
    notReady: 'No update is ready to install yet.',
    busy: 'Stop Aro before restarting to update.',
    failed: 'Couldn’t start the update. Close Aro and open it again to try again.'
});
// After Restart now, the longest Aro waits for the installer's window before it quits by itself.
export const RESTART_HANDOFF_MS = 20 * 1000;

/** electron-updater settings for the policy above. */
export function configureUpdater(updater, { logger = null } = {}) {
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.autoRunAppAfterInstall = true;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.fullChangelog = false;
    updater.disableWebInstaller = true;
    // Whole-file downloads: the feed serves plain files and needs no range requests.
    updater.disableDifferentialDownload = true;
    if (logger) updater.logger = logger;
    return updater;
}

/** A release asks for the restart prompt with `vendor: { urgent: true }` in its update metadata. */
export function isUrgentRelease(info) {
    return info?.vendor?.urgent === true;
}

function versionOf(info) {
    return typeof info?.version === 'string' && info.version.length <= 64 ? info.version : null;
}

/**
 * @param {object} options
 * @param {object|null} options.updater An electron-updater AppUpdater, or null when updates are off.
 * @param {() => boolean} [options.isBusy] True while a companion session is starting or active.
 * @param {(line: string) => void} [options.log]
 */
export function createAppUpdater({ updater = null, isBusy = () => false, log = () => {}, logger = null, quit = () => {},
    timers = { setTimeout, clearTimeout }, checkDelayMs = UPDATE_CHECK_DELAY_MS, checkIntervalMs = UPDATE_CHECK_INTERVAL_MS,
    handoffMs = RESTART_HANDOFF_MS } = {}) {
    const events = new EventEmitter();
    let state = Object.freeze({ state: updater ? 'idle' : 'disabled', version: null, urgent: false });
    let timer = null, disposed = false, checking = null, handoff = null, left = false;
    function set(next) {
        const value = { ...state, ...next };
        if (value.state !== 'downloading') delete value.percent;
        if (value.state === state.state && value.version === state.version && value.urgent === state.urgent
            && value.required === state.required && value.percent === state.percent) return;
        state = Object.freeze(value);
        if (!disposed) events.emit('state', state);
    }

    // A downloaded update stays ready until the app quits, and an install once started stays installing;
    // later checks never hide either.
    const held = () => state.state === 'ready' || state.state === 'installing';
    if (updater) {
        configureUpdater(updater, { logger });
        updater.on('checking-for-update', () => { if (!held()) set({ state: 'checking' }); });
        updater.on('update-not-available', () => { if (!held()) set({ state: 'idle' }); });
        updater.on('update-available', (info) => {
            if (!held()) set({ state: 'downloading', version: versionOf(info), urgent: state.required === true || isUrgentRelease(info) });
        });
        updater.on('download-progress', (progress) => {
            if (state.state !== 'downloading' || !Number.isFinite(progress?.percent)) return;
            set({ percent: Math.max(0, Math.min(100, Math.floor(progress.percent))) });
        });
        updater.on('update-downloaded', (info) => {
            if (state.state !== 'installing') set({ state: 'ready', version: versionOf(info), urgent: state.required === true || isUrgentRelease(info) });
        });
        updater.on('error', (error) => {
            log(`[updater] ${error?.code ?? error?.name ?? 'Error'}`);
            // While installing, the error is the installer that could not start: Aro stays open.
            if (state.state === 'installing') { stopHandoff(); set({ state: 'error' }); }
            else if (state.state !== 'ready') set({ state: 'error' });
        });
    }

    function stopHandoff() {
        if (handoff) timers.clearTimeout(handoff);
        handoff = null;
    }
    // The installer's window took over (or handoffMs passed): Aro quits, once.
    function handOff() {
        if (state.state !== 'installing' || left) return;
        left = true;
        stopHandoff();
        quit();
    }

    function check() {
        if (!updater || disposed || held()) return Promise.resolve(state);
        if (checking) return checking;
        checking = (async () => {
            try {
                const result = await updater.checkForUpdates();
                // A failed download is reported through the error event.
                await result?.downloadPromise?.catch(() => {});
            } catch { /* Reported through the error event. */ }
            return state;
        })().finally(() => { checking = null; });
        return checking;
    }

    function schedule(delay) {
        timer = timers.setTimeout(() => {
            timer = null;
            check().finally(() => { if (!disposed) schedule(checkIntervalMs); });
        }, delay);
        timer?.unref?.();
    }

    return Object.assign(events, {
        start() {
            if (updater && !disposed && !timer) schedule(checkDelayMs);
        },
        check,
        // A refused version can no longer play: show the restart prompt for any update, and check
        // now instead of at the next scheduled check.
        requireUpdate() {
            if (disposed) return Promise.resolve(state);
            set({ required: true, ...(['downloading', 'ready'].includes(state.state) ? { urgent: true } : {}) });
            return check();
        },
        getState: () => state,
        restartToUpdate() {
            if (!updater) return { ok: false, error: UPDATE_MESSAGES.disabled };
            if (state.state === 'installing') return { ok: true };
            if (state.state !== 'ready') return { ok: false, error: UPDATE_MESSAGES.notReady };
            if (isBusy()) return { ok: false, error: UPDATE_MESSAGES.busy };
            // The installer with its window (no /S) and --force-run to start the new version. It waits
            // for Aro to close, so Aro quits once the window shows (handOff) or after handoffMs.
            if (!updater.install(false, true)) return { ok: false, error: UPDATE_MESSAGES.failed };
            set({ state: 'installing' });
            handoff = timers.setTimeout(handOff, handoffMs);
            return { ok: true };
        },
        handOff,
        dispose() {
            disposed = true;
            if (timer) timers.clearTimeout(timer);
            timer = null;
            stopHandoff();
        }
    });
}
