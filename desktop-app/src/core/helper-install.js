// Companion helper pin for Companion Desktop: the lock constants, the pure lock
// validator, the lock reader and the bundled jar path. The helper is a small
// Java agent (companion-helper.jar) built from a separate repository and pinned
// in helper.lock.json by commit, sha256 and size.
// It also installs the jar below a hardened folder: a root that only the current
// user, SYSTEM and Administrators can write, a marker file, a temp-file plus
// rename install, a sha256 check and a prune of old versions.
// Node builtins only; no electron; no side effects at import time.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashOfFile } from './hash-download.js';
import { runCapture, systemTool } from '@companion/minecraft-lan/netstat.js';

const CORE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path of the committed lock file (two folders up from src/core). */
export const HELPER_LOCK_PATH = path.resolve(CORE_DIR, '..', '..', 'helper.lock.json');

/** File name of the helper jar, both staged and installed. */
export const HELPER_JAR_NAME = 'companion-helper.jar';

/**
 * Three dot-separated decimal numbers. agentVersion becomes a filesystem path
 * segment, so nothing else (no separators, no dots-only, no suffix) may match.
 */
export const AGENT_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

const LOCK_ERROR_CODE = 'EHELPER_LOCK';
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function lockError(message) {
    const error = new Error(`Invalid helper lock: ${message}`);
    error.code = LOCK_ERROR_CODE;
    return error;
}

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze(value[key]);
        }
    }
    return value;
}

/**
 * Pure validation of a parsed helper lock.
 * @param {unknown} obj
 * @returns {void}
 * @throws {Error} code EHELPER_LOCK on any violation.
 */
export function validateHelperLock(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw lockError('the lock must be a JSON object.');
    }
    if (obj.schemaVersion !== 1) {
        throw lockError('schemaVersion must be 1.');
    }
    if (obj.name !== 'companion-helper') {
        throw lockError('name must be "companion-helper".');
    }
    if (typeof obj.agentVersion !== 'string' || !AGENT_VERSION_PATTERN.test(obj.agentVersion)) {
        throw lockError('agentVersion must look like 1.2.3.');
    }
    if (obj.fileName !== HELPER_JAR_NAME) {
        throw lockError(`fileName must be "${HELPER_JAR_NAME}".`);
    }
    if (typeof obj.commit !== 'string' || !COMMIT_PATTERN.test(obj.commit)) {
        throw lockError('commit must be 40 lowercase hex characters.');
    }
    if (typeof obj.sha256 !== 'string' || !SHA256_PATTERN.test(obj.sha256)) {
        throw lockError('sha256 must be 64 lowercase hex characters.');
    }
    if (!Number.isSafeInteger(obj.size) || obj.size <= 0) {
        throw lockError('size must be a positive safe integer.');
    }
    if (obj.javaRelease !== undefined && !Number.isInteger(obj.javaRelease)) {
        throw lockError('javaRelease must be an integer.');
    }
    for (const key of ['repository', 'builtWith', 'notes']) {
        if (obj[key] !== undefined && typeof obj[key] !== 'string') {
            throw lockError(`${key} must be a string.`);
        }
    }
}

/**
 * Reads, validates and deep-freezes helper.lock.json.
 * @param {object} [options]
 * @param {string} [options.lockPath]
 * @param {(filePath: string) => string} [options.readFile]
 * @returns {Readonly<{ schemaVersion: number, name: string, agentVersion: string, fileName: string, commit: string, sha256: string, size: number, javaRelease?: number, repository?: string, builtWith?: string, notes?: string }>}
 * @throws {Error} code EHELPER_LOCK on any violation.
 */
export function readHelperLock({
    lockPath = HELPER_LOCK_PATH,
    readFile = (filePath) => fs.readFileSync(filePath, 'utf8')
} = {}) {
    let parsed;
    try {
        parsed = JSON.parse(readFile(lockPath));
    } catch (error) {
        throw lockError(`cannot read or parse ${lockPath}: ${error.message}`);
    }
    validateHelperLock(parsed);
    return deepFreeze(parsed);
}

/**
 * Path of the helper jar shipped with the app. Packaged builds carry it in
 * resources/helper; development uses the staged build/helper folder.
 * @param {object} options
 * @param {boolean} options.isPackaged
 * @param {string} [options.resourcesPath]
 * @param {string} [options.repoRoot]
 * @returns {string}
 */
export function bundledHelperJarPath({ isPackaged, resourcesPath, repoRoot } = {}) {
    if (isPackaged) {
        if (typeof resourcesPath !== 'string' || resourcesPath === '') {
            throw new TypeError('resourcesPath is required when isPackaged is true.');
        }
        return path.join(resourcesPath, 'helper', HELPER_JAR_NAME);
    }
    const root = repoRoot ?? path.resolve(CORE_DIR, '..', '..');
    return path.join(root, 'build', 'helper', HELPER_JAR_NAME);
}

// ---------------------------------------------------------------------------
// Hardened install root
// ---------------------------------------------------------------------------
// Other local accounts can write below C:/Users/Public through the inherited
// INTERACTIVE:(M,DC) entry, so the helper jar must not live in a folder that
// inherits it. The root is created by the app WITH its locked descriptor in one
// step (current user, SYSTEM and Administrators only, no inheritance; never a
// mkdir followed by a lock, because a handle opened in that window keeps its
// DELETE right), checked to be empty right after it was created, and marked. Every folder below it (and the installed jar) must be owned by one of
// those three principals and give a write right to no one else (an allowlist,
// not a denylist). An existing folder is only ever checked, never repaired,
// re-ACLed or deleted.

/** The helper hard-codes its session folder below this root, so the root is fixed too. */
export const DEFAULT_INSTALL_ROOT = 'C:/Users/Public/CompanionDesktop';

/** Marker file the app writes into a root it created itself. */
export const MARKER_FILE = '.companion-desktop-root.json';

/** The marker's creator name. Internal like the root: the app is shown as Aro, but existing roots carry this value. */
export const MARKER_CREATED_BY = 'Companion Desktop';

/**
 * FileSystemRights bits that let a principal change a folder: WriteData (0x2),
 * AppendData (0x4), WriteExtendedAttributes (0x10), DeleteSubdirectoriesAndFiles
 * (0x40), WriteAttributes (0x100), Delete (0x10000), ChangePermissions (0x40000),
 * TakeOwnership (0x80000), GenericAll (0x10000000) and GenericWrite (0x40000000).
 */
export const WRITE_RIGHTS_MASK = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;

const PATH_ERROR_CODE = 'EHELPER_PATH';
const MAX_AGENT_PATH_LENGTH = 200;
const FORBIDDEN_PATH_CHARS = new Set(['"', '\'', '`', ',', '=', ';', '%', '!', '^', '&', '|', '<', '>', '*', '?']);
const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
const SID_PATTERN = /^S-1-\d+(?:-\d+)*$/;
const ACL_PATH_ENV = 'COMPANION_ACL_PATH';
const ACL_BATCH_ENV = 'COMPANION_ACL_PATHS';
const ACL_SID_ENV = 'COMPANION_ACL_SID';
const RETRY_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAY_MS = 100;
const MAX_MARKER_BYTES = 4096;

function pathError(message) {
    const error = new Error(message);
    error.code = PATH_ERROR_CODE;
    return error;
}

function lowerSlashes(value) {
    return String(value).replace(/\\/g, '/').toLowerCase();
}

