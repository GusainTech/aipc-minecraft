/**
 * Launcher guard (plan M-20261013-08, AC3). Detects whether the official
 * launcher is running and defers launcher profile writes until it is not,
 * because the launcher can overwrite its own profile files while it runs.
 *
 * Verified on the dev PC on 2026-10-13 (read-only checks):
 * - Both launcher builds exist: "C:/XboxGames/Minecraft Launcher/Content/Minecraft.exe"
 *   and "C:/Program Files (x86)/Minecraft Launcher/MinecraftLauncher.exe".
 * - The launcher was running at that time, as 7 Minecraft.exe processes (one
 *   window titled "Minecraft Launcher", the rest helpers) from the Store package
 *   path "C:/Program Files/WindowsApps/Microsoft.4297127D64EC6_2.6.2.0_x64__8wekyb3d8bbwe/Minecraft.exe",
 *   NOT from the XboxGames folder. isLauncherProcess() therefore accepts that
 *   package folder (Microsoft.4297127D64EC6_*) as well as the XboxGames path.
 * - tasklist.exe /FO CSV /NH listed the same 7 Minecraft.exe PIDs and no
 *   MinecraftLauncher.exe; the CIM query returned the same 7 with full paths.
 * - detectLauncher() with the first draft rules (XboxGames path only) returned
 *   running:false for that live launcher; see the package rule above.
 *
 * Nothing runs at import time. No electron import. The detection process is
 * started only from detectLauncher(), with an absolute powershell.exe path, an
 * argument array, shell:false and a constant query (never interpolated).
 */

import { EventEmitter } from 'node:events';
import { runCapture, systemTool } from '@companion/minecraft-lan/netstat.js';

export const LAUNCHER_PROCESS_QUERY = 'Get-CimInstance Win32_Process -Filter "Name=\'MinecraftLauncher.exe\' OR Name=\'Minecraft.exe\'" | Select-Object ProcessId, Name, ExecutablePath | ConvertTo-Json -Compress';

const WIN32_LAUNCHER_NAME = 'minecraftlauncher.exe';
const STORE_LAUNCHER_NAME = 'minecraft.exe';
const STORE_LAUNCHER_PATHS = [
    /^[a-z]:[\\/]xboxgames[\\/]minecraft launcher[\\/]content[\\/]minecraft\.exe$/i,
    // Store package of the launcher (seen running on the dev PC, 2026-10-13).
    /^[a-z]:[\\/]program files[\\/]windowsapps[\\/]microsoft\.4297127d64ec6_[^\\/]+[\\/]minecraft\.exe$/i
];

const DETAIL_CHECKING = 'Checking whether the Minecraft Launcher is running.';
const DETAIL_WAITING = 'The Minecraft Launcher is running; waiting for it to close before updating its profile.';
const DETAIL_DETECT_FAILED = 'Could not check whether the Minecraft Launcher is running; will retry.';
const DETAIL_APPLYING = 'Updating the launcher profile.';
const DETAIL_APPLIED = 'The launcher profile is up to date.';
const DETAIL_SYNC_FAILED = 'Could not update the launcher profile.';
const DETAIL_REMOVING = 'Removing Companion Helper from the launcher profile.';
const DETAIL_REMOVED = 'Companion Helper was removed from the launcher profile.';

/**
 * Parse the JSON printed by LAUNCHER_PROCESS_QUERY. PowerShell prints one
 * object for a single match and an array for several; no match prints nothing.
 * @param {string} text Raw output.
 * @returns {Array<{ pid: number|null, name: string, executablePath: string|null }>} Processes.
 */
export function parseLauncherProcessJson(text) {
    const raw = String(text ?? '');
    const clean = (raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw).trim();
    if (clean === '') {
        return [];
    }
    const parsed = JSON.parse(clean);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const processes = [];
    for (const item of items) {
        if (!item || typeof item !== 'object' || typeof item.Name !== 'string' || item.Name === '') {
            continue;
        }
        const pid = Number(item.ProcessId);
        processes.push({
            pid: Number.isInteger(pid) ? pid : null,
            name: item.Name,
            executablePath: typeof item.ExecutablePath === 'string' && item.ExecutablePath !== '' ? item.ExecutablePath : null
        });
    }
    return processes;
}

/**
 * True when a process is the official launcher. MinecraftLauncher.exe is the
 * Win32 launcher at any path. Minecraft.exe is the Store launcher only under
 * the XboxGames launcher folder; an unknown path fails closed (assumed launcher).
 * @param {{ name?: string, executablePath?: string|null }} process Process entry.
 * @returns {boolean} Whether it is the launcher.
 */
export function isLauncherProcess({ name, executablePath } = {}) {
    const lower = String(name ?? '').toLowerCase();
    if (lower === WIN32_LAUNCHER_NAME) {
        return true;
    }
    if (lower === STORE_LAUNCHER_NAME) {
        if (typeof executablePath !== 'string' || executablePath === '') {
            return true;
        }
        return STORE_LAUNCHER_PATHS.some((pattern) => pattern.test(executablePath));
    }
    return false;
}

/**
 * Ask Windows whether the launcher is running (read-only). Rejects on failure.
 * @param {{ spawnImpl?: Function, systemRoot?: string, timeoutMs?: number }} [options] Spawn override, SystemRoot, timeout.
 * @returns {Promise<{ running: boolean, processes: Array<object> }>} Detection result.
 */
