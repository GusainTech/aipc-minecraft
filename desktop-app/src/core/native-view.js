import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { snapshotTcp, isLoopbackAddress, isUnspecifiedAddress } from '@companion/minecraft-lan/netstat.js';
import { listGameClients, attachRuntimeFor } from './helper-attach.js';
import { readActiveGameProcess } from './active-game.js';
import { OS_ENV_KEYS, pickEnv } from './child-env.js';
import { killProcessTree } from './process-tree.js';
import { createNativeDecoder, nativeConfig, nativeAck, nativeStop, nativeEffects, NATIVE_MAGIC, NATIVE_CAMERA } from './native-view-wire.js';
import { createNativeViewQuality } from './native-view-quality.js';

const unavailable = () => new Error('Native view is unavailable for this game.');
const restartRequired = () => Object.assign(new Error('Restart Minecraft to use Aro’s view.'), { code: 'ENATIVE_RESTART_REQUIRED' });

export function nativeRevision(jar) {
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(jar), 'manifest.json'), 'utf8'));
    if (!/^[a-f0-9]{64}$/.test(manifest.sourceSha256)) throw unavailable();
    return parseInt(manifest.sourceSha256.slice(0, 8), 16) % 1e9 + 1;
}

function portOwner(rows, port) {
    const owners = new Set(rows.filter(row => row.state === 'LISTENING' && row.local?.port === port
        && (isLoopbackAddress(row.local.address) || isUnspecifiedAddress(row.local.address))).map(row => row.pid));
    if (owners.size !== 1) throw unavailable();
    return owners.values().next().value;
}

// Select the JVM that owns THIS invited world's listener, never the newest Java process.
// Process command lines are read only by the existing bounded private readers.
export async function findNativeGame(port, { tcp = snapshotTcp, clients = listGameClients, inspect = readActiveGameProcess } = {}) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw unavailable();
    const pid = portOwner(await tcp(), port), candidate = (await clients()).find(row => row.pid === pid);
    if (!candidate) throw unavailable();
    const current = await inspect(pid);
    if (!current || current.createdAt !== candidate.createdAt) throw unavailable();
    return { pid, createdAt: current.createdAt, javaPath: candidate.javaPath };
}

// The short-lived attach JVM receives its capability on stdin, never argv, disk or logs.
export function attachNativeAgent({ game, jar, port, token, spawnImpl = spawn, env = process.env, runtimeFor = attachRuntimeFor,
    kill = killProcessTree, timeoutMs = 12000, signal }) {
    return new Promise((resolve, reject) => {
        const runtime = runtimeFor(game.javaPath);
        if (!runtime || !path.isAbsolute(jar) || !fs.existsSync(jar)) { reject(unavailable()); return; }
        let child, output = '', settled = false;
        const finish = ok => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); ok ? resolve() : reject(unavailable()); };
        const abort = () => { if (child?.pid) void kill(child.pid).catch(() => {}); finish(false); };
        const timer = setTimeout(() => { if (child?.pid) void kill(child.pid).catch(() => {}); finish(false); }, timeoutMs);
        try {
            if (signal?.aborted) { finish(false); return; }
            signal?.addEventListener('abort', abort, { once: true });
            child = spawnImpl(runtime, ['--add-modules', 'jdk.attach', '-cp', jar, 'ai.aro.nativeview.AttachMain', String(game.pid), jar], {
                windowsHide: true, shell: false, env: pickEnv(env, OS_ENV_KEYS), stdio: ['pipe', 'pipe', 'pipe']
            });
            child.stdout.on('data', bytes => { if (output.length < 4096) output += bytes.toString('utf8').slice(0, 4096 - output.length); });
            child.stderr.on('data', () => {});
            child.once('error', () => finish(false));
            child.once('close', code => finish(code === 0 && output.split(/\r?\n/).includes('NATIVE_ATTACH_OK')));
            child.stdin.on('error', () => {});
            child.stdin.end(`${port}\n${token.toString('hex')}\n`);
        } catch { finish(false); }
    });
}

