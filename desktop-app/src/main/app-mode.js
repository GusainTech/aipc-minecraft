// Run-mode helpers. No electron import, so they can be unit tested in Node. All are pure except
// smokeUserDataProblem, which reads the file system.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The app is shown as Aro (owner decision 2026-10-19). The app id and the link scheme are fixed
// by the first public installer: changing them later orphans every install.
export const PROTOCOL_NAME = 'heyaro';
export const APP_USER_MODEL_ID = 'ai.redquest.aro';
// Electron derives userData from the product name. Keep the pre-rename folder so the settings,
// the device token and the prepared runtimes stay where existing installs put them.
export const USER_DATA_DIR_NAME = 'Companion Desktop';

// scripts/smoke.js creates the smoke run's temp userData folder and removes it after Electron
// exits, a timeout kill included: Electron still holds files in it at will-quit.
export const SMOKE_USER_DATA_ARG = '--smoke-user-data';
export const SMOKE_USER_DATA_PREFIX = 'mcc-smoke-';

// The folder after --smoke-user-data: { dir } (null when the argument is absent, as in a bare
// `electron . --smoke`) or { error } when the value is not an absolute mcc-smoke-* folder.
export function smokeUserDataArg(argv = []) {
    const index = Array.isArray(argv) ? argv.indexOf(SMOKE_USER_DATA_ARG) : -1;
    if (index < 0) {
        return { dir: null };
    }
    const dir = argv[index + 1];
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || !path.basename(dir).startsWith(SMOKE_USER_DATA_PREFIX)) {
        return { error: `${SMOKE_USER_DATA_ARG} needs an absolute ${SMOKE_USER_DATA_PREFIX}* folder.` };
    }
    return { dir: path.resolve(dir) };
}

const samePath = (a, b, platform) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

// Why the folder from smokeUserDataArg must not become userData, or null when it may. Smoke must
// never run on a real userData folder, so only the runner's fresh folder passes: a real folder
// (no link or junction), empty, sitting directly in the temp folder once both are resolved
// (junctions above it, 8.3 names such as C:\Users\HWANGJ~1; case-insensitive on Windows).
// Never throws.
export function smokeUserDataProblem(dir, { tmpRoot = os.tmpdir(), fsImpl = fs, platform = process.platform } = {}) {
    try {
        const stat = fsImpl.lstatSync(dir);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            return `${SMOKE_USER_DATA_ARG} ${dir} is a link, junction or file, not a folder.`;
        }
        const real = fsImpl.realpathSync.native(dir);
        if (!path.basename(real).startsWith(SMOKE_USER_DATA_PREFIX)
            || !samePath(path.dirname(real), fsImpl.realpathSync.native(tmpRoot), platform)) {
            return `${SMOKE_USER_DATA_ARG} ${dir} is not directly in the temp folder.`;
        }
        if (fsImpl.readdirSync(dir).length > 0) {
            return `${SMOKE_USER_DATA_ARG} ${dir} is not empty.`;
        }
        return null;
    } catch (error) {
        return `${SMOKE_USER_DATA_ARG} ${dir} could not be checked (${error.code ?? error.message}).`;
    }
}

export function detectMode({ argv = [], env = {} } = {}) {
    const smoke = (Array.isArray(argv) && argv.includes('--smoke')) || env.COMPANION_SMOKE === '1';
    const test = env.COMPANION_TEST === '1' || env.NODE_ENV === 'test';
    const e2e = env.COMPANION_E2E === '1';
    return { smoke, test, e2e };
}

// Which background features may start. Pure: the caller passes the mode and the
// COMPANION_HELPER_ROOT value (or null). Smoke wins over test and e2e; test
// mode starts nothing because tests inject fakes; e2e needs an explicit helper
// root so it never touches the real install folder, and never edits the launcher.
export function featureGates({ mode = {}, helperRootOverride = null } = {}) {
    const off = { sessions: false, helperSetup: false, launcherSync: false };
    if (mode.smoke || mode.test) {
        return off;
    }
    if (mode.e2e) {
        const hasRoot = typeof helperRootOverride === 'string' && helperRootOverride !== '';
        return { sessions: hasRoot, helperSetup: hasRoot, launcherSync: false };
    }
    return { sessions: true, helperSetup: true, launcherSync: true };
}

// Registering the protocol writes to the Windows registry (HKCU), so it is
// skipped in smoke, test and e2e mode and when explicitly disabled.
export function shouldRegisterProtocol({ argv = [], env = {} } = {}) {
    const mode = detectMode({ argv, env });
    if (mode.smoke || mode.test || mode.e2e) {
        return false;
    }
    return env.COMPANION_SKIP_PROTOCOL !== '1';
}

// Arguments for app.setAsDefaultProtocolClient. A dev run (electron .) must
// pass the executable and the app path so Windows relaunches the right app.
export function protocolClientArgs({ defaultApp, execPath, argv = [] } = {}) {
    if (defaultApp && typeof argv[1] === 'string') {
        return [PROTOCOL_NAME, execPath, [path.resolve(argv[1])]];
    }
    return [PROTOCOL_NAME];
}

// Play with friends is on for every player (owner decision 1, 2026-11-12): e4mc sharing for a refused world, the
// friend relay and the Friends tab, in every build. The experimental switch is gone; an unpackaged run may still pass
// it (ignored), and the name stays for scripts that do.
export const FRIEND_SHARE_ARG = '--experimental-friend-share';
export function friendShareEnabled() {
    return true;
}

// Staging's account reset (owner request 2026-11-18): a button in the account window puts the signed-in account back to a
// new one, so the owner can play as a first-time player. Only the Aro Staging install has it: a packaged build named Aro
// Staging whose app id is the staging one, which only the staging build's copy of this file has
// (scripts/lib/staging-project.js rewrites APP_USER_MODEL_ID). A source smoke run has it too, for its screen checks, with
// no account service behind it. Every production build answers false, so it has neither the button nor the IPC channel.
export const STAGING_APP_ID = 'ai.redquest.aro.staging';
export const ACCOUNT_RESET_ARG = '--aro-account-reset';
export function accountResetEnabled({ appName, isPackaged, mode = {}, appId = APP_USER_MODEL_ID } = {}) {
    if (isPackaged === true) return appName === 'Aro Staging' && appId === STAGING_APP_ID;
    return isPackaged === false && mode.smoke === true;
}
