// Fail-closed guard for test, smoke and e2e runs: they must never read or write
// the user's real Companion Desktop install folder or the official launcher's
// files. Real locations are:
//   - C:/Users/Public/CompanionDesktop and anything inside it (helper jar, sessions),
//   - <APPDATA>/.minecraft (launcher_profiles.json, launcher_* and the rest).
// The guard also refuses a path that CONTAINS a real location (for example
// C:/Users/Public or C:/), because a recursive cleanup of such a folder would
// delete the real one.
//
// Comparison is case-insensitive, normalizes slashes and "..", drops the
// trailing dots and spaces Windows ignores, and compares the real path too
// (junctions, symbolic links and 8.3 short names) for the deepest part of the
// path that exists. A path that cannot be understood (relative, UNC, a stream
// suffix, a segment of only dots) is refused, never waved through.
//
// Pure apart from read-only realpath lookups; they can be replaced for tests.
// No side effects at import.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The fixed install root of the app (same value as DEFAULT_INSTALL_ROOT in helper-install.js). */
export const REAL_INSTALL_ROOT = 'C:/Users/Public/CompanionDesktop';
export const REAL_LOCATION_ERROR_CODE = 'EREAL_LOCATION';

class RealLocationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'RealLocationError';
        this.code = REAL_LOCATION_ERROR_CODE;
    }
}

function refuse(message) {
    return new RealLocationError(message);
}

/**
 * Lexical comparison key: lower-case drive path with forward slashes, "." and
 * ".." resolved, trailing dots and spaces dropped from every segment.
 * @param {unknown} value
 * @returns {string}
 * @throws {Error} code EREAL_LOCATION when the path cannot be verified.
 */