function isEqualOrInside(candidate, base) {
    const a = lowerSlashes(candidate);
    const b = lowerSlashes(base);
    return a === b || a.startsWith(`${b}/`);
}

function toBackslashes(value) {
    return String(value).replace(/\//g, '\\');
}

/**
 * Validate a path that will be handed to a Java agent argument or used as an
 * install location. The official launcher passes quotes literally and the
 * helper splits its agent options on ',' and '=', so only plain ASCII drive
 * paths without spaces or shell and option separators are accepted.
 * @param {unknown} p
 * @param {string} [label]
 * @returns {string} Absolute path with forward slashes and no trailing slash.
 * @throws {Error} code EHELPER_PATH on any violation.
 */
export function assertSafeAgentPath(p, label = 'path') {
    if (typeof p !== 'string' || p === '') {
        throw pathError(`${label} must be a non-empty string.`);
    }
    if (p.length > MAX_AGENT_PATH_LENGTH) {
        throw pathError(`${label} is longer than ${MAX_AGENT_PATH_LENGTH} characters.`);
    }
    for (const char of p) {
        const code = char.codePointAt(0);
        if (code <= 0x20 || code >= 0x7f) {
            throw pathError(`${label} must contain only printable ASCII characters without spaces.`);
        }
        if (FORBIDDEN_PATH_CHARS.has(char)) {
            throw pathError(`${label} must not contain the character ${char}.`);
        }
    }
    const forward = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
    if (!/^[A-Za-z]:\//.test(forward)) {
        throw pathError(`${label} must be an absolute drive path such as C:/folder.`);
    }
    const trimmed = forward.length > 3 ? forward.replace(/\/+$/, '') : forward;
    const segments = trimmed.slice(3).split('/').filter((segment) => segment !== '');
    for (const segment of segments) {
        if (segment === '.' || segment === '..') {
            throw pathError(`${label} must not contain "." or ".." segments.`);
        }
        if (segment.includes(':') || segment.endsWith('.')) {
            throw pathError(`${label} has a segment Windows would reinterpret (${segment}).`);
        }
    }
    return trimmed;
}

// Case-insensitive environment lookup (Windows names are case-insensitive, a
// plain object is not). Same behavior as getEnvValue in scripts/e2e/lib/e2e-config.js,
// reimplemented here because src/core must not import scripts/.
function getEnvValue(env, name) {
    if (!env || typeof env !== 'object') {
        return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(env, name) && typeof env[name] === 'string') {
        return env[name];
    }
    const wanted = name.toLowerCase();
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === wanted && typeof env[key] === 'string') {
            return env[key];
        }
    }
    return undefined;
}

// Windows 8.3 short names (COMPAN~1) can alias the real root, and a string
// compare cannot see that. Overrides must therefore not contain such a segment;
// ensureInstallRoot and ensureSubdir additionally compare resolved real paths.
const SHORT_NAME_SEGMENT = /~\d/;

function assertNotRealRoot(candidate, label) {
    if (isEqualOrInside(candidate, DEFAULT_INSTALL_ROOT)) {
        throw pathError(`${label} must not be ${DEFAULT_INSTALL_ROOT} or a folder inside it.`);
    }
    if (candidate.split('/').some((segment) => SHORT_NAME_SEGMENT.test(segment))) {
        throw pathError(`${label} must not contain a Windows short (8.3) folder name such as NAME~1.`);
    }
}

/**
 * Pick the install root. COMPANION_HELPER_ROOT is honored only in test or e2e
 * mode; anywhere else the fixed default is used.
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env]
 * @param {{ test?: boolean, e2e?: boolean }} [options.mode]
 * @returns {string}
 * @throws {Error} code EHELPER_PATH when the override is unsafe or inside the real root.
 */
export function resolveInstallRoot({ env = process.env, mode = {} } = {}) {
    if (!mode || (!mode.test && !mode.e2e)) {
        return DEFAULT_INSTALL_ROOT;
    }
    const override = getEnvValue(env, 'COMPANION_HELPER_ROOT');
    if (override === undefined || override === '') {
        return DEFAULT_INSTALL_ROOT;
    }
    const safe = assertSafeAgentPath(override, 'COMPANION_HELPER_ROOT');
    assertNotRealRoot(safe, 'COMPANION_HELPER_ROOT');
    return safe;
}

/**
 * Pick the session folder. COMPANION_SESSIONS_DIR is honored only in e2e mode.
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env]
 * @param {{ test?: boolean, e2e?: boolean }} [options.mode]
 * @param {string} [options.root]
 * @returns {string}
 * @throws {Error} code EHELPER_PATH when the override is unsafe or inside the real root.
 */
export function resolveSessionsDir({ env = process.env, mode = {}, root = DEFAULT_INSTALL_ROOT } = {}) {
    if (mode && mode.e2e) {
        const override = getEnvValue(env, 'COMPANION_SESSIONS_DIR');
        if (override !== undefined && override !== '') {
            const safe = assertSafeAgentPath(override, 'COMPANION_SESSIONS_DIR');
            assertNotRealRoot(safe, 'COMPANION_SESSIONS_DIR');
            return safe;
        }
    }
    return `${assertSafeAgentPath(root, 'root')}/sessions`;
}

/**
 * All install locations for one helper version.
 * @param {object} options
 * @param {string} options.root
 * @param {{ agentVersion: string }} options.lock
 * @param {string} [options.sessionsDir] Replaces <root>/sessions (e2e only; see resolveSessionsDir).
 * @returns {Readonly<{ root: string, markerPath: string, helperDir: string, versionDir: string, jarPath: string, sessionsDir: string }>}
 * @throws {Error} code EHELPER_PATH when a path is unsafe.
 */
export function helperPaths({ root, lock, sessionsDir } = {}) {
    const safeRoot = assertSafeAgentPath(root, 'root');
    if (!lock || typeof lock.agentVersion !== 'string' || !AGENT_VERSION_PATTERN.test(lock.agentVersion)) {
        throw pathError('lock.agentVersion must look like 1.2.3.');
    }
    const helperDir = `${safeRoot}/helper`;
    const versionDir = `${helperDir}/${lock.agentVersion}`;
    return Object.freeze({
        root: safeRoot,
        markerPath: `${safeRoot}/${MARKER_FILE}`,
        helperDir,
        versionDir,
        jarPath: assertSafeAgentPath(`${versionDir}/${HELPER_JAR_NAME}`, 'jarPath'),
        sessionsDir: sessionsDir === undefined
            ? `${safeRoot}/sessions`
            : assertSafeAgentPath(sessionsDir, 'sessionsDir')
    });
}

// ---------------------------------------------------------------------------
// Windows ACL tool
// ---------------------------------------------------------------------------

