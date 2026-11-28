// Problem reports (owner decision 2026-11-22: when Aro cannot play in a player's game, the game's mods, the
// environment and the error reach the team without the player telling anyone). One report holds the mod files
// of the game's `mods` folder (names and sizes), the app, Windows and game versions, the error, the app's own
// recent log lines, and the end of the game's `logs/latest.log` and its newest crash report, with chat lines,
// player names, folder paths, addresses and sign-in tokens removed here before anything leaves this PC.
// Everything stays in memory: nothing is written to disk. The service keeps a report 90 days
// (../../../server/src/node/problem-report-store.js).
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PROBLEM_REPORT_LIMITS, PROBLEM_REPORT_SCHEMA, PROBLEM_REPORT_SUBPATH, cleanProblemReport } from '@companion/protocol';

// The start and the end of a long log: the start names the loader and its mods, the end holds the failure.
export const LOG_HEAD_BYTES = 48 * 1024;
export const LOG_TAIL_BYTES = 176 * 1024;
export const CRASH_BYTES = 120 * 1024;
// A crash report older than this says nothing about the problem at hand.
export const CRASH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_LINE = 2000;
// Automatic reports of one run of the app: at most this many, one per world and reason, this far apart.
export const AUTO_REPORTS_PER_RUN = 6;
export const AUTO_REPORT_GAP_MS = 60 * 1000;
const SEND_TIMEOUT_MS = 30 * 1000;

// Lines that are dropped whole: chat (the client's and the integrated server's), a command's feedback with the
// player's name, the address of a server the game joined, and a launch's arguments.
const DROPPED_LINES = [/\[CHAT\]/, /\]:\s*(?:\[Not Secure\]\s*)?<[^>\n]{1,40}>\s/, /\]:\s*\[[^\]\n]{1,40}:\s/, /\bConnecting to\b/i,
    /--(?:accessToken|uuid|username|xuid|clientId|userProperties)\b/, /^\s*(?:JVM Flags|Command Line|java_command|jvm_args|java_class_path)\b/i];
// Lines about a player joining or leaving: kept only when they are about Aro (`keepNames`).
const PLAYER_LINES = [/ (?:joined|left) the game\s*$/, /\blogged in with entity id\b/, /\blost connection:/, /\bUUID of player\b/];
const SETTING_USER = /(\bSetting user:\s*)(\S{1,40})/;
// Where a log or crash report names a player: the client's own name, a join, leave or login line of the
// integrated server, and a crash report's player list (LocalPlayer['Name'/..., ServerPlayer['Name'/...).
const NAME_SOURCES = [/\bSetting user:\s*([A-Za-z0-9_]{3,16})\b/g, /\]:\s*([A-Za-z0-9_]{3,16})(?:\[[^\]\n]*\])? (?:joined|left) the game\b/g,
    /\]:\s*([A-Za-z0-9_]{3,16})\[[^\]\n]*\] logged in with entity id\b/g, /\]:\s*([A-Za-z0-9_]{3,16}) lost connection:/g,
    /\bUUID of player ([A-Za-z0-9_]{3,16})\b/g, /\b(?:Local|Server|Remote)Player\['([A-Za-z0-9_]{3,16})'/g];
// An integrated server's advancement lines name a player too and say nothing about a failure.
const ADVANCEMENT = /\]:\s*[A-Za-z0-9_]{3,16} has (?:made the advancement|completed the challenge|reached the goal)\b/;

/**
 * Every player name a log or crash report shows, except `keepNames` (Aro's). redactGameText replaces each one, so a
 * friend named only in a crash report's player list or a death line is marked too (review 2026-11-27).
 * @param {string[]} texts
 * @param {string[]} [keepNames]
 */