export async function startNativeView({ world, jar, onFrame = () => {}, onStatus = () => {}, signal,
    findGame = findNativeGame, attach = attachNativeAgent, inspect = readActiveGameProcess, timeoutMs = 20000,
    expectedRevision = nativeRevision(jar), now = () => performance.now(),
    setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
    if (world?.gameVersion !== '26.3') throw unavailable();
    signal?.throwIfAborted();
    const game = await findGame(world.port);
    signal?.throwIfAborted();
    const token = randomBytes(32), sockets = new Set();
    let socket = null, closed = false, enabled = false, epoch = 0, viewId = null, sequence = 0, publicSequence = 0, pending = null, queued = [];
    let revisionChecked = false;
    let sourceMissing = false;
    let assemblyAt = 0, assemblyMs = 0, handoffMs = 0;
    let width = 640, height = 360, deadline, ackDeadline, readyResolve, readyReject;
    const quality = createNativeViewQuality({ now });
    let viewport = { width, height }, qualityState = quality.resize(viewport), qualityTimer = null, sourceFrames = 0, sampledAt = now();
    let effects = null, effectsAt = 0;
    // The open view's camera ('third' or 'first'), sent with every configuration.
    let camera = 'third';
    const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    ready.catch(() => {});
    // Frames are megabytes, unlike the game's small control packets. Keep the
    // loopback receive stream bounded while allowing a useful byte window.
    const server = net.createServer({ highWaterMark: 1024 * 1024 }, candidate => {
        if (socket || closed || candidate.remoteAddress !== '127.0.0.1') { candidate.destroy(); return; }
        sockets.add(candidate); candidate.setNoDelay(true);
        let auth = Buffer.alloc(40), at = 0, authenticated = false;
        const authTimeout = setTimeout(() => candidate.destroy(), 2000);
        const decoder = createNativeDecoder({ onFrameStart() { assemblyAt = performance.now(); }, onFrame(frame) {
            assemblyMs = Math.max(assemblyMs, performance.now() - assemblyAt);
            if (!revisionChecked) { fail(); return; }
            if (!enabled || frame.epoch !== epoch) return;
            if (queued.length >= 2 || frame.sequence <= sequence || frame.width !== width || frame.height !== height) { fail(); return; }
            if (sourceMissing) { sourceMissing = false; sampledAt = now(); startQuality(); }
            sequence = frame.sequence; sourceFrames++;
            if (pending) queued.push(frame);
            else deliver(frame);
        }, onStatus(metrics) {
            if (!revisionChecked) {
                if (metrics.agentRevision !== expectedRevision) {
                    readyReject(restartRequired()); close(); return;
                }
                revisionChecked = true; clearTimeout(deadline); readyResolve();
            }
            if (enabled || metrics.statusCode === 5 || metrics.statusCode >= 10) {
                if ([2, 3, 4].includes(metrics.statusCode)) {
                    // The Java writer has invalidated old credits. Never deliver a queued
                    // image from the former level as the first frame after a fallback.
                    queued = []; sourceMissing = true; stopQuality(); sourceFrames = 0;
                }
                onStatus({ ...metrics, assemblyMs, handoffMs, receiveHighWaterBytes: candidate.readableHighWaterMark,
                    captureWidth: width, captureHeight: height, pixelBudget: qualityState.budget }); assemblyMs = handoffMs = 0;
            }
        } });
        candidate.on('data', bytes => {
            try {
                if (!authenticated) {
                    const count = Math.min(40 - at, bytes.length); bytes.copy(auth, at, 0, count); at += count;
                    if (at !== 40) return;
                    if (auth.readInt32BE(0) !== NATIVE_MAGIC || auth.readInt32BE(4) !== game.pid || !timingSafeEqual(auth.subarray(8), token)) {
                        candidate.destroy(); return;
                    }
                    if (socket || closed) { candidate.destroy(); return; }
                    authenticated = true; auth.fill(0); auth = null; clearTimeout(authTimeout);
                    socket = candidate; server.close();
                    bytes = bytes.subarray(count);
                }
                if (bytes.length) decoder.feed(bytes);
            } catch { fail(); }
        });
        candidate.on('error', () => { if (candidate === socket) fail(); });
        candidate.once('close', () => { clearTimeout(authTimeout); decoder.close(); sockets.delete(candidate); if (candidate === socket && !closed) fail(); });
    });
    server.maxConnections = 4;
    function sendEffects() {
        if (!enabled || !effects) return;
        const elapsed = Math.max(0, Math.floor((now() - effectsAt) / 50));
        const remaining = effects.map(([duration, amplifier]) => {
            const ticks = duration === -1 ? -1 : Math.max(0, duration - elapsed);
            return [ticks, ticks === 0 ? 0 : amplifier];
        });
        socket.write(nativeEffects(epoch, remaining));
    }
    function sendConfiguration() {
        epoch = epoch % 0x7fffffff + 1; pending = null; queued = []; sequence = 0; clearTimeout(ackDeadline);
        sourceFrames = 0; sampledAt = now();
        socket.write(nativeConfig({ epoch, width, height, fps: enabled ? 60 : 0, camera: NATIVE_CAMERA[camera] }));
        sendEffects();
    }
    function stopQuality() {
        if (qualityTimer !== null) clearIntervalFn(qualityTimer);
        qualityTimer = null;
    }
    function startQuality() {
        if (qualityTimer !== null) return;
        qualityTimer = setIntervalFn(() => {
            if (closed || !enabled) return;
            const at = now(), plan = quality.sample({ frames: sourceFrames, elapsedMs: at - sampledAt });
            sourceFrames = 0; sampledAt = at; qualityState = plan;
            if (plan.changed) { width = plan.width; height = plan.height; sendConfiguration(); }
        }, 1000);
        qualityTimer?.unref?.();
    }
    function deliver(frame) {
        // Overlap two fixed Java capture credits with Chromium's next paint. One
        // front frame and two waiting frames bound memory. Waiting frames hold
        // Java's next ACKs until the renderer has accepted the front frame.
        pending = { epoch: viewId, sequence: ++publicSequence };
        ackDeadline = setTimeout(fail, 2000);
        socket.write(nativeAck(frame.epoch, frame.sequence));
        const began = performance.now();
        try { onFrame({ ...frame, epoch: viewId, sequence: publicSequence }); }
        finally { handoffMs = Math.max(handoffMs, performance.now() - began); }
    }
    function close() {
        if (closed) return; closed = true; enabled = false; pending = null; queued = []; clearTimeout(deadline); clearTimeout(ackDeadline);
        stopQuality(); effects = null;
        signal?.removeEventListener('abort', aborted);
        if (socket && !socket.destroyed) socket.end(nativeStop());
        for (const candidate of sockets) if (candidate !== socket) candidate.destroy();
        try { server.close(); } catch { /* Already closed or never started. */ }
        token.fill(0); readyReject(unavailable());
        // A peer that stopped reading must not keep the app alive.
        const expiry = setTimeout(() => socket?.destroy(), 500); expiry.unref();
    }
    function fail() {
        if (closed) return;
        onStatus({ statusCode: 5, assemblyMs, handoffMs });
        close();
    }
    const aborted = () => close();
    signal?.addEventListener('abort', aborted, { once: true });
    try {
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
        deadline = setTimeout(() => { readyReject(socket && !revisionChecked ? restartRequired() : unavailable()); close(); }, timeoutMs);
        await attach({ game, jar, port: server.address().port, token, signal });
        await ready;
        const current = await inspect(game.pid);
        if (!current || current.createdAt !== game.createdAt || closed) throw unavailable();
    } catch (error) { close(); throw error?.code === 'ENATIVE_RESTART_REQUIRED' ? error : unavailable(); }
    return {
        // camera: 'first' or 'third'; left out, the last one stays. A change sends a new configuration
        // (a new wire epoch, as a resize does) for the same open view.
        configure({ id, size, camera: nextCamera } = {}) {
            if (closed) return;
            if (id !== null && (!Number.isInteger(id) || id < 1 || id > 0x7fffffff)) throw unavailable();
            if (size && (![size.width, size.height].every(n => Number.isInteger(n) && n > 0 && n <= 32768))) throw unavailable();
            if (size) viewport = { width: size.width, height: size.height };
            let plan = quality.resize(viewport);
            if (viewId !== id && id !== null) plan = quality.reset();
            qualityState = plan;
            const wanted = nextCamera === undefined ? camera : nextCamera === 'first' ? 'first' : 'third';
            if (viewId === id && width === plan.width && height === plan.height && camera === wanted) return;
            camera = wanted;
            // Wire generations change on resize and camera changes too; the UI epoch still names the open view.
            if (viewId !== id) { publicSequence = 0; effects = null; sourceMissing = false; }
            viewId = id; enabled = id !== null; width = plan.width; height = plan.height;
            sendConfiguration();
            if (!enabled) { stopQuality(); effects = null; }
            else if (!sourceMissing) startQuality();
        },
        ack(value) {
            if (closed || !pending || value?.epoch !== pending.epoch || value.sequence !== pending.sequence) return;
            pending = null; clearTimeout(ackDeadline);
            if (queued.length) deliver(queued.shift());
        },
        updateState(value) {
            if (!closed && enabled && value?.epoch === viewId) {
                const packet = nativeEffects(epoch, value.effects);
                effects = value.effects.map(pair => [...pair]); effectsAt = now(); socket.write(packet);
            }
        },
        close
    };
}