// The folder path reaches this script only through the child environment
// variable COMPANION_ACL_PATH; it is never interpolated into the command text.
// The script uses single quotes only, so the argument needs no escaping.
const ACL_ITEM_SCRIPT = [
    '$item = Get-Item -LiteralPath $p -Force;',
    '$reparse = (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0);'
].join(' ');
const ACL_READ_SCRIPT = [
    '$acl = Get-Acl -LiteralPath $p;',
    '$owner = $null;',
    'try { $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value } catch { $owner = $null };',
    '$access = @();',
    'foreach ($rule in $acl.Access) {',
    '$sid = $null;',
    'try { $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $sid = $null };',
    '$access += [pscustomobject]@{ sid = $sid; rights = [int64]$rule.FileSystemRights; type = [string]$rule.AccessControlType; inherited = [bool]$rule.IsInherited }',
    '};',
    '$result = [pscustomobject]@{ owner = $owner; isReparse = $reparse; access = $access };'
].join(' ');
const ACL_SCRIPT = [
    '$ErrorActionPreference = \'Stop\';',
    `$p = $env:${ACL_PATH_ENV};`,
    ACL_ITEM_SCRIPT, ACL_READ_SCRIPT,
    'ConvertTo-Json -InputObject $result -Depth 5 -Compress'
].join(' ');
const ACL_BATCH_SCRIPT = [
    '$ErrorActionPreference = \'Stop\';',
    `$targets = ConvertFrom-Json -InputObject $env:${ACL_BATCH_ENV};`,
    '$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value;',
    '$entries = @(); $index = 0;',
    'foreach ($p in $targets) {',
    ACL_ITEM_SCRIPT,
    'if ($reparse) { throw \'ACL target is a reparse point.\'; };',
    ACL_READ_SCRIPT,
    '$entries += [pscustomobject]@{ index = $index; acl = $result }; $index += 1;',
    '};',
    'ConvertTo-Json -InputObject ([pscustomobject]@{ sid = $currentSid; entries = $entries }) -Depth 7 -Compress'
].join(' ');

// Creates a folder that is born with its final security descriptor, so it never exists with an
// inherited ACL. The descriptor is protected (no inheritance from the parent), names the current user
// as owner, and holds Allow FullControl (OI)(CI) for the current user, SYSTEM and Administrators only.
// CreateDirectory(path, security) passes the descriptor to the CreateDirectory call itself, so there is
// no moment between "folder exists" and "folder is locked". It returns an EXISTING folder without an
// error, so the script answers { created: false } when something is already at the path and never
// calls it then; the caller treats that as a refusal. Both the path and the SID reach the script only
// through child environment variables; the script uses single quotes only.
const CREATE_LOCKED_SCRIPT = [
    '$ErrorActionPreference = \'Stop\';',
    `$p = $env:${ACL_PATH_ENV};`,
    `$sid = $env:${ACL_SID_ENV};`,
    '$created = $false;',
    'if (-not ([System.IO.Directory]::Exists($p) -or [System.IO.File]::Exists($p))) {',
    '$me = New-Object System.Security.Principal.SecurityIdentifier($sid);',
    '$sec = New-Object System.Security.AccessControl.DirectorySecurity;',
    '$sec.SetAccessRuleProtection($true, $false);',
    '$sec.SetOwner($me);',
    `foreach ($s in @($sid, '${SYSTEM_SID}', '${ADMINISTRATORS_SID}')) {`,
    '$id = New-Object System.Security.Principal.SecurityIdentifier($s);',
    '$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($id, [System.Security.AccessControl.FileSystemRights]::FullControl, ([System.Security.AccessControl.InheritanceFlags]\'ContainerInherit,ObjectInherit\'), [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow);',
    '$sec.AddAccessRule($rule) | Out-Null',
    '};',
    '[System.IO.Directory]::CreateDirectory($p, $sec) | Out-Null;',
    '$created = $true',
    '};',
    'ConvertTo-Json -InputObject ([pscustomobject]@{ created = $created }) -Compress'
].join(' ');

function parseCreatedJson(text) {
    const cleaned = String(text ?? '').replace(/^\uFEFF/, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.created !== 'boolean') {
        throw new Error('the folder creation script gave no usable answer.');
    }
    return { created: parsed.created };
}

// FileSystemRights as a whole number (a numeric string is fine). Anything else is a broken answer,
// not "no rights": it must not turn into 0, which would read as "no write right".
function parseRights(value) {
    const n = typeof value === 'number'
        ? value
        : (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value) ? Number(value) : Number.NaN);
    if (!Number.isSafeInteger(n)) {
        throw new Error('the ACL answer has an entry whose rights are not a number.');
    }
    return n;
}

function parseAcl(parsed) {
    if (!parsed || typeof parsed !== 'object') {
        throw new Error('ACL output is not an object.');
    }
    // A result without an access list is a partial answer, not an empty ACL: it stays null here and
    // readTrustedAcl refuses it. PowerShell may unroll a one-element list into a plain object.
    let access = parsed.access;
    if (access !== null && access !== undefined && !Array.isArray(access)) {
        access = [access];
    }
    if (access === undefined) {
        access = null;
    }
    return {
        owner: typeof parsed.owner === 'string' ? parsed.owner.toUpperCase() : null,
        isReparse: parsed.isReparse === true,
        access: access === null
            ? null
            : access.map((ace) => ({
                sid: typeof ace?.sid === 'string' ? ace.sid.toUpperCase() : null,
                rights: parseRights(ace?.rights),
                type: ace?.type === 'Deny' ? 'Deny' : 'Allow',
                inherited: ace?.inherited === true
            }))
    };
}

function parseAclJson(text) {
    return JSON.parse(String(text ?? '').replace(/^\uFEFF/, '').trim());
}

function aclBatchSnapshot(text, targets) {
    const parsed = parseAclJson(text);
    const validSid = sid => typeof sid === 'string' && SID_PATTERN.test(sid.toUpperCase());
    if (!validSid(parsed?.sid) || !Array.isArray(parsed.entries) || parsed.entries.length !== targets.length) {
        throw new Error('Invalid ACL batch result.');
    }
    const entries = new Map(parsed.entries.map((entry, index) => {
        const acl = entry?.acl;
        if (entry?.index !== index || !validSid(acl?.owner) || typeof acl.isReparse !== 'boolean' || !Array.isArray(acl.access)
            || acl.access.some(rule => !rule || (rule.sid !== null && !validSid(rule.sid)) || typeof rule.inherited !== 'boolean'
                || !['Allow', 'Deny'].includes(rule.type))) throw new Error('Invalid ACL batch entry.');
        return [targets[index].toLowerCase(), parseAcl(acl)];
    }));
    return {
        currentUserSid: () => parsed.sid.toUpperCase(),
        readAcl(file) {
            const acl = entries.get(toBackslashes(file).toLowerCase());
            if (!acl) throw new Error('ACL target was not verified in this batch.');
            return acl;
        }
    };
}

/**
 * Windows ACL helper built on whoami.exe and Windows PowerShell
 * (absolute System32 paths, argument arrays, shell:false, minimal environment).
 * @param {object} [options]
 * @param {Function} [options.spawnImpl] child_process.spawn replacement for tests.
 * @param {string} [options.systemRoot]
 * @param {number} [options.timeoutMs]
 * @returns {{ currentUserSid: () => Promise<string>, createLockedFolder: (dir: string, sid: string) => Promise<{ created: boolean }>, readAcl: (dir: string) => Promise<{ owner: string|null, isReparse: boolean, access: Array<{ sid: string|null, rights: number, type: string, inherited: boolean }>|null }>, readAclBatch: (paths: string[]) => Promise<{currentUserSid: Function, readAcl: Function}> }}
 */
// One PowerShell permission read took 8.6-11.5 s on the owner's PC at 100% CPU (2026-11-12), and the
// Helper check before an invite then failed at 15 s. 30 s keeps a busy PC from refusing the invite.
export const ACL_TIMEOUT_MS = 30000;

