// Official-launcher integration: adds, replaces and removes our -javaagent token in the
// profiles of %APPDATA%/.minecraft/launcher_profiles.json, with backups and an atomic write.
// Node builtins only; no electron; no side effects at import time.
//
// Safety rules enforced here:
//  - Every fs call goes through assertAllowedLauncherFile, which accepts only
//    launcher_profiles.json, our own backup names and our own temp names, and always
//    refuses launcher_accounts*, launcher_msa_credentials* and *entitlement* files.
//  - Only tokens that point at our installed helper jar are ever added, replaced or removed.
//    Other -javaagent tokens and every other argument and key are kept as they are.
//  - Nothing in this module logs or returns file contents; errors carry a code and a short message.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LAUNCHER_PROFILES_NAME = 'launcher_profiles.json';

/**
 * The official launcher's JVM arguments for an installation without custom arguments.
 * When a profile has no javaArgs the launcher uses these defaults. A javaArgs value
 * REPLACES them, so adding only our -javaagent token to an empty value would silently
 * drop the launcher's heap and GC settings. We therefore seed these defaults first.
 */
export const DEFAULT_LAUNCHER_JAVA_ARGS =
    '-Xmx2G -XX:+UnlockExperimentalVMOptions -XX:+UseG1GC -XX:G1NewSizePercent=20 ' +
    '-XX:G1ReservePercent=20 -XX:MaxGCPauseMillis=50 -XX:G1HeapRegionSize=32M';

/** Number of companion backups kept next to the profiles file. */
export const BACKUP_KEEP = 5;

/** launcher_profiles.companion-backup-YYYYMMDD-HHMMSS-mmm.json (UTC stamp). */
export const BACKUP_NAME_PATTERN = /^launcher_profiles\.companion-backup-\d{8}-\d{6}-\d{3}\.json$/;

/** Files this module must never open, whatever the caller asks for. */
export const FORBIDDEN_FILE_PATTERNS = Object.freeze([
    /^launcher_accounts/i,
    /^launcher_msa_credentials/i,
    /entitlement/i
]);

