/**
 * Singleplayer world source: polls the helper's session files and keeps a list
 * of worlds that are really there. A world is listed only while its file says
 * "published" and the pid, its loopback listener and a status ping all check
 * out (src/core/session-liveness.js). Expiry follows the file, the pid and the
 * ping; there is no advert TTL. Never imports electron, never writes, renames
 * or deletes anything in the sessions directory, and runs nothing at import.
 *
 * A "refused" file (Helper 0.4.0+ left the world closed because of a
 * world-sharing mod) is never a world. While its pid is that live game it is
 * kept as a refusal, so the app can say why no world shows.
 *
 * The friend-share consent files beside the session files (share-<pid>.json,
 * src/core/friend-share.js) and the friends' Aro lists (aro-guests-<pid>.json,
 * src/core/aro-guests.js) are not session files and are never read here.
 */

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { listSessionFiles, readSessionFile } from './session-registry.js';
import { checkSessionLiveness, checkSessionProcess } from './session-liveness.js';
import { pingServer } from '@companion/minecraft-lan/status-ping.js';
import { snapshotTcp } from '@companion/minecraft-lan/netstat.js';
import { snapshotWindowsProcesses } from '@companion/minecraft-lan/processes.js';
import { snapshotLinuxSessions } from './linux-session-snapshot.js';
import { PROCESS_QUERY_TIMEOUT_MS, readActiveGameProcess, realGameDirectory } from './active-game.js';
import { fileTimeToMs, findOpenWorldFolder } from './world-key.js';

export const SESSION_POLL_MS = 3000;

// After this many cycles in a row without a process or netstat snapshot, live
// worlds are expired so a dead JVM cannot stay listed behind a broken snapshot.
// The 'error' event fires once at that point, not for each failed cycle.
export const SNAPSHOT_FAILURE_LIMIT = 3;

// A snapshot that fails is tried again after each of these waits, in the same
// cycle. While the PC's WMI is busy, Windows cancels CIM queries for a few
// seconds ("Call cancelled", 0x80041032), and the next try usually works.
export const SNAPSHOT_RETRY_DELAYS_MS = Object.freeze([250, 1000]);

const LOOPBACK = '127.0.0.1';

// Liveness refusals that say the pid is alive but is definitely not the game that wrote the file:
// another program, or a younger process that reused the pid. Nothing changes until the file does,
// so the file is parked like one whose pid is gone. Everything else (no listener, ping failure,
// no creation time) can still become true without the file changing and is checked every poll.
const NOT_THAT_GAME_REASONS = new Set(['not-java', 'process-newer-than-session', 'pid-reused']);

/**
 * Cheap liveness probe: signal 0 sends nothing, it only asks the OS whether the
 * pid exists. ESRCH means gone; EPERM means it exists but belongs to someone else.
 * @param {number} pid Process id.
 * @returns {boolean} False only when the OS says the process does not exist.
 */
export function pidExists(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error?.code !== 'ESRCH';
    }
}

