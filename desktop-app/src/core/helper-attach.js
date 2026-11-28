import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OS_ENV_KEYS, pickEnv } from './child-env.js';
import { PROCESS_QUERY_TIMEOUT_MS } from './active-game.js';

// A game that started without the Helper gets it by attaching it to the running game. That is a game
// already running when the app set up the launcher profile (the player opened Minecraft first, the usual
// first run), one started before the launcher sync could write the token (the launcher was open), or one from
// a launcher whose JVM arguments the app cannot reach (Prism, MultiMC, the CurseForge app's own launcher folder,
// the Modrinth App, ATLauncher, GDLauncher, the FTB App and others; owner request 2026-10-28: any modpack, any
// launcher). Without it the player had to restart Minecraft or type the Open to LAN port (owner request
// 2026-11-03, measured on production: every player who found a world typed its port at least once). A game whose
// Helper already wrote a session file is left alone, and the Helper's own single-instance guard ignores a second copy.
//
// The process list query is fixed and returns no command line: only the PID, its creation time, the java
// executable and whether the command line names a Minecraft client entry point (the match runs inside
// PowerShell). A launch can carry account credentials, so the command line never reaches this process.

// Entry points of Minecraft client JVMs: vanilla and Fabric/Quilt (Knot), Forge and NeoForge through
// ModLauncher (a client launch target only, never a dedicated server), NeoForge 26.x, Forge 1.20.6+, Prism
// and MultiMC (their EntryPoint reads the real arguments from stdin; the Helper's own gate then waits for the
// client class and stays silent in anything else) and LaunchWrapper (1.12.2 and older).
export const CLIENT_ENTRY_PATTERN = String.raw`(net\.minecraft\.client\.main\.Main|net\.fabricmc\.loader\.impl\.launch\.knot\.KnotClient|org\.quiltmc\.loader\.impl\.launch\.knot\.KnotClient|net\.neoforged\.fml\.startup\.Client|org\.prismlauncher\.EntryPoint|org\.multimc\.EntryPoint|org\.polymc\.EntryPoint|net\.minecraft\.launchwrapper\.Launch|io\.github\.zekerzhayard\.forgewrapper\.installer\.Main|((cpw\.mods\.bootstraplauncher\.BootstrapLauncher|net\.minecraftforge\.bootstrap\.ForgeBootstrap|cpw\.mods\.modlauncher\.Launcher).*--launchTarget[ =]+[a-z_]*client))`;

// A game started with the Helper's -javaagent (the launcher token) already has it, even before its session file
// exists: the Helper writes that file once it is active, seconds into the game's start, and attaching then would
// load a second copy (measured 2026-11-03: the attacher reached a token game 2 s after it started).
export const HELPER_AGENT_PATTERN = String.raw`-javaagent:\S*companion-helper\.jar`;

// Minecraft for Windows (Bedrock Edition) runs as this process, never as java. The list says only whether one runs, so
// the play guide can say Aro needs Java Edition instead of waiting for a world that cannot come (2026-11-24: accounts
// that never played typed a port 20 times and more with no Java game running).
export const BEDROCK_PROCESS = 'Minecraft.Windows.exe';

const CLIENT_QUERY = "$p = $env:COMPANION_CLIENT_PATTERN; $a = $env:COMPANION_AGENT_PATTERN; Get-CimInstance Win32_Process -Filter \"Name = 'java.exe' OR Name = 'javaw.exe' OR Name = 'Minecraft.Windows.exe'\""
    + " | ForEach-Object { [pscustomobject]@{ ProcessId = [int]$_.ProcessId; Bedrock = [bool]($_.Name -eq 'Minecraft.Windows.exe');"
    + ' CreatedAt = $(if ($_.CreationDate) { [string]$_.CreationDate.ToFileTimeUtc() } else { $null });'
    + ' ExecutablePath = $_.ExecutablePath; Client = [bool]($_.CommandLine -cmatch $p); Agent = [bool]($_.CommandLine -match $a) } }'
    + ' | ConvertTo-Json -Compress';