export function playerNamesIn(texts, keepNames = []) {
    const keep = new Set(keepNames.map((name) => String(name).toLowerCase()));
    const names = new Set();
    for (const text of texts) {
        for (const pattern of NAME_SOURCES) {
            for (const match of String(text ?? '').matchAll(pattern)) if (!keep.has(match[1].toLowerCase())) names.add(match[1]);
        }
    }
    return [...names];
}
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A folder as the game may print it: with either slash.
function folderPattern(folder) {
    const parts = String(folder ?? '').split(/[\\/]+/).filter(Boolean);
    return parts.length >= 2 ? new RegExp(parts.map(escapeRegExp).join('[\\\\/]+'), 'gi') : null;
}
const wordPattern = (name) => (typeof name === 'string' && name.length >= 3 ? new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(name)}(?![A-Za-z0-9_])`, 'gi') : null);

/**
 * A game log or crash report without what names the player: chat lines, other players' joins, the address of a
 * joined server and launch arguments go; the game folder, the home folder, any `Users\<name>` folder, the player's
 * Minecraft and Windows names, UUIDs, addresses with a port, email addresses and tokens are replaced by a mark.
 * @param {string} text
 * @param {{gameDir?: string|null, home?: string|null, userName?: string|null, keepNames?: string[]}} [options]
 */
export function redactGameText(text, { gameDir = null, home = null, userName = null, keepNames = [], names = null } = {}) {
    const game = folderPattern(gameDir), homeFolder = folderPattern(home), user = wordPattern(userName);
    const kept = keepNames.map(wordPattern).filter(Boolean);
    const players = (names ?? playerNamesIn([text], keepNames)).map(wordPattern).filter(Boolean);
    let player = null;
    const out = [];
    for (const raw of String(text ?? '').split(/\r?\n/)) {
        if (DROPPED_LINES.some((pattern) => pattern.test(raw))) continue;
        if (PLAYER_LINES.some((pattern) => pattern.test(raw)) && !kept.some((pattern) => { pattern.lastIndex = 0; return pattern.test(raw); })) continue;
        if (ADVANCEMENT.test(raw)) continue;
        let line = raw.length > MAX_LINE ? `${raw.slice(0, MAX_LINE)}…` : raw;
        const named = SETTING_USER.exec(line);
        if (named) { player ??= wordPattern(named[2]); line = line.replace(SETTING_USER, '$1<player>'); }
        if (game) line = line.replace(game, '<game>');
        if (homeFolder) line = line.replace(homeFolder, '<home>');
        line = line.replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>|:*?]+/g, '<home>').replace(/(?<![\w.])\/(?:home|Users)\/[^/\s"'<>|:*?]+/g, '<home>');
        if (player) line = line.replace(player, '<player>');
        for (const pattern of players) line = line.replace(pattern, '<player>');
        if (user) line = line.replace(user, '<user>');
        line = line.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
            .replace(/\b(?!127\.0\.0\.1\b)(?:\d{1,3}\.){3}\d{1,3}:\d{2,5}\b/g, '<address>')
            // A peer address as the network layer prints it, "/192.168.0.5" or "/[fe80::1]", with or without a port.
            .replace(/\/(?!127\.0\.0\.1\b)(?:\d{1,3}\.){3}\d{1,3}\b/g, '/<address>')
            .replace(/\/\[(?!(?:0:){7}1\]|::1\])[0-9A-Fa-f:.%]{2,45}\]/g, '/<address>')
            .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g, '<email>')
            .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '<token>')
            .replace(/(\bSession ID is\s+)\S.*/i, '$1<removed>')
            .replace(/\b(access[_-]?token|bearer|token)\b([=:\s"']{1,4})[^\s"',)]{8,}/gi, '$1$2<removed>');
        out.push(line);
    }
    return out.join('\n');
}

// A regular file, never a link: the report reads only what the game itself wrote in its folder.
async function regularFile(file, fs) {
    try { const info = await fs.lstat(file); return info.isFile() ? info : null; } catch { return null; }
}

async function readSlice(handle, position, length) {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead).toString('utf8');
}

/** The start and the end of a text file, with a line saying what was left out between them. '' when unreadable. */
export async function readLogParts(file, { head = LOG_HEAD_BYTES, tail = LOG_TAIL_BYTES, fs = fsPromises } = {}) {
    const info = await regularFile(file, fs);
    if (!info) return '';
    let handle;
    try {
        handle = await fs.open(file, 'r');
        if (info.size <= head + tail) return await readSlice(handle, 0, info.size);
        const first = await readSlice(handle, 0, head), last = await readSlice(handle, info.size - tail, tail);
        // Whole lines only: the cut ends of the two parts go.
        return `${first.slice(0, first.lastIndexOf('\n') + 1)}[... ${info.size - head - tail} bytes left out ...]\n${last.slice(last.indexOf('\n') + 1)}`;
    } catch { return ''; }
    finally { await handle?.close().catch(() => {}); }
}

/** The jar files of the game's mods folder, by name: { mods: [{ file, size }], total }. */
export async function listMods(gameDir, { fs = fsPromises } = {}) {
    const folder = path.join(gameDir, 'mods');
    let entries;
    try { entries = await fs.readdir(folder, { withFileTypes: true }); } catch { return { mods: [], total: 0 }; }
    const names = entries.filter((entry) => !entry.isDirectory() && /\.jar$/i.test(entry.name)).map((entry) => entry.name).sort((a, b) => a.localeCompare(b, 'en'));
    const mods = [];
    for (const name of names.slice(0, PROBLEM_REPORT_LIMITS.mods)) {
        let size;
        try { size = (await fs.stat(path.join(folder, name))).size; } catch { size = undefined; }
        mods.push({ file: name.slice(0, PROBLEM_REPORT_LIMITS.modFile), ...(Number.isSafeInteger(size) ? { size } : {}) });
    }
    return { mods, total: names.length };
}

/** The newest crash report of the game folder written since `since`, or ''. */
export async function newestCrashReport(gameDir, { since, fs = fsPromises } = {}) {
    const folder = path.join(gameDir, 'crash-reports');
    let names;
    try { names = (await fs.readdir(folder)).filter((name) => /^crash-.{1,80}\.txt$/i.test(name)); } catch { return ''; }
    let newest = null;
    for (const name of names.slice(-200)) {
        const info = await regularFile(path.join(folder, name), fs);
        if (info && info.mtimeMs >= since && (!newest || info.mtimeMs > newest.mtimeMs)) newest = { name, mtimeMs: info.mtimeMs };
    }
    return newest ? readLogParts(path.join(folder, newest.name), { head: CRASH_BYTES, tail: 0, fs }) : '';
}

/**
 * Builds one report, cleaned to what the protocol allows. `gameDir` is the validated game folder of the game with
 * the problem (services), or null: then the report holds no mods, log or crash report.
 * @param {{kind: 'auto'|'manual', trigger: string, code?: string, error?: string, gameDir?: string|null, game?: object|null,
 *   app?: object, appLog?: string[], keepNames?: string[], now?: () => number, fs?: object, system?: object}} input
 */
export async function collectProblemReport({ kind, trigger, code, error, gameDir = null, game = null, app = {}, appLog = [], keepNames = [],
    now = Date.now, fs = fsPromises, system = {} }) {
    const home = system.home ?? os.homedir();
    let userName = system.userName;
    if (userName === undefined) { try { userName = os.userInfo().username; } catch { userName = null; } }
    const [found, log, crash] = gameDir ? await Promise.all([
        listMods(gameDir, { fs }).catch(() => ({ mods: [], total: 0 })),
        readLogParts(path.join(gameDir, 'logs', 'latest.log'), { fs }).catch(() => ''),
        newestCrashReport(gameDir, { since: now() - CRASH_MAX_AGE_MS, fs }).catch(() => '')
    ]) : [null, '', ''];
    // The names any part shows are marked in every part: a crash report's player list has no "Setting user:" line.
    const names = playerNamesIn([log, crash, error ?? '', ...appLog.map(String)], keepNames);
    const redact = (text) => redactGameText(text, { gameDir, home, userName, keepNames, names });
    const report = { schema: PROBLEM_REPORT_SCHEMA, kind, trigger, code, error: redact(error ?? ''), app, game,
        os: { platform: system.platform ?? process.platform, release: system.release ?? os.release(), arch: system.arch ?? process.arch,
            memoryMb: Math.round((system.totalMemory ?? os.totalmem()) / (1024 * 1024)) },
        appLog: appLog.map((line) => redact(String(line))) };
    if (gameDir) {
        report.mods = found.mods;
        report.modsTotal = found.total;
        report.log = redact(log).slice(-PROBLEM_REPORT_LIMITS.log);
        report.crash = redact(crash).slice(0, PROBLEM_REPORT_LIMITS.crash);
    }
    return cleanProblemReport(report);
}

/**
 * Sends problem reports with the device token. An automatic report goes only while `enabled()` (the account's
 * "Improve Aro for everyone"), once per `key` and run, at most AUTO_REPORTS_PER_RUN a run and AUTO_REPORT_GAP_MS
 * apart; the player's own always goes. Never throws: { ok, stored?, reason? }.
 * @param {{fetchImpl?: typeof fetch, access: () => Promise<{ok: boolean, baseUrl?: string, token?: string}>, enabled?: () => boolean,
 *   collect?: typeof collectProblemReport, now?: () => number}} options
 */
export function createProblemReporter({ fetchImpl = fetch, access, enabled = () => true, collect = collectProblemReport, now = Date.now }) {
    const sentKeys = new Set();
    let autoSent = 0, lastAuto = -Infinity, chain = Promise.resolve(), disposed = false;
    async function send(input) {
        const credentials = await access().catch(() => ({ ok: false }));
        if (!credentials?.ok || !credentials.baseUrl || !credentials.token) return { ok: false, reason: 'not-signed-in' };
        const report = await collect({ ...input, now });
        if (!report) return { ok: false, reason: 'invalid' };
        let response;
        try {
            response = await fetchImpl(`${credentials.baseUrl}${PROBLEM_REPORT_SUBPATH}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
                headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' }, body: JSON.stringify(report) });
        } catch { return { ok: false, reason: 'offline' }; }
        const body = await response.json().catch(() => ({}));
        if (response.ok) return body?.stored === true ? { ok: true, stored: true } : { ok: false, reason: typeof body?.reason === 'string' ? body.reason : 'refused' };
        if (response.status === 403 && body?.error === 'account_required') return { ok: false, reason: 'not-signed-in' };
        return { ok: false, reason: response.status === 429 ? 'try-later' : 'refused' };
    }
    function queue(input) {
        const next = chain.then(() => (disposed ? { ok: false, reason: 'closing' } : send(input))).catch(() => ({ ok: false, reason: 'failed' }));
        chain = next;
        return next;
    }
    return {
        // The app's own report of a failure. `key` names the world and the reason, so the same failure is sent once.
        auto({ key, ...input }) {
            if (disposed || !enabled()) return Promise.resolve({ ok: false, reason: 'off' });
            const time = now();
            if (sentKeys.has(key) || autoSent >= AUTO_REPORTS_PER_RUN || time - lastAuto < AUTO_REPORT_GAP_MS) return Promise.resolve({ ok: false, reason: 'already-sent' });
            sentKeys.add(key); autoSent += 1; lastAuto = time;
            return queue({ ...input, kind: 'auto' });
        },
        // The player's "Send a report".
        manual(input) {
            return disposed ? Promise.resolve({ ok: false, reason: 'closing' }) : queue({ ...input, kind: 'manual', trigger: 'manual' });
        },
        dispose() { disposed = true; }
    };
}