export function createWindowsAclTool({ spawnImpl = spawn, systemRoot = process.env.SystemRoot, timeoutMs = ACL_TIMEOUT_MS } = {}) {
    const root = systemRoot || process.env.SystemRoot || 'C:\\Windows';
    // runCapture spawns with fixed options, so the child environment is set by
    // wrapping the spawn function. Nothing from the user environment is passed.
    const run = (exe, args, extraEnv = {}) => {
        const env = { SystemRoot: root, ...extraEnv };
        return runCapture(exe, args, {
            timeoutMs,
            spawnImpl: (file, argv, spawnOptions) => spawnImpl(file, argv, { ...spawnOptions, env })
        }).catch(error => {
            // Translate only runCapture's fixed timeout result, never child stderr.
            if (error?.message === `${path.basename(exe)} timed out after ${timeoutMs} ms`) error.code = 'EACLTIMEOUT';
            throw error;
        });
    };

    return {
        async currentUserSid() {
            const output = await run(systemTool(root, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
            const fields = [...String(output).matchAll(/"([^"]*)"/g)].map((match) => match[1]);
            const last = (fields.length > 0 ? fields[fields.length - 1] : String(output).trim().split(',').pop() ?? '').trim();
            if (!SID_PATTERN.test(last)) {
                throw new Error('whoami.exe did not return a SID.');
            }
            return last;
        },

        // Creates dir with the locked descriptor already on it (see CREATE_LOCKED_SCRIPT). Resolves
        // { created: false } when something already exists at dir; it never changes an existing folder.
        // A third argument ({ fsImpl }) is passed by the callers for fake tools in tests and ignored here.
        async createLockedFolder(dir, sid) {
            if (typeof sid !== 'string' || !SID_PATTERN.test(sid)) {
                throw new Error('createLockedFolder needs a valid SID.');
            }
            const output = await run(
                systemTool(root, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
                ['-NoProfile', '-NonInteractive', '-Command', CREATE_LOCKED_SCRIPT],
                { [ACL_PATH_ENV]: toBackslashes(dir), [ACL_SID_ENV]: sid }
            );
            return parseCreatedJson(output);
        },

        async readAcl(dir) {
            const output = await run(
                systemTool(root, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
                ['-NoProfile', '-NonInteractive', '-Command', ACL_SCRIPT],
                { [ACL_PATH_ENV]: toBackslashes(dir) }
            );
            return parseAcl(parseAclJson(output));
        },

        async readAclBatch(paths) {
            if (!Array.isArray(paths) || paths.length < 1 || paths.length > 5
                || paths.some(file => typeof file !== 'string' || !path.win32.isAbsolute(file) || [...file].some(char => char.charCodeAt(0) < 32))) {
                throw new Error('Invalid ACL batch targets.');
            }
            const targets = paths.map(toBackslashes);
            if (new Set(targets.map(file => file.toLowerCase())).size !== targets.length) throw new Error('Duplicate ACL batch targets.');
            const output = await run(
                systemTool(root, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
                ['-NoProfile', '-NonInteractive', '-Command', ACL_BATCH_SCRIPT],
                { [ACL_BATCH_ENV]: JSON.stringify(targets) }
            );
            return aclBatchSnapshot(output, targets);
        }
    };
}

// ---------------------------------------------------------------------------
// Folder checks
// ---------------------------------------------------------------------------

function failure(code, message) {
    return { ok: false, code, message };
}

function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}

export const ACL_BUSY_MESSAGE = 'Your PC was busy, so Aro couldn’t check its Helper in time. Try again, or restart Aro.';

function refusalMessage(dir, code) {
    switch (code) {
        case 'reparse':
            return `${dir} is a link or junction. Remove it, then restart Aro.`;
        case 'acl-unreadable':
            return `Could not read the permissions of ${dir}. Remove the folder, then restart Aro.`;
        case 'not-directory':
            return `${dir} exists but is not a folder. Remove it, then restart Aro.`;
        case 'not-file':
            return `${dir} exists but is not a regular file. Remove it, then restart Aro.`;
        case 'bad-owner':
            return `${dir} is owned by another account, or its owner could not be read. Only you, SYSTEM and Administrators may own it. Remove it, then restart Aro.`;
        default:
            return `${dir} already exists but was not created by Aro, or other users can change it. Remove the folder, then restart Aro.`;
    }
}

function normalizedRealPath(value) {
    return lowerSlashes(value).replace(/^\/\/\?\//, '').replace(/\/+$/, '');
}

function realpathOf(fsImpl, target) {
    const native = fsImpl.realpathSync && fsImpl.realpathSync.native;
    return (native ?? fsImpl.realpathSync)(target);
}

// Resolve the deepest existing ancestor of target, then append the missing tail.
function resolveThroughAncestors(fsImpl, target) {
    const tail = [];
    let current = target;
    for (;;) {
        try {
            const resolved = normalizedRealPath(realpathOf(fsImpl, current));
            return [resolved, ...tail].join('/');
        } catch (error) {
            const parent = path.dirname(current);
            if (!error || error.code !== 'ENOENT' || parent === current) {
                throw error;
            }
            tail.unshift(path.basename(current).toLowerCase());
            current = parent;
        }
    }
}

/**
 * True when target is not the real install root (or inside it) by name, but
 * resolves into it through an 8.3 alias, a junction or a symlink in any
 * ancestor. Used to keep test and e2e roots away from the real folder.
 */
function aliasesRealRoot(fsImpl, target) {
    if (isEqualOrInside(target, DEFAULT_INSTALL_ROOT)) {
        return false;
    }
    const real = normalizedRealPath(resolveThroughAncestors(fsImpl, DEFAULT_INSTALL_ROOT));
    const resolved = resolveThroughAncestors(fsImpl, target);
    // A resolved path that is not a drive path (a UNC target, for example) cannot be compared with the
    // real root, and it may be the real root behind another name: refuse instead of waving it through.
    for (const value of [real, resolved]) {
        if (!/^[a-z]:(\/|$)/.test(value)) {
            throw new Error(`The resolved path ${value} is not a drive path, so it cannot be verified.`);
        }
    }
    return resolved === real || resolved.startsWith(`${real}/`);
}

function aliasRefusal(fsImpl, dir) {
    try {
        if (aliasesRealRoot(fsImpl, dir)) {
            return failure('reparse', `${dir} resolves into ${DEFAULT_INSTALL_ROOT} through a short name, link or junction. Use a different folder.`);
        }
    } catch (error) {
        return failure('acl-unreadable', `Could not resolve ${dir}: ${errorText(error)}`);
    }
    return null;
}

function hasWriteRight(rights) {
    const n = typeof rights === 'string' && rights.trim() !== '' ? Number(rights) : rights;
    // Rights that are not a whole number are unknown, so they count as every right (fail closed).
    if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
        return true;
    }
    return (n & WRITE_RIGHTS_MASK) !== 0;
}

// Reads the ACL of target and the trusted principals: the current user, SYSTEM
// and Administrators. Fails closed: an ACL tool that cannot name the current
// user, or an unusable answer, is "acl-unreadable".
async function readTrustedAcl(target, aclTool) {
    try {
        const acl = await aclTool.readAcl(target);
        if (!acl || typeof acl !== 'object') {
            throw new Error('the ACL tool returned no usable result');
        }
        // A partial answer (no access list) is not an empty ACL: nothing can be concluded from it.
        if (!Array.isArray(acl.access)) {
            throw new Error('the ACL tool returned no access list');
        }
        if (typeof aclTool.currentUserSid !== 'function') {
            throw new Error('the ACL tool cannot tell who the current user is');
        }
        const me = String(await aclTool.currentUserSid()).toUpperCase();
        if (!SID_PATTERN.test(me)) {
            throw new Error('the current user SID is not valid');
        }
        return { acl, trusted: new Set([SYSTEM_SID, ADMINISTRATORS_SID, me]) };
    } catch (error) {
        // A timeout says the PC was busy, not that the folder is wrong: removing it would not help.
        if (error?.code === 'EACLTIMEOUT') return { problem: { ...failure('acl-unreadable', ACL_BUSY_MESSAGE), busy: true } };
        return { problem: failure('acl-unreadable', `${refusalMessage(target, 'acl-unreadable')} (${errorText(error)})`) };
    }
}

// The one ACL policy for the root, everything below it and the jar:
//   1. not a reparse point,
//   2. the owner is the current user, SYSTEM or Administrators (a null owner is refused),
//      because the owner keeps an implicit WRITE_DAC and could re-open the folder later,
//   3. an allowlist: only those three principals may hold a write right (Allow ACEs;
//      Deny entries are ignored). Any other SID, a group like SERVICE or BATCH, or a SID
//      that cannot be resolved, is refused,
//   4. unless allowInherited, every ACE is explicit (the root is locked with /inheritance:r).
function judgeAcl(target, acl, trusted, allowInherited) {
    if (acl.isReparse) {
        return failure('reparse', refusalMessage(target, 'reparse'));
    }
    const owner = typeof acl.owner === 'string' ? acl.owner.toUpperCase() : '';
    if (owner === '' || !trusted.has(owner)) {
        return failure('bad-owner', refusalMessage(target, 'bad-owner'));
    }
    const access = acl.access;
    for (const ace of access) {
        if (ace.type !== 'Allow' || !hasWriteRight(ace.rights)) {
            continue;
        }
        const sid = typeof ace.sid === 'string' ? ace.sid.toUpperCase() : '';
        if (!trusted.has(sid)) {
            return failure('broad-write', refusalMessage(target, 'broad-write'));
        }
    }
    if (!allowInherited && access.some((ace) => ace.inherited === true)) {
        return failure('inherited', refusalMessage(target, 'inherited'));
    }
    return null;
}

/**
 * Read-only check of one folder: it must exist, be a real directory (no
 * symlink, junction or 8.3/redirected parent), be owned by the current user,
 * SYSTEM or Administrators, and give a write right to no principal other than
 * those three (an allowlist). Without allowInherited every ACE must also be
 * explicit (the locked root); folders below the root inherit from it and pass
 * allowInherited: true. Never modifies anything.
 * @param {object} options
 * @param {string} options.dir
 * @param {{ readAcl: Function, currentUserSid: Function }} options.aclTool
 * @param {object} [options.fsImpl]
 * @param {boolean} [options.allowInherited]
 * @returns {Promise<{ ok: true } | { ok: false, code: string, message: string }>}
 */
export async function checkFolderSafety({ dir, aclTool, fsImpl = fs, allowInherited = false } = {}) {
    let stat;
    try {
        stat = fsImpl.lstatSync(dir);
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            return failure('missing', `${dir} does not exist.`);
        }
        return failure('acl-unreadable', `Could not inspect ${dir}: ${errorText(error)}`);
    }
    if (stat.isSymbolicLink()) {
        return failure('reparse', refusalMessage(dir, 'reparse'));
    }
    if (!stat.isDirectory()) {
        return failure('not-directory', refusalMessage(dir, 'not-directory'));
    }

    // A real directory whose parent path goes through a junction, a symlink or
    // an 8.3 alias resolves to a different place than parent + name.
    try {
        const resolved = normalizedRealPath(realpathOf(fsImpl, dir));
        const parentResolved = normalizedRealPath(realpathOf(fsImpl, path.dirname(dir)));
        const expected = `${parentResolved}/${path.basename(dir).toLowerCase()}`;
        if (resolved !== expected) {
            return failure('reparse', refusalMessage(dir, 'reparse'));
        }
    } catch (error) {
        return failure('acl-unreadable', `Could not resolve ${dir}: ${errorText(error)}`);
    }

    const read = await readTrustedAcl(dir, aclTool);
    if (read.problem) {
        return read.problem;
    }
    return judgeAcl(dir, read.acl, read.trusted, allowInherited) ?? { ok: true };
}

/**
 * Read-only check of the installed jar (or any file below the locked root): a
 * regular file (no symlink), owned by the current user, SYSTEM or
 * Administrators, with no write right for anyone else. ACEs inherited from the
 * locked folder are fine. Never modifies anything.
 * @param {object} options
 * @param {string} options.file
 * @param {{ readAcl: Function, currentUserSid: Function }} options.aclTool
 * @param {object} [options.fsImpl]
 * @returns {Promise<{ ok: true } | { ok: false, code: string, message: string }>}
 */
export async function checkFileSafety({ file, aclTool, fsImpl = fs } = {}) {
    let stat;
    try {
        stat = fsImpl.lstatSync(file);
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            return failure('missing', `${file} does not exist.`);
        }
        return failure('acl-unreadable', `Could not inspect ${file}: ${errorText(error)}`);
    }
    if (stat.isSymbolicLink()) {
        return failure('reparse', refusalMessage(file, 'reparse'));
    }
    if (!stat.isFile()) {
        return failure('not-file', refusalMessage(file, 'not-file'));
    }
    const read = await readTrustedAcl(file, aclTool);
    if (read.problem) {
        return read.problem;
    }
    return judgeAcl(file, read.acl, read.trusted, true) ?? { ok: true };
}

// ---------------------------------------------------------------------------
// Root, subfolders and jar install
// ---------------------------------------------------------------------------

function lstatOrNull(fsImpl, target) {
    try {
        return fsImpl.lstatSync(target);
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}

function isOurMarker(fsImpl, markerPath) {
    try {
        const stat = fsImpl.lstatSync(markerPath);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_MARKER_BYTES) {
            return false;
        }
        const parsed = JSON.parse(fsImpl.readFileSync(markerPath, 'utf8'));
        return Boolean(parsed) && parsed.schemaVersion === 1 && parsed.createdBy === MARKER_CREATED_BY;
    } catch {
        return false;
    }
}

const FULL_CONTROL_BITS = 0x1F01FF;

/**
 * True only for a folder that is provably the one this app created: a real directory (no link),
 * owned by exactly sid (not SYSTEM, not Administrators), with exactly the three explicit Allow
 * entries of the locked descriptor (sid, SYSTEM, Administrators; full control, none inherited).
 * It is the gate for removing a folder after a failed first install: a folder that fails it was
 * made by someone else (or cannot be read) and is never touched. Never throws.
 * @param {object} options
 * @param {string} options.dir
 * @param {string} options.sid The current user's SID.
 * @param {{ readAcl: Function }} options.aclTool
 * @param {object} [options.fsImpl]
 * @returns {Promise<boolean>}
 */
export async function isProvablyOurFolder({ dir, sid, aclTool, fsImpl = fs } = {}) {
    try {
        const me = String(sid).toUpperCase();
        if (!SID_PATTERN.test(me) || !aclTool || typeof aclTool.readAcl !== 'function') {
            return false;
        }
        const stat = fsImpl.lstatSync(dir);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            return false;
        }
        const acl = await aclTool.readAcl(dir);
        if (!acl || acl.isReparse !== false || String(acl.owner).toUpperCase() !== me || !Array.isArray(acl.access) || acl.access.length !== 3) {
            return false;
        }
        const seen = new Set();
        for (const ace of acl.access) {
            const entrySid = typeof ace?.sid === 'string' ? ace.sid.toUpperCase() : '';
            const rights = Number(ace?.rights);
            if (ace?.type !== 'Allow' || ace.inherited !== false || !Number.isSafeInteger(rights)
                || (rights & FULL_CONTROL_BITS) !== FULL_CONTROL_BITS || seen.has(entrySid)) {
                return false;
            }
            seen.add(entrySid);
        }
        return seen.size === 3 && seen.has(me) && seen.has(SYSTEM_SID) && seen.has(ADMINISTRATORS_SID);
    } catch {
        return false;
    }
}

// Undo a failed first install. The marker is removed only when this call wrote it, and
// the folder only with rmdir, which fails when anything is in it: content this app did
// not create (a file or folder another account put there) is never deleted. The caller has
// already proven (isProvablyOurFolder) that the folder is the one it created.
function removeFreshRoot(fsImpl, root, markerPath, markerIsOurs) {
    if (markerIsOurs) {
        try {
            fsImpl.rmSync(markerPath, { force: true });
        } catch {
            // Best effort; the folder is only removed when it is empty.
        }
    }
    try {
        fsImpl.rmdirSync(root);
    } catch {
        // Best effort: never remove anything but the empty folder created here.
    }
}

/**
 * Create the install root once, or accept an existing one that is provably ours.
 * A new root is created ATOMICALLY with its locked security descriptor
 * (aclTool.createLockedFolder: protected DACL, owner = the current user, Allow FullControl for the
 * current user, SYSTEM and Administrators only), so it never exists with the broad ACL that
 * C:/Users/Public would hand down to a plain mkdir. A handle another account opened in that window
 * would keep its DELETE/WRITE right after a later lock, because access is checked at open. Nothing
 * here calls mkdir for a folder below C:/Users/Public. The new root is then re-read (owner,
 * allowlist, explicit entries only), required to be empty and only then marked. An existing root is
 * checked only (owner, allowlist, marker): it is never repaired, re-ACLed or deleted, and a folder
 * that appears while the new root is being created is refused, never adopted. Content this app did
 * not create is never deleted.
 * @param {object} options
 * @param {string} options.root
 * @param {object} options.aclTool Needs currentUserSid, createLockedFolder and readAcl.
 * @param {boolean} [options.existingOnly] Only verify an existing root.
 * @param {object} [options.fsImpl]
 * @param {() => (number|Date)} [options.now]
 * @returns {Promise<{ ok: true, created: boolean } | { ok: false, code: string, message: string }>}
 */
export async function ensureInstallRoot({ root, aclTool, fsImpl = fs, now = () => Date.now(), existingOnly = false } = {}) {
    const markerPath = `${root}/${MARKER_FILE}`;

    const checkExisting = async () => {
        const safety = await checkFolderSafety({ dir: root, aclTool, fsImpl });
        // A busy PC timed out the permission read: say so, never "Remove the folder".
        if (safety.busy) {
            return safety;
        }
        if (!safety.ok && ['missing', 'not-directory', 'reparse', 'acl-unreadable'].includes(safety.code)) {
            return failure(safety.code, refusalMessage(root, safety.code));
        }
        if (!isOurMarker(fsImpl, markerPath)) {
            return failure('not-ours', refusalMessage(root, 'not-ours'));
        }
        if (!safety.ok) {
            return failure(safety.code, refusalMessage(root, safety.code));
        }
        return { ok: true, created: false };
    };

    const aliased = aliasRefusal(fsImpl, root);
    if (aliased) {
        return aliased;
    }

    let existing;
    try {
        existing = lstatOrNull(fsImpl, root);
    } catch (error) {
        return failure('acl-unreadable', `Could not inspect ${root}: ${errorText(error)}`);
    }
    if (existing) {
        return checkExisting();
    }
    if (existingOnly) return failure('missing', `${root} does not exist.`);

    try {
        const parent = lstatOrNull(fsImpl, path.dirname(root));
        if (!parent || parent.isSymbolicLink() || !parent.isDirectory()) {
            return failure('parent-missing', `${path.dirname(root).replace(/\\/g, '/')} is not an existing folder, so ${root} cannot be created.`);
        }
    } catch (error) {
        return failure('mkdir-failed', `Could not create ${root}: ${errorText(error)}`);
    }
    if (!aclTool || typeof aclTool.createLockedFolder !== 'function' || typeof aclTool.currentUserSid !== 'function') {
        return failure('harden-failed', `Could not secure ${root}: the ACL tool cannot create a locked folder, so no folder was created.`);
    }

    // Anything is removed again only when the folder is PROVABLY the one we created: owned by the
    // current user and holding exactly our three-entry protected descriptor (isProvablyOurFolder).
    // A folder that fails the proof, whatever the reason, is never touched.
    let sid = null;
    const removeIfOurs = async (markerIsOurs) => {
        if (sid !== null && await isProvablyOurFolder({ dir: root, sid, aclTool, fsImpl })) {
            removeFreshRoot(fsImpl, root, markerPath, markerIsOurs);
        }
    };

    let created;
    try {
        sid = await aclTool.currentUserSid();
        created = await aclTool.createLockedFolder(root, sid, { fsImpl });
    } catch (error) {
        // The creation call threw, so the folder may or may not exist now.
        await removeIfOurs(false);
        return failure('mkdir-failed', `Could not create ${root}: ${errorText(error)}`);
    }
    if (!created || created.created !== true) {
        // CreateDirectory hands back an existing folder without an error. This one is not ours:
        // it appeared between the check above and the creation. It is not adopted and not touched,
        // and it counts as untrusted: the launcher must not keep pointing at this path.
        return failure('raced-foreign', `Could not secure ${root}: a folder appeared there while it was being created, so it was left alone. Check it, remove it, then restart Aro.`);
    }

    // After a creation that reported success, a folder that fails its check is not the one we made
    // (another account won the race, or something was put into it): untrusted, and left alone unless
    // it passes the proof of being ours. Only an unreadable ACL stays a plain hardening failure.
    let markerIsOurs = false;
    let code = 'harden-failed';
    try {
        const safety = await checkFolderSafety({ dir: root, aclTool, fsImpl });
        if (!safety.ok) {
            code = safety.code === 'acl-unreadable' || safety.code === 'missing' ? 'harden-failed' : 'raced-foreign';
            throw new Error(`the new folder failed its check (${safety.code})`);
        }
        // Belt and braces: the folder was born locked, so nothing can have been created in it. A new
        // root must still be empty; otherwise it is not used and nothing is deleted.
        const found = fsImpl.readdirSync(root).length;
        if (found !== 0) {
            code = 'raced-foreign';
            throw new Error(`the new folder was not empty right after it was created (${found} item(s) appeared in it), so it was left alone. Check it, remove it, then restart Aro`);
        }
        const createdAt = new Date(now()).toISOString();
        const marker = { schemaVersion: 1, createdBy: MARKER_CREATED_BY, createdAt };
        markerIsOurs = true;
        code = 'harden-failed';
        fsImpl.writeFileSync(markerPath, `${JSON.stringify(marker, null, 2)}\n`, { flag: 'wx' });
    } catch (error) {
        if (error && error.code === 'EEXIST') {
            // A file named like the marker is already there: someone else put it into the new folder.
            markerIsOurs = false;
            code = 'raced-foreign';
        }
        await removeIfOurs(markerIsOurs);
        return failure(code, `Could not secure ${root}: ${errorText(error)}`);
    }
    return { ok: true, created: true };
}

/**
 * Create a subfolder below the locked root (it inherits the locked ACL), or
 * accept an existing one. Either way the folder must be a real folder owned by
 * the current user, SYSTEM or Administrators, and only those three principals
 * may hold a write right (inherited ACEs from the locked root are fine). An
 * existing folder is never repaired.
 * @param {object} options
 * @param {string} options.dir
 * @param {object} options.aclTool
 * @param {boolean} [options.existingOnly] Only verify an existing directory.
 * @param {object} [options.fsImpl]
 * @returns {Promise<{ ok: true, created: boolean } | { ok: false, code: string, message: string }>}
 */
export async function ensureSubdir({ dir, aclTool, fsImpl = fs, existingOnly = false } = {}) {
    const aliased = aliasRefusal(fsImpl, dir);
    if (aliased) {
        return aliased;
    }
    let existing;
    try {
        existing = lstatOrNull(fsImpl, dir);
    } catch (error) {
        return failure('acl-unreadable', `Could not inspect ${dir}: ${errorText(error)}`);
    }
    let created = false;
    if (!existing) {
        if (existingOnly) return failure('missing', `${dir} does not exist.`);
        try {
            fsImpl.mkdirSync(dir);
            created = true;
        } catch (error) {
            if (!error || error.code !== 'EEXIST') {
                return failure('mkdir-failed', `Could not create ${dir}: ${errorText(error)}`);
            }
        }
    }
    const safety = await checkFolderSafety({ dir, aclTool, fsImpl, allowInherited: true });
    if (safety.busy) {
        return safety;
    }
    if (!safety.ok) {
        return failure(safety.code, refusalMessage(dir, safety.code));
    }
    return { ok: true, created };
}

function defaultSleep(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

async function renameWithRetry(fsImpl, from, to, sleep) {
    for (let attempt = 0; ; attempt += 1) {
        try {
            fsImpl.renameSync(from, to);
            return;
        } catch (error) {
            if (!error || !RETRY_RENAME_CODES.has(error.code) || attempt >= RENAME_RETRIES) {
                throw error;
            }
            await sleep(RENAME_RETRY_DELAY_MS);
        }
    }
}

// Size first (cheap), then sha256. Returns null when the file matches the lock,
// otherwise a short reason.
async function mismatchReason(fsImpl, hashFile, filePath, lock) {
    let stat;
    try {
        stat = fsImpl.lstatSync(filePath);
    } catch (error) {
        return error && error.code === 'ENOENT' ? 'missing' : `unreadable (${errorText(error)})`;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
        return 'not a regular file';
    }
    if (stat.size !== lock.size) {
        return `size ${stat.size} differs from the lock (${lock.size})`;
    }
    let digest;
    try {
        digest = await hashFile(filePath, 'sha256');
    } catch (error) {
        return `unreadable (${errorText(error)})`;
    }
    return digest === lock.sha256 ? null : 'sha256 differs from the lock';
}

/**
 * Copy the bundled helper jar into the version folder. Idempotent: a target
 * that already matches the lock is left alone. The copy goes through a temp
 * file that is hashed before it is renamed over the target.
 * @param {object} options
 * @param {{ jarPath: string, versionDir: string }} options.paths
 * @param {{ size: number, sha256: string }} options.lock
 * @param {string} options.bundledJarPath
 * @param {object} [options.fsImpl]
 * @param {(filePath: string, algorithm: 'sha256') => Promise<string>} [options.hashFile]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @param {() => string} [options.randomHex]
 * @returns {Promise<{ ok: true, jarPath: string, installed: boolean } | { ok: false, code: string, message: string }>}
 */
export async function installHelperJar({
    paths,
    lock,
    bundledJarPath,
    fsImpl = fs,
    hashFile = hashOfFile,
    sleep = defaultSleep,
    randomHex = () => randomBytes(4).toString('hex')
} = {}) {
    let bundleStat = null;
    try {
        bundleStat = fsImpl.statSync(bundledJarPath);
    } catch {
        bundleStat = null;
    }
    if (!bundleStat || !bundleStat.isFile()) {
        return failure('not-bundled', `The helper jar is not bundled (${bundledJarPath}). Development builds need npm run stage:helper first.`);
    }
    const bundleProblem = bundleStat.size !== lock.size
        ? `size ${bundleStat.size} differs from the lock (${lock.size})`
        : await mismatchReason(fsImpl, hashFile, bundledJarPath, lock);
    if (bundleProblem) {
        return failure('bundle-mismatch', `The bundled helper jar does not match helper.lock.json: ${bundleProblem}.`);
    }

    if ((await mismatchReason(fsImpl, hashFile, paths.jarPath, lock)) === null) {
        return { ok: true, jarPath: paths.jarPath, installed: false };
    }

    const tempPath = `${paths.versionDir}/${HELPER_JAR_NAME}.${randomHex()}.tmp`;
    try {
        fsImpl.copyFileSync(bundledJarPath, tempPath, fs.constants.COPYFILE_EXCL);
        const tempProblem = await mismatchReason(fsImpl, hashFile, tempPath, lock);
        if (tempProblem) {
            throw new Error(`the copied file does not match the lock: ${tempProblem}`);
        }
        await renameWithRetry(fsImpl, tempPath, paths.jarPath, sleep);
        const finalProblem = await mismatchReason(fsImpl, hashFile, paths.jarPath, lock);
        if (finalProblem) {
            throw new Error(`the installed file does not match the lock: ${finalProblem}`);
        }
    } catch (error) {
        try {
            fsImpl.rmSync(tempPath, { force: true });
        } catch {
            // Best effort cleanup of our own temp file.
        }
        return failure('install-failed', `Could not install the helper jar: ${errorText(error)}`);
    }
    return { ok: true, jarPath: paths.jarPath, installed: true };
}

/**
 * Check the installed jar against the lock (size first, then sha256).
 * @param {object} options
 * @param {{ jarPath: string }} options.paths
 * @param {{ size: number, sha256: string }} options.lock
 * @param {object} [options.fsImpl]
 * @param {(filePath: string, algorithm: 'sha256') => Promise<string>} [options.hashFile]
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function verifyInstalledHelper({ paths, lock, fsImpl = fs, hashFile = hashOfFile } = {}) {
    const reason = await mismatchReason(fsImpl, hashFile, paths.jarPath, lock);
    return reason === null ? { ok: true } : { ok: false, reason };
}

/**
 * Remove helper version folders that are neither current nor referenced.
 * Only real directories named like a version are considered; symlinks and
 * junctions are never followed or deleted.
 * @param {object} options
 * @param {{ helperDir: string }} options.paths
 * @param {{ agentVersion: string }} options.lock
 * @param {string[]} [options.referencedJarPaths]
 * @param {object} [options.fsImpl]
 * @returns {{ removed: string[], kept: string[] }}
 */
export function pruneOldHelpers({ paths, lock, referencedJarPaths = [], fsImpl = fs } = {}) {
    const removed = [];
    const kept = [];
    const referenced = new Set((referencedJarPaths ?? []).map((entry) => lowerSlashes(entry)));
    let names;
    try {
        names = fsImpl.readdirSync(paths.helperDir);
    } catch {
        return { removed, kept };
    }
    for (const name of names) {
        if (!AGENT_VERSION_PATTERN.test(name)) {
            continue;
        }
        const versionDir = `${paths.helperDir}/${name}`;
        let stat;
        try {
            stat = fsImpl.lstatSync(versionDir);
        } catch {
            continue;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            continue;
        }
        if (name === lock.agentVersion || referenced.has(lowerSlashes(`${versionDir}/${HELPER_JAR_NAME}`))) {
            kept.push(name);
            continue;
        }
        try {
            fsImpl.rmSync(versionDir, { recursive: true, force: true });
            removed.push(name);
        } catch {
            kept.push(name);
        }
    }
    return { removed, kept };
}

const BLOCKED_CODES = new Set(['raced-foreign', 'not-ours', 'bad-owner', 'broad-write', 'inherited', 'reparse', 'not-directory', 'not-file', 'acl-unreadable']);

// Refusals that say "the install folder or the jar is not the one this app made": the launcher
// profile must then stop loading it. acl-unreadable is left out on purpose: a PowerShell timeout
// says nothing about the folder, so it only blocks until the next start. install-failed is added
// where a jar that does not match the lock could not be replaced.
export const UNTRUSTED_CODES = Object.freeze(['raced-foreign', 'not-ours', 'bad-owner', 'broad-write', 'inherited', 'reparse', 'not-directory', 'not-file']);
const UNTRUSTED_SET = new Set(UNTRUSTED_CODES);

function setupFailure(step, { extraUntrusted = [] } = {}) {
    if (step.code === 'not-bundled') {
        return { ok: false, state: 'not-bundled', detail: step.message, code: step.code, untrusted: false };
    }
    const state = BLOCKED_CODES.has(step.code) ? 'blocked' : 'error';
    const untrusted = UNTRUSTED_SET.has(step.code) || extraUntrusted.includes(step.code);
    return { ok: false, state, detail: step.message, code: step.code, untrusted, busy: step.busy === true };
}

/**
 * Bundle the install steps for one helper version. run(), verify() and prune()
 * never throw; they resolve a result object instead.
 * @param {object} options
 * @param {string} options.root
 * @param {object} options.lock
 * @param {string} options.bundledJarPath
 * @param {object} [options.aclTool]
 * @param {object} [options.fsImpl]
 * @param {(filePath: string, algorithm: 'sha256') => Promise<string>} [options.hashFile]
 * @param {() => (number|Date)} [options.now]
 * @param {string} [options.sessionsDir] Replaces <root>/sessions (e2e only).
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @returns {{
 *   paths: object|null,
 *   run: () => Promise<{ ok: true, state: 'ready', detail: string, jarPath: string, sessionsDir: string, root: string } | { ok: false, state: 'blocked'|'not-bundled'|'error', detail: string, code?: string, untrusted?: boolean }>,
 *   verify: () => Promise<{ ok: true, reinstalled: boolean } | { ok: false, detail: string, code?: string, untrusted?: boolean }>,
 *   prune: (referencedJarPaths?: string[]) => { removed: string[], kept: string[] }
 * }}
 */
export function createHelperSetup({
    root,
    lock,
    bundledJarPath,
    aclTool = createWindowsAclTool(),
    fsImpl = fs,
    hashFile = hashOfFile,
    now = () => Date.now(),
    sessionsDir,
    sleep = defaultSleep
} = {}) {
    let paths = null;
    let pathProblem = null;
    try {
        paths = helperPaths({ root, lock, sessionsDir });
    } catch (error) {
        pathProblem = errorText(error);
    }
    const install = () => installHelperJar({ paths, lock, bundledJarPath, fsImpl, hashFile, sleep });
    // The jar must be ours too: an existing file is checked (owner, allowlist, no link) before
    // anything is copied over it, and a freshly installed one right after. A jar that fails the
    // check is refused, never repaired or replaced.
    const checkJar = () => checkFileSafety({ file: paths.jarPath, aclTool, fsImpl });
    const installChecked = async () => {
        if (lstatOrNull(fsImpl, paths.jarPath) !== null) {
            const before = await checkJar();
            if (!before.ok) {
                return before;
            }
        }
        const installed = await install();
        if (!installed.ok) {
            return installed;
        }
        if (installed.installed) {
            const after = await checkJar();
            if (!after.ok) {
                return after;
            }
        }
        return installed;
    };

    return {
        paths,

        async run() {
            if (!paths) {
                return { ok: false, state: 'error', detail: pathProblem };
            }
            try {
                const steps = [
                    () => ensureInstallRoot({ root: paths.root, aclTool, fsImpl, now }),
                    () => ensureSubdir({ dir: paths.helperDir, aclTool, fsImpl }),
                    () => ensureSubdir({ dir: paths.versionDir, aclTool, fsImpl })
                ];
                for (const step of steps) {
                    const result = await step();
                    if (!result.ok) {
                        return setupFailure(result);
                    }
                }
                const installed = await installChecked();
                if (!installed.ok) {
                    // A jar that does not match the lock and could not be replaced is untrusted too.
                    return setupFailure(installed, { extraUntrusted: ['install-failed'] });
                }
                // sessions/ is created here, below the locked root, so the helper inherits the locked ACL.
                const sessions = await ensureSubdir({ dir: paths.sessionsDir, aclTool, fsImpl });
                if (!sessions.ok) {
                    return setupFailure(sessions);
                }
                return {
                    ok: true,
                    state: 'ready',
                    detail: installed.installed
                        ? `Helper ${lock.agentVersion} installed.`
                        : `Helper ${lock.agentVersion} is already installed.`,
                    jarPath: paths.jarPath,
                    sessionsDir: paths.sessionsDir,
                    root: paths.root
                };
            } catch (error) {
                return { ok: false, state: 'error', detail: `Helper setup failed: ${errorText(error)}` };
            }
        },

        async verify() {
            if (!paths) {
                return { ok: false, detail: pathProblem };
            }
            try {
                const verified = await verifyInstalledHelper({ paths, lock, fsImpl, hashFile });
                if (verified.ok) {
                    // The content matches the lock; the file must still be ours.
                    const owned = await checkJar();
                    return owned.ok
                        ? { ok: true, reinstalled: false }
                        : { ok: false, detail: owned.message, code: owned.code, untrusted: UNTRUSTED_SET.has(owned.code), busy: owned.busy === true };
                }
                // The jar on disk does not match the lock. Anything that stops it from being put
                // back leaves a jar the launcher would still load, so every refusal here is untrusted.
                const folder = await ensureSubdir({ dir: paths.versionDir, aclTool, fsImpl });
                if (!folder.ok) {
                    return { ok: false, detail: folder.message, code: folder.code, untrusted: true };
                }
                const installed = await installChecked();
                if (!installed.ok) {
                    return { ok: false, detail: installed.message, code: installed.code, untrusted: true };
                }
                return { ok: true, reinstalled: true };
            } catch (error) {
                return { ok: false, detail: `Helper verification failed: ${errorText(error)}` };
            }
        },

        prune(referencedJarPaths = []) {
            if (!paths) {
                return { removed: [], kept: [] };
            }
            try {
                return pruneOldHelpers({ paths, lock, referencedJarPaths, fsImpl });
            } catch {
                return { removed: [], kept: [] };
            }
        }
    };
}