const MAX_KEY_FILE_BYTES = 1024;
const HELLO_SECRET = /^[0-9a-f]{64}$/;
function wait(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function copyWorld(world) {
    return { ...world, version: { ...world.version }, ...(world.share ? { share: { ...world.share } } : {}) };
}

function buildRefusal(session) {
    return {
        pid: session.pid,
        world: session.world,
        mcVersion: session.mcVersion,
        loader: session.loader,
        reason: session.reason,
        mods: [...session.mods],
        startedAt: session.startedAt,
        startedAtMs: session.startedAtMs
    };
}

function copyRefusal(refusal) {
    return { ...refusal, mods: [...refusal.mods] };
}

function refusalKeyOf(refusal) {
    return JSON.stringify([refusal.world, refusal.reason, refusal.mods, refusal.startedAt]);
}

function worldKeyOf(world) {
    return JSON.stringify([
        world.id,
        world.gameId,
        world.motd,
        world.mcVersion,
        world.loader,
        world.agentVersion,
        world.version.name,
        world.version.protocol,
        world.bridge ?? null,
        world.nemesisSpawn ?? null,
        world.hostNameSha256 ?? null,
        world.share ?? null
    ]);
}

// gameId names the game process (its pid and start identity, so a reused pid is another game); every
// world that game opens shares it.
function buildWorld(session, version, processIdentity) {
    return {
        id: `${LOOPBACK}:${session.port}`,
        host: LOOPBACK,
        port: session.port,
        motd: session.world,
        source: 'session',
        pid: session.pid,
        gameId: `${session.pid}@${processIdentity}`,
        mcVersion: session.mcVersion,
        loader: session.loader,
        agentVersion: session.agentVersion,
        version: { name: version.name, protocol: version.protocol },
        ...(session.bridge ? { bridge: session.bridge } : {}),
        ...(session.nemesisSpawn === 1 ? { nemesisSpawn: true } : {}),
        ...(session.hostNameSha256 ? { hostNameSha256: session.hostNameSha256 } : {}),
        ...(session.share ? { share: { ...session.share } } : {})
    };
}

export class SessionSource extends EventEmitter {
    /**
     * @param {object} options Options.
     * @param {string} options.dir Sessions directory (the caller resolves the default).
     * @param {number} [options.pollMs] Poll interval.
     * @param {object} [options.fsImpl] fs promises override.
     * @param {Function} [options.snapshotProcesses] Override the process snapshot.
     * @param {Function} [options.snapshotTcp] Override the TCP snapshot.
     * @param {string} [options.platform] OS for selecting default snapshot providers.
     * @param {Function} [options.snapshotLinux] Linux snapshot provider.
     * @param {Function} [options.ping] Status ping, defaults to pingServer.
     * @param {Function} [options.pidAlive] Cheap pid probe (pid -> boolean), defaults to pidExists.
     * @param {{ setInterval: Function, clearInterval: Function }} [options.timers] Timer override.
     * @param {Function} [options.sleep] Sleep override for file read and snapshot retries.
     * @param {number[]} [options.snapshotRetryDelaysMs] Waits before each snapshot retry.
     */
    constructor({
        dir,
        pollMs = SESSION_POLL_MS,
        fsImpl = fsPromises,
        snapshotProcesses,
        snapshotTcp: tcpSnapshot,
        platform = process.platform,
        snapshotLinux = snapshotLinuxSessions,
        ping = pingServer,
        pidAlive = pidExists,
        timers = { setInterval, clearInterval },
        sleep,
        snapshotRetryDelaysMs = SNAPSHOT_RETRY_DELAYS_MS,
        inspectGameProcess = readActiveGameProcess,
        validateGameDirectory = realGameDirectory,
        findOpenWorld = findOpenWorldFolder
    } = {}) {
        super();
        this.dir = dir;
        this.pollMs = pollMs;
        this.fsImpl = fsImpl;
        this.snapshotLinux = snapshotLinux;
        // Keep the shared 30 s limit for the Windows PowerShell process query.
        this.snapshotProcesses = snapshotProcesses ?? (platform === 'linux' ? null
            : () => snapshotWindowsProcesses({ timeoutMs: PROCESS_QUERY_TIMEOUT_MS }));
        this.snapshotTcp = tcpSnapshot ?? (platform === 'linux' ? null : () => snapshotTcp());
        this.ping = ping;
        this.pidAlive = pidAlive;
        this.timers = timers;
        this.sleep = sleep;
        this.snapshotRetryDelaysMs = snapshotRetryDelaysMs;
        this.inspectGameProcess = inspectGameProcess;
        this.validateGameDirectory = validateGameDirectory;
        this.findOpenWorld = findOpenWorld;
        this.timer = null;
        this.running = false;
        this.polling = false;
        this.generation = 0;
        // File name -> { mtimeMs, size, session|null, reason|null }.
        this.entries = new Map();
        // Pid -> live world object.
        this.live = new Map();
        // Pid -> { createdAt, processStartId, startedAt } pinned at the first successful validation.
        this.pins = new Map();
        // File name -> reason a candidate is not (or no longer) a live world.
        this.rejected = new Map();
        // File name -> { mtimeMs, size } of a read that failed transiently; the
        // next poll retries it once without sleeping while the stat is unchanged.
        this.pending = new Map();
        // File name -> { mtimeMs, size, reason } of a file whose pid is gone (a crashed
        // game left it behind) or alive but definitely not that game (not-java, a
        // creation time that does not fit startedAt, a reused pid). It is not a
        // candidate again until its stat changes, so one stale file does not cost two
        // process-table queries every poll for ever. A pid reuse by the game writes
        // the file again.
        this.stale = new Map();
        // Pid -> refusal of a "refused" file whose pid is that live game.
        this.refused = new Map();
        this.snapshotFailures = 0;
        this.lastErrorMessage = null;
    }

    start() {
        if (this.running) {
            return this;
        }
        this.running = true;
        this.timer = this.timers.setInterval(() => {
            this.poll();
        }, this.pollMs);
        if (this.timer && typeof this.timer.unref === 'function') {
            this.timer.unref();
        }
        this.poll();
        return this;
    }

    stop() {
        this.running = false;
        this.generation += 1;
        if (this.timer !== null) {
            this.timers.clearInterval(this.timer);
            this.timer = null;
        }
        this.entries.clear();
        this.live.clear();
        this.pins.clear();
        this.rejected.clear();
        this.pending.clear();
        this.stale.clear();
        this.refused.clear();
        this.snapshotFailures = 0;
        this.lastErrorMessage = null;
    }

    list() {
        return Array.from(this.live.values()).map(copyWorld);
    }

    /**
     * Worlds the Helper left closed because of a world-sharing mod, newest first. Each has the pid,
     * world name, version, loader, reason and mod ids of a "refused" file whose pid is that live game.
     * @returns {Array<object>} Copies.
     */
    refusals() {
        return Array.from(this.refused.values())
            .sort((a, b) => b.startedAtMs - a.startedAtMs)
            .map(copyRefusal);
    }

    // Main-process only. The game folder and open save folder of a validated Helper world of any
    // version, from which services derive its world key. The paths never leave the main process.
    // Any doubt (another process, no --gameDir, no or several open worlds) gives no identity, and
    // the player then chooses the world. The same read gives `gameJars`, hints where that game's client jar
    // lies (gameJarHints in active-game.js), whether or not the world gets an identity: Aro's view reads it.
    async identifyWorld(worldId, { signal } = {}) {
        let jars = {};
        const fail = (reason) => ({ ok: false, reason, ...jars });
        if (signal?.aborted) return fail('cancelled');
        const world = Array.from(this.live.values()).find((entry) => entry.id === worldId);
        const session = world && this.entries.get(`${world.pid}.json`)?.session;
        const pin = world && this.pins.get(world.pid);
        if (!this.running || !world || !session || !pin || session.state !== 'published') return fail('world-unavailable');
        const unchanged = () => this.live.get(session.pid)?.id === worldId
            && this.entries.get(`${session.pid}.json`)?.session?.startedAt === session.startedAt;
        try {
            const proc = await this.inspectGameProcess(session.pid, { signal });
            if (signal?.aborted) return fail('cancelled');
            if (!proc || proc.pid !== session.pid || proc.createdAt !== pin.createdAt || !unchanged()) return fail('game-changed');
            if (proc.gameJars) jars = { gameJars: proc.gameJars };
            if (!proc.source) return fail('game-folder-unavailable');
            const gameDir = this.validateGameDirectory(proc.source);
            const open = this.findOpenWorld(gameDir, { notBeforeMs: fileTimeToMs(proc.createdAt) });
            if (!open.ok) return fail(open.reason);
            if (!unchanged()) return fail('game-changed');
            return { ok: true, gameDir, folder: open.folder, levelName: session.world, ...jars };
        } catch { return fail(signal?.aborted ? 'cancelled' : 'game-folder-unavailable'); }
    }

    // The aro:hello secret of a published world whose Helper bridge is ready (Helper 0.6.0+,
    // companion-helper docs/session-contract.md): <pid>.key next to the session file, readable by
    // this user only. It goes to the body process for one invitation and is never stored or sent
    // anywhere else. Null when there is no bridge or the file is missing or not exactly as written.
    async helloSecret(worldId) {
        const world = Array.from(this.live.values()).find((entry) => entry.id === worldId);
        const session = world && this.entries.get(`${world.pid}.json`)?.session;
        if (!this.running || !session || session.state !== 'published' || session.bridge !== 'ready') return null;
        try {
            const file = path.join(this.dir, `${session.pid}.key`);
            const stat = await this.fsImpl.lstat(file);
            if (!stat.isFile() || stat.size > MAX_KEY_FILE_BYTES) return null;
            const data = JSON.parse(await this.fsImpl.readFile(file, 'utf8'));
            if (data?.schema !== 1 || data.pid !== session.pid || typeof data.secret !== 'string' || !HELLO_SECRET.test(data.secret)) return null;
            return data.secret;
        } catch {
            return null;
        }
    }

    // Main-process only (friend share). The session file the app is showing for this pid: a refusal of that live
    // game, or a validated world. Null for anything else, so a consent is only ever written for what the player sees.
    shownSession(pid) {
        const refusal = this.refused.get(pid);
        if (refusal) {
            return { pid, state: 'refused', startedAt: refusal.startedAt, startedAtMs: refusal.startedAtMs, world: refusal.world,
                mcVersion: refusal.mcVersion, reason: refusal.reason, mods: [...refusal.mods], share: null };
        }
        const session = this.live.has(pid) ? this.entries.get(`${pid}.json`)?.session : null;
        if (!session || session.state !== 'published') return null;
        return { pid, state: 'published', startedAt: session.startedAt, startedAtMs: session.startedAtMs, world: session.world,
            mcVersion: session.mcVersion, share: session.share ? { ...session.share } : null,
            ...(session.relay ? { relay: { ...session.relay } } : {}) };
    }

    // Validated worlds that carry a share block, newest first (shownSession shape).
    shares() {
        return Array.from(this.live.keys()).map((pid) => this.shownSession(pid))
            .filter((shown) => shown?.share)
            .sort((a, b) => b.startedAtMs - a.startedAtMs);
    }

    // The session file still read for this pid ({ state, startedAt }), whether or not it is listed yet: a file
    // that is gone, unreadable or parked (its game exited, or the pid is another program) gives null.
    heldSession(pid) {
        const name = `${pid}.json`;
        const entry = this.entries.get(name);
        if (!this.running || !entry || entry.session === null || this.isStale(name, entry)) return null;
        return { state: entry.session.state, startedAt: entry.session.startedAt };
    }

    // Reserve first entry before the engine connects, then confirm it before the play loop starts.
    // Paths and the host's Minecraft UUID stay on this PC.
    async prepareNemesis(worldId, { signal } = {}) {
        const world = Array.from(this.live.values()).find((entry) => entry.id === worldId);
        const entry = world && this.entries.get(`${world.pid}.json`);
        const session = entry?.session;
        if (!this.running || !world?.nemesisSpawn || session?.state !== 'published' || session.nemesisSpawn !== 1
            || session.port !== world.port || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(session.startedAt)) {
            throw new Error('Aro Helper is no longer hosting this world.');
        }
        const prefix = path.join(this.dir, String(session.pid));
        const request = `${prefix}.nemesis-request`, reply = `${prefix}.nemesis-reply`;
        const nonce = randomUUID().replaceAll('-', '');
        const temp = `${prefix}.nemesis-${nonce}.tmp`, until = Date.now() + 90000;
        const errors = {
            needs_survival: 'Rival Mode needs a Survival world.',
            needs_overworld: 'Return to the Overworld before inviting Rival Aro for the first time.',
            no_safe_landing: 'Aro Helper couldn’t find a safe first spawn nearby. Try from open ground.',
            player_unavailable: 'Aro Helper couldn’t identify the host or Rival Aro is already in the world.',
            player_data_unavailable: 'Aro Helper couldn’t check Rival Aro’s saved Minecraft player data.'
        };
        const close = async () => {
            try {
                if ((await this.fsImpl.readFile(request, 'ascii')).startsWith(nonce + ' ')) await this.fsImpl.unlink(request);
            } catch { /* The Helper expires the invitation even if cleanup fails. */ }
        };
        const waitFor = async (ready, abort = signal) => {
            const limit = Math.min(until, Date.now() + 12000);
            while (Date.now() < limit) {
                abort?.throwIfAborted();
                const current = this.entries.get(`${world.pid}.json`)?.session;
                if (!this.running || current?.startedAt !== session.startedAt || current.port !== session.port) {
                    throw new Error('Aro Helper is no longer hosting this world.');
                }
                let body = '';
                try {
                    const stat = await this.fsImpl.lstat(reply);
                    if (stat.isFile() && stat.size <= 128) body = await this.fsImpl.readFile(reply, 'ascii');
                } catch { /* Wait for the Helper's atomic reply. */ }
                const [id, phase, uuid, deaths] = body.trim().split(' ');
                if (id === nonce) {
                    if (phase === 'ready' && ready && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(uuid)
                        && /^[0-9]{1,10}$/.test(deaths) && Number(deaths) <= 2147483647) return { uuid, deaths: Number(deaths) };
                    if (!ready && (phase === 'spawned' || phase === 'returning')) return phase;
                    if (phase !== 'ready') throw new Error(errors[phase] || 'Aro Helper couldn’t prepare Rival Aro’s spawn.');
                }
                await delay(125, undefined, { signal: abort });
            }
            throw new Error('Aro Helper didn’t confirm Rival Aro’s spawn in time.');
        };
        try {
            signal?.throwIfAborted();
            await this.fsImpl.writeFile(temp, `${nonce} ${session.port} ${session.startedAt} ${until}\n`, { flag: 'wx' });
            await this.fsImpl.rename(temp, request);
            const opponent = await waitFor(true);
            return { opponent, complete: (abort) => waitFor(false, abort), close };
        } catch (error) {
            await close();
            throw error;
        } finally {
            await this.fsImpl.unlink(temp).catch(() => {});
        }
    }

    // True when a session file for this pid was read: its Helper is already in that game (any state), so the
    // app does not attach another copy (src/core/helper-attach.js).
    hasSessionFor(pid) {
        return this.entries.has(`${pid}.json`);
    }

    diagnostics() {
        return {
            worlds: this.live.size,
            rejected: Object.fromEntries(this.rejected),
            lastError: this.lastErrorMessage
        };
    }

    reportError(error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === this.lastErrorMessage) {
            return;
        }
        this.lastErrorMessage = message;
        if (this.listenerCount('error') > 0) {
            this.emit('error', error instanceof Error ? error : new Error(message));
        }
    }

    /**
     * Run one poll cycle. Single-flight: a call while a cycle runs returns at once.
     * Never rejects; failures go to the 'error' event.
     * @returns {Promise<void>} Resolves when the cycle is done.
     */
    async poll() {
        if (this.polling || !this.running) {
            return;
        }
        this.polling = true;
        const generation = this.generation;
        try {
            await this.cycle(generation);
        } catch (error) {
            if (generation === this.generation) {
                this.reportError(error);
            }
        } finally {
            this.polling = false;
        }
    }

    async cycle(generation) {
        const events = [];
        const names = await listSessionFiles({ dir: this.dir, fsImpl: this.fsImpl });
        if (generation !== this.generation) {
            return;
        }
        const present = new Set(names);

        // Files that are gone: their world expires and their state is dropped.
        for (const name of Array.from(this.entries.keys())) {
            if (!present.has(name)) {
                this.dropFile(name, 'removed', events);
            }
        }

        // Read the files that are new or changed.
        for (const name of names) {
            await this.refreshFile(name, events);
            if (generation !== this.generation) {
                return;
            }
        }

        const candidates = [];
        const refusalCandidates = [];
        for (const [name, entry] of this.entries) {
            const pid = Number.parseInt(name, 10);
            if (entry.session === null) {
                this.expireWorld(pid, `invalid-file:${entry.reason}`, events);
                this.rejected.set(name, `invalid-file:${entry.reason}`);
                this.dropRefusal(pid, events);
            } else if (entry.session.state === 'closed') {
                this.expireWorld(pid, 'closed', events);
                this.rejected.delete(name);
                this.dropRefusal(pid, events);
            } else if (this.isStale(name, entry)) {
                // Nothing to check until the file changes; its rejection stays in diagnostics.
                this.expireWorld(pid, this.stale.get(name).reason, events);
                this.dropRefusal(pid, events);
            } else if (entry.session.state === 'refused') {
                // Never a world and never a connection target: only its process is checked.
                this.expireWorld(pid, 'refused', events);
                refusalCandidates.push({ name, session: entry.session });
            } else {
                // The game published a world since (one file per game process).
                this.dropRefusal(pid, events);
                candidates.push({ name, session: entry.session });
            }
        }

        if (candidates.length > 0 || this.live.size > 0 || refusalCandidates.length > 0 || this.refused.size > 0) {
            const snapshots = await this.takeSnapshots(generation, candidates, refusalCandidates);
            if (generation !== this.generation) {
                return;
            }
            if (snapshots === null) {
                // Skip the liveness step. Worlds stay as they are until the
                // snapshots have failed SNAPSHOT_FAILURE_LIMIT cycles in a row;
                // then they expire and the outage is reported once.
                this.snapshotFailures += 1;
                if (this.snapshotFailures === SNAPSHOT_FAILURE_LIMIT) {
                    this.reportSnapshotOutage();
                }
                if (this.snapshotFailures >= SNAPSHOT_FAILURE_LIMIT) {
                    for (const pid of Array.from(this.live.keys())) {
                        this.expireWorld(pid, 'snapshots-unavailable', events);
                    }
                    for (const pid of Array.from(this.refused.keys())) {
                        this.dropRefusal(pid, events);
                    }
                }
                this.flush(events);
                return;
            }
            this.snapshotFailures = 0;
            const results = await Promise.all(candidates.map(({ session }) => this.check(session, snapshots)));
            if (generation !== this.generation) {
                return;
            }
            candidates.forEach(({ name, session }, index) => {
                this.applyResult(name, session, results[index], events);
            });
            for (const { name, session } of refusalCandidates) {
                const pin = this.pinFor(session);
                const pinnedProcessStartId = pin?.processStartId;
                const result = checkSessionProcess(session, {
                    processes: snapshots.processes,
                    pinnedProcessStartId,
                    pinnedCreatedAt: pinnedProcessStartId === undefined ? undefined : pin.createdAt
                });
                this.applyRefusal(name, session, result, events);
            }
        } else {
            this.snapshotFailures = 0;
        }
        this.flush(events);
    }

    isStale(name, entry) {
        const stale = this.stale.get(name);
        if (!stale) {
            return false;
        }
        if (stale.mtimeMs === entry.mtimeMs && stale.size === entry.size) {
            return true;
        }
        this.stale.delete(name);
        return false;
    }

    async refreshFile(name, events) {
        let stat;
        try {
            stat = await this.fsImpl.lstat(path.join(this.dir, name));
        } catch (error) {
            if (error?.code === 'ENOENT') {
                this.dropFile(name, 'removed', events);
            }
            // Other errors are transient: keep what is cached.
            return;
        }
        const cached = this.entries.get(name);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            return;
        }
        const pending = this.pending.get(name);
        const retried = pending !== undefined && pending.mtimeMs === stat.mtimeMs && pending.size === stat.size;
        const result = await readSessionFile({
            dir: this.dir,
            name,
            fsImpl: this.fsImpl,
            // A file that failed transiently and has not changed since gets one
            // quick attempt per poll, so a permanently broken file costs no sleeps.
            ...(retried ? { retries: 0 } : {}),
            ...(this.sleep ? { sleep: this.sleep } : {})
        });
        if (result.ok) {
            this.pending.delete(name);
            this.rejected.delete(name);
            this.entries.set(name, { mtimeMs: result.mtimeMs, size: result.size, session: result.session, reason: null });
        } else if (result.reason === 'missing') {
            this.dropFile(name, 'removed', events);
        } else if (result.transient) {
            // Keep any cached entry and report the file in diagnostics.
            this.pending.set(name, { mtimeMs: stat.mtimeMs, size: stat.size });
            this.rejected.set(name, `unreadable:${result.reason}`);
        } else {
            this.pending.delete(name);
            this.entries.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, session: null, reason: result.reason });
        }
    }

    async takeSnapshots(generation, candidates, refusalCandidates) {
        try {
            const includeProcesses = this.snapshotProcesses === null;
            const includeTcp = this.snapshotTcp === null;
            const linux = includeProcesses || includeTcp
                ? await this.retrySnapshot(() => this.snapshotLinux(
                    [...candidates, ...refusalCandidates].map(({ session }) => session),
                    { includeProcesses, includeTcp }
                ), generation)
                : {};
            const processes = includeProcesses ? linux.processes
                : await this.retrySnapshot(() => this.snapshotProcesses(), generation);
            const tcpRows = includeTcp ? linux.tcpRows : await this.retrySnapshot(() => this.snapshotTcp(), generation);
            this.lastErrorMessage = null;
            return { processes, tcpRows };
        } catch (error) {
            // Diagnostics only: a failed cycle is not reported until the failures reach the limit.
            this.lastErrorMessage = error instanceof Error ? error.message : String(error);
            return null;
        }
    }

    // One snapshot, tried again after each retry wait while it fails. The cycle is single-flight and
    // waits for every try, so two snapshots never run at once.
    async retrySnapshot(snapshot, generation) {
        for (let attempt = 0; ; attempt += 1) {
            try {
                return await snapshot();
            } catch (error) {
                const delay = this.snapshotRetryDelaysMs[attempt];
                if (delay === undefined) {
                    throw error;
                }
                await (this.sleep ?? wait)(delay);
                if (generation !== this.generation) {
                    throw error;
                }
            }
        }
    }

    reportSnapshotOutage() {
        if (this.listenerCount('error') > 0) {
            this.emit('error', new Error(`The process or socket snapshot failed ${SNAPSHOT_FAILURE_LIMIT} polls in a row: ${this.lastErrorMessage}`));
        }
    }

    async check(session, { processes, tcpRows }) {
        try {
            const pin = this.pinFor(session);
            return await checkSessionLiveness(session, {
                processes,
                tcpRows,
                ping: this.ping,
                pinnedCreatedAt: pin?.createdAt,
                pinnedProcessStartId: pin?.processStartId
            });
        } catch {
            return { ok: false, reason: 'check-failed' };
        }
    }

    /**
     * The pinned process identity that applies to this session file. A file rewritten
     * with a new startedAt describes a new agent run (a client that crashed and
     * left the file behind, then a new JVM that got the same pid). The pin from
     * the old run no longer applies; the creation-time check still does, and a
     * successful check pins the new identity.
     */
    pinFor(session) {
        const pin = this.pins.get(session.pid);
        if (!pin || pin.startedAt !== session.startedAt) {
            return null;
        }
        return pin;
    }

    rememberProcess(session, result) {
        if (!this.pinFor(session)) {
            this.pins.set(session.pid, { createdAt: result.createdAt, processStartId: result.processStartId, startedAt: session.startedAt });
        }
    }

    applyResult(name, session, result, events) {
        const live = this.live.get(session.pid);
        if (!result.ok) {
            this.rejected.set(name, result.reason);
            if (result.reason === 'pid-missing') {
                // Retain the Linux identity for this publication even if a snapshot briefly misses its pid.
                if (this.pins.get(session.pid)?.processStartId === undefined) this.pins.delete(session.pid);
                this.markStale(name, result.reason, { confirmGone: true });
            } else if (NOT_THAT_GAME_REASONS.has(result.reason)) {
                // The snapshot lists the pid, so no OS probe is needed: it is another process.
                this.markStale(name, result.reason, { confirmGone: false });
            }
            if (live) {
                this.expireWorld(session.pid, result.reason, events);
            }
            return;
        }
        this.rejected.delete(name);
        this.rememberProcess(session, result);
        const processIdentity = result.processStartId === undefined ? result.createdAt : `linux:${result.processStartId}`;
        const world = buildWorld(session, result.version, processIdentity);
        this.live.set(session.pid, world);
        if (!live) {
            events.push(['world-added', copyWorld(world)]);
        } else if (worldKeyOf(live) !== worldKeyOf(world)) {
            events.push(['world-updated', copyWorld(world), { previousId: live.id }]);
        }
    }

    // A "refused" file counts while its pid is the java process that wrote it; the same stale
    // rules as a published file apply (a gone pid or another program parks it until it changes).
    applyRefusal(name, session, result, events) {
        if (!result.ok) {
            this.rejected.set(name, result.reason);
            if (result.reason === 'pid-missing') {
                this.markStale(name, result.reason, { confirmGone: true });
            } else if (NOT_THAT_GAME_REASONS.has(result.reason)) {
                this.markStale(name, result.reason, { confirmGone: false });
            }
            this.dropRefusal(session.pid, events);
            return;
        }
        if (result.processStartId !== undefined) this.rememberProcess(session, result);
        this.rejected.set(name, `refused:${session.reason}`);
        const refusal = buildRefusal(session);
        const old = this.refused.get(session.pid);
        if (!old || refusalKeyOf(old) !== refusalKeyOf(refusal)) {
            this.refused.set(session.pid, refusal);
            this.noteRefusalsChanged(events);
        }
    }

    dropRefusal(pid, events) {
        if (this.refused.delete(pid)) {
            this.noteRefusalsChanged(events);
        }
    }

    noteRefusalsChanged(events) {
        if (!events.some(([name]) => name === 'refusals-changed')) {
            events.push(['refusals-changed']);
        }
    }

    markStale(name, reason, { confirmGone }) {
        const entry = this.entries.get(name);
        if (!entry || entry.session === null) {
            return;
        }
        if (confirmGone) {
            let alive = false;
            try {
                alive = this.pidAlive(entry.session.pid) !== false;
            } catch {
                alive = true;
            }
            // The snapshot says the pid is gone; the OS must agree before the file
            // is parked, so one partial snapshot cannot hide a running game.
            if (alive) {
                return;
            }
        }
        this.stale.set(name, { mtimeMs: entry.mtimeMs, size: entry.size, reason });
    }

    expireWorld(pid, reason, events) {
        const live = this.live.get(pid);
        if (live) {
            this.live.delete(pid);
            events.push(['world-expired', { ...copyWorld(live), source: 'session', reason }]);
        }
    }

    dropFile(name, reason, events) {
        const pid = Number.parseInt(name, 10);
        this.expireWorld(pid, reason, events);
        this.dropRefusal(pid, events);
        this.entries.delete(name);
        this.rejected.delete(name);
        this.pending.delete(name);
        this.stale.delete(name);
        this.pins.delete(pid);
    }

    flush(events) {
        for (const args of events) {
            this.emit(...args);
        }
        if (events.length > 0) {
            this.emit('change', this.list());
        }
        // Every finished cycle, so the friend-share consents follow files that went away without a world event.
        this.emit('polled');
    }
}