export const ATTACH_MAIN = 'gg.companion.helper.AttachMain';
export const ATTACH_TIMEOUT_MS = 30000;
// The Helper's own wait for the client class (gateTimeoutSec): a big modpack can take minutes before
// Minecraft's main class loads, and a game attached from its launcher's entry point starts there.
export const ATTACH_AGENT_ARGS = 'gateTimeoutSec=900';
export const ATTACH_POLL_MS = 10000;
// A game that refused the attach is not asked again; one that failed for another reason gets this many tries.
export const MAX_ATTACH_TRIES = 3;
// AttachMain's exit codes as the usage event's result (helper_attach), -1 when the runtime did not answer.
export const ATTACH_RESULTS = Object.freeze({ 0: 'loaded', 1: 'failed', 2: 'refused', 3: 'agent-failed', 4: 'io-error', 5: 'bad-arguments',
    6: 'no-attach-runtime', [-1]: 'no-answer' });

function runPowerShell(command, { execFileImpl, env, systemRoot, extraEnv, signal, timeout = PROCESS_QUERY_TIMEOUT_MS }) {
    return new Promise((resolve, reject) => {
        try {
            execFileImpl(path.join(systemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
                ['-NoProfile', '-NonInteractive', '-Command', command], {
                    timeout, maxBuffer: 256 * 1024, windowsHide: true, shell: false, signal,
                    env: { ...pickEnv(env, OS_ENV_KEYS), ...extraEnv }
                }, (error, stdout) => error ? reject(new Error('The game process list could not be read.')) : resolve(stdout));
        } catch { reject(new Error('The game process list could not be read.')); }
    });
}

async function queryGames(command, { execFileImpl = execFile, env = process.env, systemRoot = process.env.SystemRoot, signal }) {
    const text = await runPowerShell(command, { execFileImpl, env, systemRoot, signal, extraEnv: {
        COMPANION_CLIENT_PATTERN: CLIENT_ENTRY_PATTERN, COMPANION_AGENT_PATTERN: HELPER_AGENT_PATTERN
    } });
    let value;
    try {
        value = JSON.parse(text.replace(/^\uFEFF/, '').trim() || '[]');
    } catch { throw new Error('The game process list could not be read.'); }
    const rows = (Array.isArray(value) ? value : [value]).filter((row) => row && typeof row === 'object');
    const clients = rows.filter((row) => row.Bedrock !== true && row.Client === true && Number.isSafeInteger(row.ProcessId) && row.ProcessId > 0
        && typeof row.CreatedAt === 'string' && /^\d{1,19}$/.test(row.CreatedAt)
        && typeof row.ExecutablePath === 'string' && path.isAbsolute(row.ExecutablePath))
        .map((row) => ({ pid: row.ProcessId, createdAt: row.CreatedAt, javaPath: row.ExecutablePath, hasAgent: row.Agent === true }));
    return { clients, bedrock: rows.some((row) => row.Bedrock === true) };
}

// This PC's games in one process query: { clients, bedrock }. clients are the java processes that are Minecraft
// clients, [{ pid, createdAt, javaPath, hasAgent }]; bedrock says whether Minecraft for Windows (Bedrock) runs.
export async function listGames({ platform = process.platform, ...options } = {}) {
    if (platform !== 'win32') return { clients: [], bedrock: false };
    return await queryGames(CLIENT_QUERY, options);
}

// The java processes that are Minecraft clients: [{ pid, createdAt, javaPath, hasAgent }].
export async function listGameClients(options = {}) {
    return (await listGames(options)).clients;
}

// java.exe next to the game's java.exe or javaw.exe: the same runtime, with a console for the one result line.
// Only a runtime with the attach library can attach (the Mojang runtimes and JDKs have it; the Temurin and Zulu JREs of the Modrinth App, the FTB App and GDLauncher do not).
export function attachRuntimeFor(javaPath, { existsSync = fs.existsSync } = {}) {
    if (typeof javaPath !== 'string' || !path.isAbsolute(javaPath) || !/^javaw?\.exe$/i.test(path.basename(javaPath))) return null;
    const java = path.join(path.dirname(javaPath), 'java.exe');
    return existsSync(java) && existsSync(path.join(path.dirname(javaPath), 'attach.dll')) ? java : null;
}

// The PE machine type of an executable (0x8664 x64, 0xaa64 arm64, 0x14c x86), or null. An attach injects
// machine code of the attacher's architecture, so it must match the game's (x64 emulated on ARM64 included).
export function peMachine(file, { fsImpl = fs } = {}) {
    let fd = null;
    try {
        fd = fsImpl.openSync(file, 'r');
        const head = Buffer.alloc(64);
        if (fsImpl.readSync(fd, head, 0, 64, 0) !== 64 || head.readUInt16LE(0) !== 0x5a4d) return null;
        const offset = head.readUInt32LE(60);
        const pe = Buffer.alloc(6);
        if (offset > 4096 || fsImpl.readSync(fd, pe, 0, 6, offset) !== 6 || pe.readUInt32LE(0) !== 0x4550) return null;
        return pe.readUInt16LE(4);
    } catch {
        return null;
    } finally {
        if (fd !== null) try { fsImpl.closeSync(fd); } catch { /* closed */ }
    }
}

// Runtimes with the attach library on this PC, for games whose own runtime has none: the official
// launcher's and other launchers' Mojang runtimes, then installed JDKs. Read-only directory listings.
export function findAttachRuntimes({ env = process.env, fsImpl = fs } = {}) {
    const value = (name) => typeof env[name] === 'string' && path.isAbsolute(env[name]) ? env[name] : null;
    const appData = value('APPDATA'), local = value('LOCALAPPDATA'), home = value('USERPROFILE');
    const programFiles = value('ProgramFiles') ?? 'C:\\Program Files', programFilesX86 = value('ProgramFiles(x86)') ?? 'C:\\Program Files (x86)';
    const list = (dir) => { try { return fsImpl.readdirSync(dir); } catch { return []; } };
    const found = [];
    const add = (home) => {
        const java = path.join(home, 'bin', 'java.exe');
        if (fsImpl.existsSync(java) && fsImpl.existsSync(path.join(home, 'bin', 'attach.dll'))) found.push(java);
    };
    // <runtime>/<component>/windows-<arch>/<component>/bin, the layout of every Mojang runtime copy.
    const mojang = (root) => {
        for (const component of list(root)) for (const platform of list(path.join(root, component))) {
            if (/^windows-/.test(platform)) add(path.join(root, component, platform, component));
        }
    };
    if (appData) mojang(path.join(appData, '.minecraft', 'runtime'));
    if (local) mojang(path.join(local, 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Local', 'runtime'));
    mojang(path.join(programFilesX86, 'Minecraft Launcher', 'runtime'));
    if (home) mojang(path.join(home, 'curseforge', 'minecraft', 'Install', 'runtime'));
    if (appData) for (const name of list(path.join(appData, 'PrismLauncher', 'java'))) add(path.join(appData, 'PrismLauncher', 'java', name));
    for (const vendor of ['Eclipse Adoptium', 'Java', 'Microsoft', 'Zulu', 'Amazon Corretto']) {
        for (const name of list(path.join(programFiles, vendor))) if (/^(?:jdk|zulu)/i.test(name)) add(path.join(programFiles, vendor, name));
    }
    return found;
}

// Reads the one `ATTACH {...}` line AttachMain prints.
export function parseAttachOutput(stdout) {
    const line = String(stdout ?? '').split(/\r?\n/).find((entry) => entry.startsWith('ATTACH {'));
    if (!line) return null;
    try {
        const value = JSON.parse(line.slice('ATTACH '.length));
        return typeof value?.ok === 'boolean' && Number.isInteger(value.code) ? { ok: value.ok, code: value.code } : null;
    } catch {
        return null;
    }
}

// Loads the Helper jar into the game `pid` with the java at `runtime`. Never rejects: { ok, code }.
// Codes are AttachMain's (0 loaded, 2 refused, 3 agent failed, 4 I/O, 5 arguments, 6 no jdk.attach), or
// -1 when the runtime did not answer.
export function attachHelper({ pid, runtime, jarPath, agentArgs = ATTACH_AGENT_ARGS, execFileImpl = execFile,
    env = process.env, timeout = ATTACH_TIMEOUT_MS }) {
    return new Promise((resolve) => {
        if (!Number.isSafeInteger(pid) || pid < 1 || !runtime || !path.isAbsolute(jarPath ?? '')) {
            resolve({ ok: false, code: 5 });
            return;
        }
        try {
            execFileImpl(runtime, ['-cp', jarPath, ATTACH_MAIN, String(pid), jarPath, agentArgs], {
                timeout, maxBuffer: 64 * 1024, windowsHide: true, shell: false, env: pickEnv(env, OS_ENV_KEYS)
            }, (_error, stdout) => resolve(parseAttachOutput(stdout) ?? { ok: false, code: -1 }));
        } catch {
            resolve({ ok: false, code: -1 });
        }
    });
}

// The attach-capable runtimes on this PC whose architecture is the game's java's; none when it is unknown.
export function sameMachineRuntimes(javaPath, { find = findAttachRuntimes, machineOf = peMachine } = {}) {
    const machine = machineOf(javaPath);
    return machine === null ? [] : find().filter((java) => machineOf(java) === machine);
}

// Watches for Minecraft clients without a Helper and attaches it once per game (pid and creation time).
export class HelperAttacher {
    constructor({ hasHelper, jarPath, listClients = listGames, attach = attachHelper, runtimeFor = attachRuntimeFor,
        fallbackRuntimes = sameMachineRuntimes, pollMs = ATTACH_POLL_MS, timers = { setInterval, clearInterval }, log = () => {}, report = () => {}, onPhase = () => {},
        onBedrock = () => {} }) {
        this.hasHelper = hasHelper;
        this.jarPath = jarPath;
        this.listClients = listClients;
        this.attach = attach;
        this.runtimeFor = runtimeFor;
        this.fallbackRuntimes = fallbackRuntimes;
        this.pollMs = pollMs;
        this.timers = timers;
        this.log = log;
        this.report = report;
        // { pid, phase: 'attaching' | 'loaded' | 'failed' | 'gone' } for each attempt and each game that ended (the
        // play guide). A 'failed' one carries final: true when this game gets no more tries.
        this.onPhase = onPhase;
        // Called with true when Minecraft for Windows (Bedrock) runs and no Java client does, and with false when that ends.
        this.onBedrock = onBedrock;
        this.bedrockOnly = false;
        this.games = new Map();
        this.timer = null;
        this.busy = null;
        // The last pass's view of this PC's games, for whyMissing: null before a pass listed them.
        this.seen = null;
    }

    start() {
        if (this.timer) return;
        this.timer = this.timers.setInterval(() => { void this.tick(); }, this.pollMs);
        if (typeof this.timer?.unref === 'function') this.timer.unref();
        void this.tick();
    }

    stop() {
        if (this.timer) this.timers.clearInterval(this.timer);
        this.timer = null;
    }

    // One pass; a pass still running is reused.
    tick() {
        this.busy ??= this.pass().finally(() => { this.busy = null; });
        return this.busy;
    }

    async pass() {
        const jar = this.jarPath();
        if (!jar) return;
        let listed;
        try { listed = await this.listClients(); } catch { this.seen = { failed: true }; return; }
        // listClients gives { clients, bedrock } (listGames) or, from tests and older callers, the clients alone.
        const clients = Array.isArray(listed) ? listed : listed.clients;
        const bedrockOnly = !Array.isArray(listed) && listed.bedrock === true && clients.length === 0;
        this.seen = { failed: false, clients: clients.length, withAgent: clients.filter((client) => client.hasAgent).length };
        if (bedrockOnly !== this.bedrockOnly) {
            this.bedrockOnly = bedrockOnly;
            try { this.onBedrock(bedrockOnly); } catch { /* never stops the pass */ }
        }
        const live = new Set();
        for (const client of clients) {
            const key = `${client.pid}@${client.createdAt}`;
            live.add(key);
            if (client.hasAgent || this.hasHelper(client.pid)) continue;
            const game = this.games.get(key) ?? { pid: client.pid, tries: 0, done: false, code: null };
            this.games.set(key, game);
            if (game.done || game.tries >= MAX_ATTACH_TRIES) continue;
            game.tries += 1;
            try { this.onPhase({ pid: client.pid, phase: 'attaching' }); } catch { /* never stops the pass */ }
            const runtimes = [this.runtimeFor(client.javaPath), ...this.fallbackRuntimes(client.javaPath)].filter(Boolean);
            let result = { ok: false, code: -1 };
            for (const runtime of [...new Set(runtimes)]) {
                result = await this.attach({ pid: client.pid, runtime, jarPath: jar });
                // Only a runtime without jdk.attach makes another runtime worth a try.
                if (result.ok || result.code !== 6) break;
            }
            if (!runtimes.length) result = { ok: false, code: 6 };
            game.code = result.code;
            game.done = result.ok || result.code === 2;
            this.log(result.ok ? `Aro Helper attached to a running game (pid ${client.pid}).`
                : `Aro Helper could not attach to a running game (pid ${client.pid}, code ${result.code}).`);
            try { this.report(result); } catch { /* reporting never stops the pass */ }
            const phase = result.ok ? { pid: client.pid, phase: 'loaded' }
                : { pid: client.pid, phase: 'failed', final: game.done || game.tries >= MAX_ATTACH_TRIES };
            try { this.onPhase(phase); } catch { /* never stops the pass */ }
        }
        for (const [key, game] of this.games) {
            if (live.has(key)) continue;
            this.games.delete(key);
            try { this.onPhase({ pid: game.pid, phase: 'gone' }); } catch { /* never stops the pass */ }
        }
    }

    diagnostics() {
        return Array.from(this.games.values()).map(({ tries, done, code }) => ({ tries, done, code }));
    }

    // Why a world was found without the Helper (an Open to LAN or typed port), for the usage event helper_missing
    // (#591: a Fabric player's game never got the Helper and nothing recorded why). Codes and counts only:
    // not-checked (no pass listed the games yet), list-failed (the process list could not be read), no-client (no
    // running Java process looked like a Minecraft client, so a launcher this file does not recognize), agent-no-session
    // (a client started with the Helper's -javaagent has not published a world), attach-failed (with the last result
    // code), attached-no-session (an attach loaded but no world was published) or not-tried.
    whyMissing() {
        const seen = this.seen;
        if (!seen) return { reason: 'not-checked' };
        if (seen.failed) return { reason: 'list-failed' };
        if (seen.clients === 0) return { reason: 'no-client', clients: 0 };
        const games = Array.from(this.games.values());
        const failed = games.find((game) => game.code !== null && game.code !== 0);
        if (failed) return { reason: 'attach-failed', result: ATTACH_RESULTS[failed.code] ?? 'failed', clients: seen.clients };
        if (games.some((game) => game.code === 0)) return { reason: 'attached-no-session', clients: seen.clients };
        if (seen.withAgent > 0) return { reason: 'agent-no-session', clients: seen.clients };
        return { reason: 'not-tried', clients: seen.clients };
    }
}