export function locationKey(value) {
    if (typeof value !== 'string' || value === '' || value.includes('\0')) {
        throw refuse('The path must be a non-empty string.');
    }
    let text = value.replace(/\\/g, '/');
    // \\?\C:\x and \\.\C:\x are the same file as C:\x.
    text = text.replace(/^\/\/[?.]\//, '');
    if (!/^[A-Za-z]:\//.test(text)) {
        throw refuse(`The path is not an absolute drive path, so it cannot be verified: ${value}`);
    }
    const drive = text.slice(0, 2).toLowerCase();
    const rest = path.posix.normalize(`/${text.slice(3)}`);
    const segments = [];
    for (const segment of rest.split('/')) {
        if (segment === '') {
            continue;
        }
        if (segment.includes(':')) {
            throw refuse(`The path has a stream or drive marker in a segment: ${value}`);
        }
        const cleaned = segment.replace(/[. ]+$/, '');
        if (cleaned === '') {
            // For example "..." or "   ": Windows would reinterpret it.
            throw refuse(`The path has a segment Windows would reinterpret: ${value}`);
        }
        segments.push(cleaned.toLowerCase());
    }
    return `${drive}/${segments.join('/')}`.replace(/\/+$/, '');
}

function isEqualOrUnder(childKey, parentKey) {
    return childKey === parentKey || childKey.startsWith(`${parentKey}/`);
}

function defaultRealpath(target) {
    return fs.realpathSync.native(target);
}

// Real path of the deepest ancestor that exists, with the missing tail appended.
// Returns null when nothing can be resolved.
function realResolve(value, realpath) {
    const slashed = String(value).replace(/\\/g, '/').replace(/^\/\/[?.]\//, '');
    let current = slashed;
    const tail = [];
    for (let guard = 0; guard < 64; guard += 1) {
        try {
            const real = realpath(current.replace(/\//g, '\\'));
            if (typeof real === 'string' && real !== '') {
                const base = real.replace(/\\/g, '/').replace(/^\/\/[?.]\//, '');
                return tail.length > 0 ? `${base.replace(/\/+$/, '')}/${tail.reverse().join('/')}` : base;
            }
        } catch {
            // Does not exist (yet): try the parent.
        }
        const cut = current.replace(/\/+$/, '').lastIndexOf('/');
        if (cut <= 2) {
            return null;
        }
        tail.push(current.replace(/\/+$/, '').slice(cut + 1));
        current = current.replace(/\/+$/, '').slice(0, cut);
    }
    return null;
}

// Lexical key plus the key of the real path. With strict set (a candidate path), a real path that
// exists but cannot be keyed (for example a UNC target of a link) throws instead of being ignored:
// it may be the real folder behind a name this guard cannot read. The real locations themselves
// are keyed non-strict, because a candidate behind such a name is refused anyway.
function keysOf(value, realpath, strict = false) {
    const keys = new Set([locationKey(value)]);
    const real = realResolve(value, realpath);
    if (real !== null) {
        try {
            keys.add(locationKey(real));
        } catch (error) {
            if (strict) {
                throw refuse(`The path resolves to a place this guard cannot verify (${real}): ${value}`);
            }
        }
    }
    return [...keys];
}

function envLookup(env, name) {
    if (!env || typeof env !== 'object') {
        return '';
    }
    const wanted = name.toLowerCase();
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === wanted && typeof env[key] === 'string' && env[key] !== '') {
            return env[key];
        }
    }
    return '';
}

/**
 * The real locations to protect, as comparison keys (lexical and real path).
 * @param {{ env?: object, homedir?: string, realpath?: Function }} [options]
 *   env is the REAL process environment (default process.env), not an injected test one.
 * @returns {{ installRoot: string[], launcherFolders: string[] }}
 */
export function realLocationKeys({ env = process.env, homedir = os.homedir(), realpath = defaultRealpath } = {}) {
    const launcherFolders = new Set();
    const candidates = [];
    const appData = envLookup(env, 'APPDATA');
    if (appData !== '') {
        candidates.push(`${appData.replace(/[\\/]+$/, '')}/.minecraft`);
    }
    if (typeof homedir === 'string' && homedir !== '') {
        candidates.push(`${homedir.replace(/[\\/]+$/, '')}/AppData/Roaming/.minecraft`);
    }
    for (const candidate of candidates) {
        try {
            for (const key of keysOf(candidate, realpath)) {
                launcherFolders.add(key);
            }
        } catch {
            // An unusable APPDATA gives no key; the other candidate still counts.
        }
    }
    return { installRoot: keysOf(REAL_INSTALL_ROOT, realpath), launcherFolders: [...launcherFolders] };
}

/**
 * Classify one path.
 * @param {unknown} candidate
 * @param {{ env?: object, homedir?: string, realpath?: Function }} [options]
 * @returns {{ real: boolean, reason: string|null }} reason is install-root,
 *   inside-install-root, contains-install-root, launcher-folder, contains-launcher-folder or unverifiable.
 */
export function classifyLocation(candidate, options = {}) {
    const realpath = options.realpath || defaultRealpath;
    let keys;
    try {
        keys = keysOf(candidate, realpath, true);
    } catch (error) {
        return { real: true, reason: 'unverifiable', detail: error.message };
    }
    const real = realLocationKeys({ ...options, realpath });
    for (const key of keys) {
        for (const root of real.installRoot) {
            if (key === root) {
                return { real: true, reason: 'install-root' };
            }
            if (isEqualOrUnder(key, root)) {
                return { real: true, reason: 'inside-install-root' };
            }
            if (isEqualOrUnder(root, key)) {
                return { real: true, reason: 'contains-install-root' };
            }
        }
        for (const folder of real.launcherFolders) {
            if (isEqualOrUnder(key, folder)) {
                return { real: true, reason: 'launcher-folder' };
            }
            if (isEqualOrUnder(folder, key)) {
                return { real: true, reason: 'contains-launcher-folder' };
            }
        }
    }
    return { real: false, reason: null };
}

/**
 * Throws EREAL_LOCATION unless the path is clearly not a real location.
 * @param {unknown} candidate
 * @param {string} label What the path is for, used in the message.
 * @param {{ env?: object, homedir?: string, realpath?: Function }} [options]
 * @returns {void}
 */
export function assertNotRealLocation(candidate, label, options = {}) {
    const found = classifyLocation(candidate, options);
    if (found.real) {
        const shown = typeof candidate === 'string' ? candidate : String(candidate);
        throw refuse(`${label} resolves to a real location (${found.reason}); refusing in test or e2e mode: ${shown}`);
    }
}

/**
 * True in smoke, test and e2e mode. Production (all false) is never checked.
 * @param {{ smoke?: boolean, test?: boolean, e2e?: boolean }} [mode]
 * @returns {boolean}
 */
export function isGuardedMode(mode) {
    return Boolean(mode && (mode.smoke || mode.test || mode.e2e));
}

/**
 * The guard. In smoke, test and e2e mode it throws before any IO when the
 * helper install root, the sessions folder or the launcher profiles path (any
 * that is given) resolves to a real location. In production mode it does
 * nothing, so production behavior is unchanged.
 * @param {object} options
 * @param {{ smoke?: boolean, test?: boolean, e2e?: boolean }} options.mode
 * @param {string|null} [options.installRoot]
 * @param {string|null} [options.sessionsDir]
 * @param {string|null} [options.launcherProfiles]
 * @param {object} [options.env] The real environment (default process.env).
 * @param {string} [options.homedir]
 * @param {Function} [options.realpath]
 * @returns {{ checked: boolean, paths: Array<{ label: string, path: string }> }}
 * @throws {Error} code EREAL_LOCATION
 */
export function assertNoRealLocations({
    mode,
    installRoot = null,
    sessionsDir = null,
    launcherProfiles = null,
    env = process.env,
    homedir = os.homedir(),
    realpath = defaultRealpath
} = {}) {
    if (!isGuardedMode(mode)) {
        return { checked: false, paths: [] };
    }
    const entries = [
        ['helper install root', installRoot],
        ['sessions folder', sessionsDir],
        ['launcher profiles path', launcherProfiles]
    ].filter(([, value]) => value !== null && value !== undefined);
    const checked = [];
    for (const [label, value] of entries) {
        assertNotRealLocation(value, label, { env, homedir, realpath });
        checked.push({ label, path: value });
    }
    return { checked: true, paths: checked };
}
