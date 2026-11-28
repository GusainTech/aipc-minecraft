// Uninstall cleanup (owner request 2026-10-21). The NSIS uninstaller (build/installer.nsh) starts the
// installed app with UNINSTALL_CLEANUP_ARG before it deletes the app files. The app then removes only its
// own -javaagent token from the official launcher's profiles, exactly as an untrusted install does
// (removeHelperFromLauncherProfiles: a backup, then an atomic write), and exits with a code the
// uninstaller reads. Like the launcher sync it writes only while the launcher is closed; the uninstaller
// asks the player to close it and runs this again.
//
// C:/Users/Public/CompanionDesktop stays: the app never deletes content it did not create (sessions/ is
// written by the helper), and once no profile names the jar, no game loads it, so the folder can then be
// deleted by hand without breaking Minecraft.
//
// No electron import: main.js passes the mode and app.isPackaged.

import { DEFAULT_INSTALL_ROOT } from '../core/helper-install.js';
import { launcherProfilesPath, removeHelperFromLauncherProfiles } from '../core/launcher-profiles.js';
import { detectLauncher } from './launcher-guard.js';

export const UNINSTALL_CLEANUP_ARG = '--remove-launcher-helper';

// Exit codes build/installer.nsh reads; keep the two in step (test/uninstall-cleanup.test.js checks it).
export const CLEANUP_EXIT = Object.freeze({ done: 0, failed: 1, launcherRunning: 2, refused: 3 });

// The uninstaller waits for this process, so it must end even if a check hangs.
export const CLEANUP_TIMEOUT_MS = 60000;

export function isUninstallCleanup(argv = []) {
    return Array.isArray(argv) && argv.includes(UNINSTALL_CLEANUP_ARG);
}

async function removeToken({ env, detect, remove }) {
    let detection;
    try {
        detection = await detect();
    } catch {
        detection = null;
    }
    // An unknown launcher state could mean an open launcher that writes the file back, so nothing is
    // written; the token stays and Minecraft keeps working.
    if (detection === null || typeof detection !== 'object') {
        return { code: CLEANUP_EXIT.failed, outcome: 'launcher-unknown' };
    }
    if (detection.running) {
        return { code: CLEANUP_EXIT.launcherRunning, outcome: 'launcher-running' };
    }
    let filePath;
    try {
        filePath = launcherProfilesPath({ env });
    } catch {
        return { code: CLEANUP_EXIT.failed, outcome: 'no-profiles-path' };
    }
    let result;
    try {
        result = await remove({ filePath, root: DEFAULT_INSTALL_ROOT });
    } catch {
        result = null;
    }
    if (result?.ok) {
        return { code: CLEANUP_EXIT.done, outcome: result.changed ? 'removed' : 'none' };
    }
    if (result?.code === 'missing') {
        return { code: CLEANUP_EXIT.done, outcome: 'no-profiles' };
    }
    return { code: CLEANUP_EXIT.failed, outcome: result?.code === 'busy' ? 'busy' : 'write-failed' };
}

/**
 * Removes our launcher token for the uninstaller. Never throws; outcome is a short word for the log
 * (no paths, no file contents).
 * @param {{ mode?: { smoke?: boolean, test?: boolean, e2e?: boolean }, isPackaged?: boolean, env?: object,
 *   detect?: Function, remove?: Function, timers?: { setTimeout: Function, clearTimeout: Function }, timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number, outcome: string }>}
 */
export async function runUninstallCleanup({
    mode = {},
    isPackaged = false,
    env = process.env,
    detect = detectLauncher,
    remove = removeHelperFromLauncherProfiles,
    timers = { setTimeout, clearTimeout },
    timeoutMs = CLEANUP_TIMEOUT_MS
} = {}) {
    // Only an installed app edits the real launcher file: dev runs, smoke, test and e2e refuse.
    if (!isPackaged || mode?.smoke || mode?.test || mode?.e2e) {
        return { code: CLEANUP_EXIT.refused, outcome: 'refused' };
    }
    let timer = null;
    const timeout = new Promise((resolve) => {
        timer = timers.setTimeout(() => resolve({ code: CLEANUP_EXIT.failed, outcome: 'timeout' }), timeoutMs);
    });
    try {
        // A write cut short by the timeout leaves at most our temp file: the profiles file is only ever
        // replaced by a rename.
        return await Promise.race([removeToken({ env, detect, remove }), timeout]);
    } finally {
        timers.clearTimeout(timer);
    }
}
