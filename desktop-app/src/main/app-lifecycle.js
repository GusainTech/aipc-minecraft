// How the app ends and recovers, apart from main.js so it runs in tests without Electron. Three findings of
// the 2026-10-20 user review, fixed 2026-10-22: a second start while Aro was still leaving did nothing,
// Windows ended the session without Aro leaving the world or saving, and a crashed renderer left a blank window.
import { DEEP_LINK_SCHEME } from '../core/deeplink.js';

// Quitting waits for Aro to leave the world and its memories to be saved (services.dispose: up to about
// 50 s while Aro is in a game). A second start in that time (the shortcut again, or a heyaro:// link) has
// no window to show, so it is remembered: the user is told why, and the app starts again once the shutdown
// is done. relaunch gets that start's argv as Electron reported it (see relaunchArgs).
export function createQuitFlow({ dispose, afterDispose = () => {}, quit, relaunch, notifyRelaunch = () => {}, log = console }) {
    let quitting = false;
    let pendingArgv = null;
    return {
        get quitting() { return quitting; },
        // app 'before-quit': the first one holds the quit until dispose is done; the quit after it goes through.
        beforeQuit(event) {
            if (quitting) return;
            event.preventDefault();
            quitting = true;
            Promise.resolve()
                .then(dispose)
                .catch((err) => log.warn(`Shutdown error: ${err?.message ?? err}`))
                .then(() => {
                    try { afterDispose(); } catch (err) { log.warn(`Shutdown error: ${err?.message ?? err}`); }
                    if (pendingArgv) relaunch(pendingArgv);
                    quit();
                });
        },
        // app 'second-instance': true when the app is shutting down and will start again afterwards.
        secondInstance(argv) {
            if (!quitting) return false;
            const first = pendingArgv === null;
            pendingArgv = Array.isArray(argv) ? argv : [];
            if (first) notifyRelaunch();
            return true;
        }
    };
}

// The arguments for starting again: Electron reports a second start's argv reordered and with Chromium switches
// added, so only its heyaro:// link (if any) is passed on, after the app path a development run needs.
export function relaunchArgs(argv, { appPath = null } = {}) {
    const link = (Array.isArray(argv) ? argv : []).find((arg) => typeof arg === 'string' && arg.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`));
    return [...(appPath ? [appPath] : []), ...(link ? [link] : [])];
}

// Windows is ending the session: shutdown, restart or sign-out (BrowserWindow 'query-session-end' and
// 'session-end'). While Aro is in a game, the first notice holds the session for the normal quit, so Aro
// leaves the world and its memories are saved; Windows lists Aro among the apps still closing, and the
// user can still end the session at once. When Aro is idle nothing is held. The final notice can no
// longer be held, so it only starts the quit if nothing has yet.
export function createSessionEnd({ isActive, startQuit, log = console }) {
    return {
        query(event) {
            if (!isActive()) return;
            event.preventDefault();
            log.warn(`Windows is ending the session (${(event.reasons ?? []).join(', ') || 'no reason given'}); Aro leaves the game first`);
            startQuit();
        },
        end() {
            startQuit();
        }
    };
}

// A renderer that stops (a crash, out of memory, killed) leaves a blank window. It is loaded again, at
// most `limit` times within `windowMs`, so a renderer that keeps failing is left alone instead of looping.
// A clean exit (the window closing) is not a failure.
export function createRendererRecovery({ reload, now = Date.now, log = console, limit = 3, windowMs = 60000 }) {
    const recent = [];
    return function recover(details) {
        const reason = details?.reason ?? 'unknown';
        if (reason === 'clean-exit') return false;
        const t = now();
        while (recent.length > 0 && t - recent[0] >= windowMs) recent.shift();
        if (recent.length >= limit) {
            log.warn(`The window stopped again (${reason}); not reloading it after ${limit} tries in a minute`);
            return false;
        }
        recent.push(t);
        log.warn(`The window stopped (${reason}); loading it again`);
        reload();
        return true;
    };
}