export async function detectLauncher({ spawnImpl, systemRoot = process.env.SystemRoot, timeoutMs = 15000 } = {}) {
    const exe = systemTool(systemRoot, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const output = await runCapture(
        exe,
        ['-NoProfile', '-NonInteractive', '-Command', LAUNCHER_PROCESS_QUERY],
        { spawnImpl, timeoutMs }
    );
    const processes = parseLauncherProcessJson(output).filter((entry) => isLauncherProcess(entry));
    return { running: processes.length > 0, processes };
}

/**
 * Coordinates "write the launcher profile only while the launcher is closed".
 * Events: 'state' {state, detail}, 'applied' {changed, reapplied} and 'removed' {changed}.
 *
 * requestRemoval() is the way out when the install folder is no longer trusted: it ends the watch
 * mode (the token is never applied again), waits for the launcher to be closed exactly like a sync
 * does, then calls remove() once. The removal is final: request() does nothing afterwards.
 * @param {{ detectLauncher: Function, sync: Function, remove?: Function, timers?: { setTimeout: Function, clearTimeout: Function }, pollMs?: number, watchPollMs?: number }} options Injected detector, writer, remover, timers and intervals.
 * @returns {EventEmitter} Emitter with request(), requestRemoval(), getState() and stop().
 */
export function createLauncherSync({
    detectLauncher: detect,
    sync,
    remove = null,
    timers = { setTimeout, clearTimeout },
    pollMs = 5000,
    watchPollMs = 15000
}) {
    const emitter = new EventEmitter();
    let state = 'idle';
    let detail = '';
    let stopped = false;
    let busy = false;
    let cycleActive = false;
    let watching = false;
    let seenRunning = false;
    let removing = false;
    let removed = false;
    let timer = null;

    const setState = (nextState, nextDetail) => {
        if (stopped || (state === nextState && detail === nextDetail)) {
            return;
        }
        state = nextState;
        detail = nextDetail;
        emitter.emit('state', { state, detail });
    };

    const clearTimer = () => {
        if (timer !== null) {
            timers.clearTimeout(timer);
            timer = null;
        }
    };

    const runSync = async () => {
        try {
            const result = await sync();
            return result && typeof result === 'object' ? result : { ok: false, message: DETAIL_SYNC_FAILED };
        } catch (error) {
            return { ok: false, message: error?.message || DETAIL_SYNC_FAILED };
        }
    };

    const runRemove = async () => {
        try {
            const result = typeof remove === 'function' ? await remove() : null;
            return result && typeof result === 'object' ? result : { ok: false, message: DETAIL_SYNC_FAILED };
        } catch (error) {
            return { ok: false, message: error?.message || DETAIL_SYNC_FAILED };
        }
    };

    // One detect, then at most one sync (or, after requestRemoval, one removal); a tick never overlaps another tick.
    const tick = async () => {
        if (stopped || busy || removed) {
            return;
        }
        busy = true;
        try {
            if (!watching) {
                setState('checking', DETAIL_CHECKING);
            }
            let detection = null;
            try {
                detection = await detect();
            } catch {
                detection = null;
            }
            if (stopped) {
                return;
            }
            if (detection === null || typeof detection !== 'object') {
                // Fail closed: an unknown launcher state is treated as running.
                if (!watching) {
                    setState('waiting-for-launcher', DETAIL_DETECT_FAILED);
                }
                return;
            }
            if (detection.running) {
                if (watching) {
                    seenRunning = true;
                } else {
                    setState('waiting-for-launcher', DETAIL_WAITING);
                }
                return;
            }
            if (watching && !seenRunning && !removing) {
                return;
            }
            if (removing) {
                setState('removing', DETAIL_REMOVING);
                const outcome = await runRemove();
                if (stopped) {
                    return;
                }
                if (outcome.ok) {
                    removed = true;
                    setState('removed', DETAIL_REMOVED);
                    emitter.emit('removed', { changed: Boolean(outcome.changed) });
                } else {
                    // Tried again at the next poll: the token must go.
                    setState('error', outcome.message || DETAIL_SYNC_FAILED);
                }
                return;
            }
            const reapply = watching;
            setState('applying', DETAIL_APPLYING);
            const result = await runSync();
            if (stopped) {
                return;
            }
            if (removing) {
                // A removal was requested while the sync ran: its outcome no longer matters.
                return;
            }
            watching = true;
            cycleActive = false;
            if (result.ok) {
                seenRunning = false;
                setState('applied', DETAIL_APPLIED);
                emitter.emit('applied', {
                    changed: Boolean(result.changed),
                    reapplied: reapply ? Boolean(result.changed) : false
                });
            } else {
                setState('error', result.message || DETAIL_SYNC_FAILED);
            }
        } finally {
            busy = false;
            if (!stopped && !removed) {
                schedule(removing ? pollMs : (watching ? watchPollMs : pollMs));
            }
        }
    };

    function schedule(delayMs) {
        clearTimer();
        if (stopped) {
            return;
        }
        timer = timers.setTimeout(() => {
            timer = null;
            tick().catch(() => {});
        }, delayMs);
        if (typeof timer?.unref === 'function') {
            timer.unref();
        }
    }

    return Object.assign(emitter, {
        request() {
            if (stopped || removing || cycleActive) {
                return;
            }
            cycleActive = true;
            watching = false;
            seenRunning = false;
            clearTimer();
            if (!busy) {
                tick().catch(() => {});
            }
        },
        // The install folder or the jar is not trusted any more: stop the watch mode and remove our token
        // from the launcher profiles (deferred while the launcher runs, with a backup, by remove()).
        requestRemoval() {
            if (stopped || removing) {
                return;
            }
            removing = true;
            cycleActive = true;
            watching = false;
            seenRunning = false;
            clearTimer();
            if (!busy) {
                tick().catch(() => {});
            }
        },
        getState() {
            return { state, detail };
        },
        stop() {
            stopped = true;
            clearTimer();
        }
    });
}
