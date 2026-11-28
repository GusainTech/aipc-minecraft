// A world the player adds by the port Minecraft shows after "Open to LAN", for when neither the
// Helper nor LAN discovery finds it. Only this PC is accepted: the companion joins local worlds
// only, and typed text must never aim the app at another host. Never imports electron.

import { EventEmitter } from 'node:events';
import { sanitizeMotd } from '@companion/minecraft-lan/lan-advert.js';

export const MANUAL_HOST = '127.0.0.1';
export const MANUAL_POLL_MS = 5000;
// A world closed in the game leaves the list after this many failed pings in a row.
export const MANUAL_FAILURE_LIMIT = 3;
export const MANUAL_PING_TIMEOUT_MS = 2000;
export const MAX_MANUAL_INPUT_LENGTH = 64;

// Minecraft Bedrock's own ports (IPv4 and IPv6). A typed port no Java world answers on that is one of these came
// from a Bedrock game, which Aro cannot join.
export const BEDROCK_PORTS = Object.freeze([19132, 19133]);

const PORT_ONLY = /^\[?(\d{1,5})\]?$/;
const LOOPBACK_PORT = /^(?:127\.0\.0\.1|localhost):(\d{1,5})$/i;
const HOST_PORT = /^[^\s:]+:\d{1,5}$/;

function portOf(digits) {
    const port = Number(digits);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

// The port as the player typed it: "54321", "[54321]" (as the game chat shows it),
// "127.0.0.1:54321" or "localhost:54321". Another host gives reason 'remote'; nothing is resolved.
export function parseManualPort(value) {
    if (typeof value !== 'string' || value.length > MAX_MANUAL_INPUT_LENGTH) {
        return { ok: false, reason: 'invalid' };
    }
    const text = value.trim();
    const match = PORT_ONLY.exec(text) || LOOPBACK_PORT.exec(text);
    if (match) {
        const port = portOf(match[1]);
        return port === null ? { ok: false, reason: 'invalid' } : { ok: true, port };
    }
    return { ok: false, reason: HOST_PORT.test(text) ? 'remote' : 'invalid' };
}

function sameWorld(a, b) {
    return a.motd === b.motd && a.version.name === b.version.name && a.version.protocol === b.version.protocol;
}

function copyWorld(world) {
    return { ...world, version: { ...world.version } };
}

// Holds at most one world. add() lists it only after a status ping answers; while it is listed
// it is pinged every pollMs and leaves after failureLimit failures in a row.
export class ManualWorldSource extends EventEmitter {
    constructor({
        ping,
        pollMs = MANUAL_POLL_MS,
        failureLimit = MANUAL_FAILURE_LIMIT,
        timeoutMs = MANUAL_PING_TIMEOUT_MS,
        timers = { setInterval, clearInterval }
    } = {}) {
        super();
        this.ping = ping;
        this.pollMs = pollMs;
        this.failureLimit = failureLimit;
        this.timeoutMs = timeoutMs;
        this.timers = timers;
        this.world = null;
        this.failures = 0;
        this.timer = null;
        this.adding = false;
        this.polling = false;
        this.stopped = false;
        // Bumped by every add and by stop, so a late ping result cannot touch a newer world.
        this.generation = 0;
    }

    // One status ping to this PC. Resolves the world, or null when nothing answered.
    async read(port) {
        try {
            const status = await this.ping({ host: MANUAL_HOST, port, timeoutMs: this.timeoutMs });
            if (!status || !Number.isInteger(status.protocol)) {
                return null;
            }
            return {
                id: `${MANUAL_HOST}:${port}`,
                host: MANUAL_HOST,
                port,
                motd: sanitizeMotd(status.motd ?? ''),
                version: { name: typeof status.versionName === 'string' ? status.versionName : '', protocol: status.protocol }
            };
        } catch {
            return null;
        }
    }

    // Resolves { ok: true, world } or { ok: false, reason: 'invalid' | 'busy' | 'unreachable' | 'stopped' }.
    // A new world replaces the listed one only when it answers.
    async add(port) {
        if (this.stopped) {
            return { ok: false, reason: 'stopped' };
        }
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            return { ok: false, reason: 'invalid' };
        }
        if (this.adding) {
            return { ok: false, reason: 'busy' };
        }
        this.adding = true;
        const generation = ++this.generation;
        try {
            const world = await this.read(port);
            if (this.stopped || generation !== this.generation) {
                return { ok: false, reason: 'stopped' };
            }
            if (!world) {
                return { ok: false, reason: 'unreachable' };
            }
            const previous = this.world;
            this.world = world;
            this.failures = 0;
            if (previous && previous.id !== world.id) {
                this.emit('world-expired', copyWorld(previous));
            }
            this.emit(previous && previous.id === world.id ? 'world-updated' : 'world-added', copyWorld(world));
            this.startTimer();
            return { ok: true, world: copyWorld(world) };
        } finally {
            this.adding = false;
        }
    }

    list() {
        return this.world ? [copyWorld(this.world)] : [];
    }

    get(id) {
        return this.world && this.world.id === id ? copyWorld(this.world) : null;
    }

    has(id) {
        return Boolean(this.world && this.world.id === id);
    }

    startTimer() {
        if (this.timer !== null) {
            return;
        }
        this.timer = this.timers.setInterval(() => {
            void this.poll();
        }, this.pollMs);
        if (this.timer && typeof this.timer.unref === 'function') {
            this.timer.unref();
        }
    }

    stopTimer() {
        if (this.timer !== null) {
            this.timers.clearInterval(this.timer);
            this.timer = null;
        }
    }

    // One liveness check of the listed world. Single-flight; never rejects.
    async poll() {
        const listed = this.world;
        if (!listed || this.polling || this.adding || this.stopped) {
            return;
        }
        this.polling = true;
        const generation = this.generation;
        try {
            const world = await this.read(listed.port);
            if (this.stopped || generation !== this.generation || this.world !== listed) {
                return;
            }
            if (world) {
                this.failures = 0;
                if (!sameWorld(world, listed)) {
                    this.world = world;
                    this.emit('world-updated', copyWorld(world));
                }
                return;
            }
            this.failures += 1;
            if (this.failures >= this.failureLimit) {
                this.world = null;
                this.failures = 0;
                this.stopTimer();
                this.emit('world-expired', copyWorld(listed));
            }
        } finally {
            this.polling = false;
        }
    }

    stop() {
        this.stopped = true;
        this.generation += 1;
        this.stopTimer();
        this.world = null;
        this.failures = 0;
    }
}