const TEMP_NAME_PATTERN = /^launcher_profiles\.json\.companion-[0-9a-f]{8}\.tmp$/;
const JAVAAGENT_PREFIX = '-javaagent:';
const HELPER_JAR_NAME = 'companion-helper.jar';
const JAR_PATH_PATTERN = /^[A-Za-z]:\/[^\s"'`,=\\]+$/;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAY_MS = 100;
const BOM = '\uFEFF';

function codedError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function sleepMs(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Path of the official launcher's profiles file. APPDATA is looked up case-insensitively.
 * @param {{ env?: Record<string, string|undefined> }} [options]
 * @returns {string}
 */
export function launcherProfilesPath({ env = process.env } = {}) {
    let appData = '';
    for (const [key, value] of Object.entries(env || {})) {
        if (key.toLowerCase() === 'appdata' && typeof value === 'string' && value !== '') {
            appData = value;
            break;
        }
    }
    if (appData === '' || !path.isAbsolute(appData)) {
        throw codedError('ELAUNCHER_PATH', 'APPDATA is missing or not an absolute path.');
    }
    return path.join(appData, '.minecraft', LAUNCHER_PROFILES_NAME);
}

/**
 * Throws ELAUNCHER_FILE unless the basename is launcher_profiles.json, one of our backup
 * names or one of our temp names. Forbidden (account, credential, entitlement) names are
 * refused first, whatever else they look like.
 * @param {string} filePath
 */
export function assertAllowedLauncherFile(filePath) {
    if (typeof filePath !== 'string' || filePath === '') {
        throw codedError('ELAUNCHER_FILE', 'Refusing a launcher file with no name.');
    }
    const name = path.win32.basename(filePath);
    if (FORBIDDEN_FILE_PATTERNS.some((pattern) => pattern.test(name))) {
        throw codedError('ELAUNCHER_FILE', 'Refusing to touch a launcher account, credential or entitlement file.');
    }
    if (name !== LAUNCHER_PROFILES_NAME && !BACKUP_NAME_PATTERN.test(name) && !TEMP_NAME_PATTERN.test(name)) {
        throw codedError('ELAUNCHER_FILE', 'Refusing to touch a launcher file this module does not own.');
    }
}

/** The profiles file itself: the only name read or replaced by this module. */
function assertProfilesTarget(filePath) {
    assertAllowedLauncherFile(filePath);
    if (path.win32.basename(filePath) !== LAUNCHER_PROFILES_NAME) {
        throw codedError('ELAUNCHER_FILE', 'Expected launcher_profiles.json.');
    }
}

/**
 * Builds the -javaagent argument for a jar. The path must be an absolute drive path with
 * forward slashes and no whitespace, quotes, comma or '='. Quotes are never added.
 * @param {string} jarPath
 * @returns {string}
 */
export function javaagentToken(jarPath) {
    if (typeof jarPath !== 'string' || !JAR_PATH_PATTERN.test(jarPath)) {
        throw codedError('ELAUNCHER_TOKEN', 'The helper jar path must be an absolute drive path with forward slashes and no spaces, quotes, comma or "=".');
    }
    return `${JAVAAGENT_PREFIX}${jarPath}`;
}

function normalizeRoot(root) {
    if (typeof root !== 'string' || root === '') {
        throw codedError('ELAUNCHER_TOKEN', 'The install root must be a non-empty string.');
    }
    return root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Jar path of a -javaagent token (arguments after the first '=' dropped), or null. */
function tokenJarPath(token) {
    if (typeof token !== 'string' || !token.startsWith(JAVAAGENT_PREFIX)) {
        return null;
    }
    const rest = token.slice(JAVAAGENT_PREFIX.length);
    const equals = rest.indexOf('=');
    return equals === -1 ? rest : rest.slice(0, equals);
}

/**
 * True for '-javaagent:<p>' or '-javaagent:<p>=<args>' where p lives in <root>/helper/
 * and is named companion-helper.jar (case-insensitive, either slash style).
 * @param {string} token
 * @param {{ root: string }} options
 * @returns {boolean}
 */
export function isHelperToken(token, { root } = {}) {
    const jar = tokenJarPath(token);
    if (jar === null) {
        return false;
    }
    const normalized = jar.replace(/\\/g, '/').toLowerCase();
    return normalized.startsWith(`${normalizeRoot(root)}/helper/`) && normalized.endsWith(`/${HELPER_JAR_NAME}`);
}

function splitArgs(text) {
    const trimmed = text.trim();
    return trimmed === '' ? [] : trimmed.split(/\s+/);
}

/**
 * Pure: makes every profile carry exactly one helper token, the desired one.
 * @param {object} doc parsed launcher_profiles.json
 * @param {{ jarPath: string, root: string }} options
 * @returns {{ doc: object, changed: boolean, changedProfiles: string[] }} changedProfiles lists the profile ids
 */
export function applyHelperToken(doc, { jarPath, root } = {}) {
    const desired = javaagentToken(jarPath);
    if (!isHelperToken(desired, { root })) {
        throw codedError('ELAUNCHER_TOKEN', 'The helper jar is not inside the helper folder of the install root.');
    }
    const clone = structuredClone(doc);
    const changedProfiles = [];
    if (!isPlainObject(clone) || !isPlainObject(clone.profiles)) {
        return { doc: clone, changed: false, changedProfiles };
    }
    for (const [id, profile] of Object.entries(clone.profiles)) {
        if (!isPlainObject(profile)) {
            continue;
        }
        let tokens;
        if (typeof profile.javaArgs === 'string' && profile.javaArgs.trim() !== '') {
            tokens = splitArgs(profile.javaArgs);
            const helpers = tokens.filter((token) => isHelperToken(token, { root }));
            if (helpers.length === 1 && helpers[0] === desired) {
                continue;
            }
        } else {
            tokens = splitArgs(DEFAULT_LAUNCHER_JAVA_ARGS);
        }
        tokens = tokens.filter((token) => !isHelperToken(token, { root }));
        tokens.push(desired);
        profile.javaArgs = tokens.join(' ');
        changedProfiles.push(id);
    }
    return { doc: clone, changed: changedProfiles.length > 0, changedProfiles };
}

/**
 * Pure: removes only helper tokens. When nothing remains, javaArgs is deleted. Seeded
 * launcher defaults stay, which behaves like the launcher's own defaults.
 * @param {object} doc
 * @param {{ root: string }} options
 * @returns {{ doc: object, changed: boolean, changedProfiles: string[] }}
 */
export function removeHelperToken(doc, { root } = {}) {
    normalizeRoot(root);
    const clone = structuredClone(doc);
    const changedProfiles = [];
    if (!isPlainObject(clone) || !isPlainObject(clone.profiles)) {
        return { doc: clone, changed: false, changedProfiles };
    }
    for (const [id, profile] of Object.entries(clone.profiles)) {
        if (!isPlainObject(profile) || typeof profile.javaArgs !== 'string') {
            continue;
        }
        const tokens = splitArgs(profile.javaArgs);
        const kept = tokens.filter((token) => !isHelperToken(token, { root }));
        if (kept.length === tokens.length) {
            continue;
        }
        if (kept.length === 0) {
            delete profile.javaArgs;
        } else {
            profile.javaArgs = kept.join(' ');
        }
        changedProfiles.push(id);
    }
    return { doc: clone, changed: changedProfiles.length > 0, changedProfiles };
}

/**
 * Sorted unique jar paths (forward slashes) named by helper tokens in the document.
 * @param {object} doc
 * @param {{ root: string }} options
 * @returns {string[]}
 */
export function referencedHelperJars(doc, { root } = {}) {
    normalizeRoot(root);
    const jars = new Set();
    if (isPlainObject(doc) && isPlainObject(doc.profiles)) {
        for (const profile of Object.values(doc.profiles)) {
            if (!isPlainObject(profile) || typeof profile.javaArgs !== 'string') {
                continue;
            }
            for (const token of splitArgs(profile.javaArgs)) {
                if (isHelperToken(token, { root })) {
                    jars.add(tokenJarPath(token).replace(/\\/g, '/'));
                }
            }
        }
    }
    return [...jars].sort();
}

/**
 * Reads and parses the profiles file. Never throws and never reports file contents.
 * @param {{ filePath: string, fsImpl?: object }} options fsImpl defaults to node:fs promises
 * @returns {Promise<{ ok: true, doc: object, hadBom: boolean, trailingNewline: boolean } | { ok: false, code: 'missing'|'unreadable'|'invalid', message: string }>}
 */
export async function readLauncherProfiles({ filePath, fsImpl = fs.promises } = {}) {
    let text;
    try {
        assertProfilesTarget(filePath);
        text = await fsImpl.readFile(filePath, 'utf8');
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            return { ok: false, code: 'missing', message: 'launcher_profiles.json does not exist.' };
        }
        return { ok: false, code: 'unreadable', message: 'launcher_profiles.json could not be read.' };
    }
    if (typeof text !== 'string') {
        return { ok: false, code: 'unreadable', message: 'launcher_profiles.json could not be read.' };
    }
    const hadBom = text.startsWith(BOM);
    if (hadBom) {
        text = text.slice(BOM.length);
    }
    let doc;
    try {
        doc = JSON.parse(text);
    } catch {
        return { ok: false, code: 'invalid', message: 'launcher_profiles.json is not valid JSON.' };
    }
    if (!isPlainObject(doc) || !isPlainObject(doc.profiles)) {
        return { ok: false, code: 'invalid', message: 'launcher_profiles.json has no profiles object.' };
    }
    return { ok: true, doc, hadBom, trailingNewline: text.endsWith('\n') };
}

function backupStamp(date) {
    const pad = (value, width) => String(value).padStart(width, '0');
    return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1, 2)}${pad(date.getUTCDate(), 2)}` +
        `-${pad(date.getUTCHours(), 2)}${pad(date.getUTCMinutes(), 2)}${pad(date.getUTCSeconds(), 2)}` +
        `-${pad(date.getUTCMilliseconds(), 3)}`;
}

/** Keeps the newest BACKUP_KEEP exact backup names; every other name is left alone. */
async function pruneBackups(dir, targetPath, fsImpl) {
    let names;
    try {
        assertAllowedLauncherFile(targetPath);
        names = await fsImpl.readdir(dir);
    } catch {
        return;
    }
    const backups = names.filter((name) => typeof name === 'string' && BACKUP_NAME_PATTERN.test(name)).sort();
    for (const name of backups.slice(0, Math.max(0, backups.length - BACKUP_KEEP))) {
        try {
            const oldPath = path.join(dir, name);
            assertAllowedLauncherFile(oldPath);
            await fsImpl.unlink(oldPath);
        } catch {
            // Pruning is best effort; an undeletable old backup must not block the write.
        }
    }
}

async function removeQuietly(fsImpl, tempPath) {
    try {
        assertAllowedLauncherFile(tempPath);
        await fsImpl.unlink(tempPath);
    } catch {
        // The temp file may not exist; nothing else to clean up.
    }
}

/**
 * Backs up the current file, prunes old backups, writes the document to a same-folder temp
 * file and renames it over the target (EPERM/EBUSY/EACCES retried 5 times, 100 ms apart).
 * @param {{ filePath: string, doc: object, hadBom?: boolean, trailingNewline?: boolean, fsImpl?: object,
 *   now?: () => (Date|number), randomHex?: () => string, sleep?: (ms: number) => Promise<void> }} options
 * @returns {Promise<{ ok: true, backup: string } | { ok: false, code: 'busy'|'error', message: string }>}
 */
export async function writeLauncherProfiles({
    filePath,
    doc,
    hadBom = false,
    trailingNewline = true,
    fsImpl = fs.promises,
    now = () => new Date(),
    randomHex = () => crypto.randomBytes(4).toString('hex'),
    sleep = sleepMs
} = {}) {
    let backupPath;
    let tempPath;
    let content;
    try {
        assertProfilesTarget(filePath);
        if (!isPlainObject(doc) || !isPlainObject(doc.profiles)) {
            return { ok: false, code: 'error', message: 'Refusing to write a document without a profiles object.' };
        }
        const dir = path.dirname(filePath);
        backupPath = path.join(dir, `launcher_profiles.companion-backup-${backupStamp(new Date(now()))}.json`);
        tempPath = path.join(dir, `${LAUNCHER_PROFILES_NAME}.companion-${randomHex()}.tmp`);
        assertAllowedLauncherFile(backupPath);
        assertAllowedLauncherFile(tempPath);
        content = `${hadBom ? BOM : ''}${JSON.stringify(doc, null, 2)}${trailingNewline ? '\n' : ''}`;
    } catch (error) {
        return { ok: false, code: 'error', message: error && error.code === 'ELAUNCHER_FILE' ? error.message : 'Invalid write request.' };
    }

    try {
        await fsImpl.copyFile(filePath, backupPath, fs.constants.COPYFILE_EXCL);
    } catch {
        return { ok: false, code: 'error', message: 'The launcher profiles backup could not be created.' };
    }
    await pruneBackups(path.dirname(filePath), filePath, fsImpl);

    try {
        await fsImpl.writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
    } catch {
        await removeQuietly(fsImpl, tempPath);
        return { ok: false, code: 'error', message: 'The launcher profiles temp file could not be written.' };
    }

    let lastCode = '';
    for (let attempt = 0; attempt <= RENAME_RETRIES; attempt += 1) {
        try {
            await fsImpl.rename(tempPath, filePath);
            return { ok: true, backup: backupPath };
        } catch (error) {
            lastCode = error && typeof error.code === 'string' ? error.code : '';
            if (!RETRYABLE_RENAME_CODES.has(lastCode)) {
                break;
            }
            if (attempt < RENAME_RETRIES) {
                await sleep(RENAME_RETRY_DELAY_MS);
            }
        }
    }
    await removeQuietly(fsImpl, tempPath);
    if (RETRYABLE_RENAME_CODES.has(lastCode)) {
        return { ok: false, code: 'busy', message: 'launcher_profiles.json is in use and could not be replaced.' };
    }
    return { ok: false, code: 'error', message: 'launcher_profiles.json could not be replaced.' };
}

function failure(code, message) {
    return { ok: false, changed: false, changedProfiles: [], referencedJars: [], code, message };
}

/** Shared read, transform, write-if-changed flow of sync and removal. */
async function transformLauncherProfiles({ filePath, root, fsImpl, now, transform }) {
    const read = await readLauncherProfiles({ filePath, fsImpl });
    if (!read.ok) {
        return failure(read.code, read.message);
    }
    let result;
    try {
        result = transform(read.doc);
    } catch (error) {
        return failure(error && typeof error.code === 'string' ? error.code : 'error', error && error.message ? error.message : 'Invalid request.');
    }
    const referencedJars = referencedHelperJars(result.doc, { root });
    if (!result.changed) {
        return { ok: true, changed: false, changedProfiles: [], referencedJars };
    }
    const written = await writeLauncherProfiles({
        filePath,
        doc: result.doc,
        hadBom: read.hadBom,
        trailingNewline: read.trailingNewline,
        fsImpl,
        now
    });
    if (!written.ok) {
        return { ...failure(written.code, written.message), referencedJars: referencedHelperJars(read.doc, { root }) };
    }
    return { ok: true, changed: true, changedProfiles: result.changedProfiles, referencedJars, backup: written.backup };
}

/**
 * Reads the profiles file, applies the helper token and writes only when something changed.
 * @param {{ filePath: string, jarPath: string, root: string, fsImpl?: object, now?: () => (Date|number) }} options
 * @returns {Promise<{ ok: boolean, changed: boolean, changedProfiles: string[], referencedJars: string[], backup?: string, code?: string, message?: string }>}
 */
export function syncLauncherProfiles({ filePath, jarPath, root, fsImpl = fs.promises, now } = {}) {
    return transformLauncherProfiles({
        filePath,
        root,
        fsImpl,
        now,
        transform: (doc) => applyHelperToken(doc, { jarPath, root })
    });
}

/**
 * AC3 removal: deletes only our helper token from every profile, then writes if changed.
 * @param {{ filePath: string, root: string, fsImpl?: object, now?: () => (Date|number) }} options
 * @returns {Promise<{ ok: boolean, changed: boolean, changedProfiles: string[], referencedJars: string[], backup?: string, code?: string, message?: string }>}
 */
export function removeHelperFromLauncherProfiles({ filePath, root, fsImpl = fs.promises, now } = {}) {
    return transformLauncherProfiles({
        filePath,
        root,
        fsImpl,
        now,
        transform: (doc) => removeHelperToken(doc, { root })
    });
}
