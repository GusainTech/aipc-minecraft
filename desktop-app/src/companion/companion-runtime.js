import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createMemoryRoutes } from './memory-routes.js';
import { createMemoryTree } from './memory-tree.js';
import { installFsRouter } from './fs-router.js';
import { createProxyFetch } from './gateway-proxy.js';
import { installChatSplit } from './chat-split.js';
import { installAroHello, loadProtocol } from './aro-hello.js';
import { createPipelinePerformance } from './pipeline-performance.js';
import { createGameChatReplyTiming } from './game-chat-reply-timing.js';
import { installMinecraftDecryption } from './minecraft-decryption.js';
// The service's reasons for pausing Aro that the player should hear about (the companion's protocol-2 codes).
export const PAUSE_REASONS = Object.freeze(['DAILY_ALLOWANCE', 'GLOBAL_DAILY_ALLOWANCE', 'TESTING_PAUSED']);

// The app's companion (owner decision 2026-10-19: the companion runs on the PC, the brain and all
// memory stay on the server). This is the engine's protocol-2 composition (CompanionApp,
// GatewayClient, TraceUploader; the staged entries in scripts/lib/companion-staging.js), with these changes:
//   - the data root is the virtual memory tree, so the companion's persistence writes nothing to
//     disk and every memory file reaches the server through the main process;
//   - the GatewayClient's requests go over the transport, and the main process adds the
//     device token, so the companion never holds it;
//   - a chat line too long for one game message is cut between words (chat-split.js);
//   - schematics the player drops into the app are kept in memory (the engine's schematic shelf)
//     for its build_schematic action;
//   - on a modded world with the Helper bridge, the join answers the bridge's aro:hello question
//     (aro-hello.js); nothing the engine decides or sees changes;
//   - with canRename (the inviting player's own world, not Rival Mode), the engine's set_my_name saves a name
//     the player gave Aro in game through the main process, as the app's Name field saves it.
// Session start reaches the engine immediately, including reflex setup before its first decision.

export const TESTER_ID = 'aro';
const STATUS_FIELDS = ['connection', 'last_error', 'message_count', 'queue', 'processing', 'next_check_at'];
const RECONNECT_DELAYS_MS = [500, 1500, 3000];
const RECONNECT_WINDOW_MS = 25000;
const WORLD_PROBE_INTERVAL_MS = 1000;
const NETWORK_FAULTS = new Set(['ECONNABORTED', 'ETIMEDOUT', 'ENETRESET', 'ERR_SOCKET_CLOSED']);
const KEEPALIVE_TIMEOUT = /^client timed out after \d+ milliseconds$/;
const SAFE_ID = /^[a-z][a-z0-9_-]{0,47}$/;
const HELLO_SECRET = /^[0-9a-f]{64}$/;
// A friend's Aro in a host's world plays under the numbered name the Aro server gave it (aro2, aro3, ...).
const MINECRAFT_NAME = /^[A-Za-z0-9_]{3,16}$/;
// The engine's schematic shelf in the staged tree (engine/action/player-app/litematic.js).
export const SCHEMATIC_MODULE = 'action/player-app/litematic.js';

function checkOptions({ companionSourceDir, root, characterId, world, port, serviceBase, hello, minecraftUsername }) {
    if (!path.isAbsolute(companionSourceDir ?? '') || !path.isAbsolute(root ?? '')) throw new Error('The companion needs absolute source and memory roots');
    if (!SAFE_ID.test(characterId ?? '') || !SAFE_ID.test(world?.id ?? '')) throw new Error('Invalid character or world id');
    if (typeof world.name !== 'string' || !world.name || world.name.length > 128) throw new Error('Invalid world name');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid world port');
    if (typeof serviceBase !== 'string' || !/^(?:https:\/\/|http:\/\/127\.0\.0\.1:\d+\/)/.test(serviceBase)) throw new Error('Invalid service address');
    if (hello !== undefined && !HELLO_SECRET.test(hello)) throw new Error('Invalid world secret');
    if (minecraftUsername !== undefined && !MINECRAFT_NAME.test(minecraftUsername)) throw new Error('Invalid Minecraft name');
}

// Everything the companion process can do before it has a session (2026-11-23, a player's first invite waited
// 26-141 s before Aro began to connect, while the process started and read the engine): the RAM memory tree
// under the session's root with the fs router, so no write reaches the disk from here on; Minecraft decryption,
// which must come before the protocol client loads; and the engine's modules. The main process asks for it when
// a world is listed, before the player invites, and the start then finds it done (prepared).
export async function prepareCompanion({ companionSourceDir, root, characterId, transport }) {
    if (!path.isAbsolute(companionSourceDir ?? '') || !path.isAbsolute(root ?? '')) throw new Error('The companion needs absolute source and memory roots');
    if (!SAFE_ID.test(characterId ?? '')) throw new Error('Invalid character id');
    const routes = createMemoryRoutes(characterId);
    const tree = createMemoryTree({ root, routes, sink: { submit: (op) => transport.request('memory-op', { op }) } });
    const router = installFsRouter({ tree });
    try {
        // Aro's own connection also receives terrain while the view is closed.
        installMinecraftDecryption(companionSourceDir);
        const load = (rel) => import(pathToFileURL(path.join(companionSourceDir, ...rel.split('/'))).href);
        const [{ CompanionApp }, { Conversation }, { GatewayClient }, { TraceUploader }, { createSchematicShelf }] = await Promise.all([
            load('runtime/player-app/app.js'), load('conversation/conversation.js'), load('decision/player-app/remote-llm.js'),
            load('runtime/player-app/trace-upload.js'), load(SCHEMATIC_MODULE)]);
        return { companionSourceDir, root, characterId, tree, router,
            modules: { CompanionApp, Conversation, GatewayClient, TraceUploader, createSchematicShelf } };
    } catch (error) {
        router.uninstall();
        throw error;
    }
}

export async function startCompanion(options) {
    checkOptions(options);
    const { companionSourceDir, root, characterId, world, port, serviceBase, files = [], transport, gameFactory = null, now = Date.now, hello,
        minecraftUsername, protocolLoader = loadProtocol, signal, canRename = false, canReconnect = false, onReconnected = () => {} } = options;
    signal?.throwIfAborted();
    // A prepared process serves only the session it was prepared for.
    if (options.prepared && (options.prepared.root !== root || options.prepared.characterId !== characterId
        || options.prepared.companionSourceDir !== companionSourceDir)) throw new Error('The companion was prepared for another session');
    const prepared = options.prepared ?? await prepareCompanion({ companionSourceDir, root, characterId, transport });
    const { tree, router } = prepared;
    const { CompanionApp, Conversation, GatewayClient, TraceUploader, createSchematicShelf } = prepared.modules;
    tree.load(files);
    transport.send('progress', { stage: 'loaded' });
    const recoveryAbort = new AbortController();
    let eligible = false, transportLost = false, recovery = null, stopping = null;
    const sendStatus = value => transport.send('status', { status: Object.fromEntries(STATUS_FIELDS.map((field) => [field, value?.[field] ?? null])) });
    async function recoverWorld() {
        const retrySignal = AbortSignal.any([recoveryAbort.signal, AbortSignal.timeout(RECONNECT_WINDOW_MS)]);
        transport.send('world-reconnect', { state: 'reconnecting' });
        try {
            for (const wait of RECONNECT_DELAYS_MS) {
                await delay(wait, undefined, { signal: retrySignal });
                let check = await transport.request('check-reconnect-world', {}, { signal: retrySignal });
                // No join has been attempted yet. A paused Minecraft server can take
                // longer to answer a status ping than the backoff between actual joins.
                while (check === 'retry') {
                    await delay(WORLD_PROBE_INTERVAL_MS, undefined, { signal: retrySignal });
                    check = await transport.request('check-reconnect-world', {}, { signal: retrySignal });
                }
                if (check !== 'open') return 'closed';
                try {
                    await app.invite(characterId, port, app.pipelineFile, world.id, { signal: retrySignal });
                    return 'reconnected';
                } catch (error) {
                    if (retrySignal.aborted || error?.code === 'MINECRAFT_KICKED' || /^Minecraft rejected the invitation:/i.test(error?.message ?? '')) break;
                }
            }
        } catch { /* the lifetime signal or main process ended */ }
        return 'failed';
    }
    let app = null, uploader = null, shelf = null, uninstallChatSplit = () => {}, uninstallHello = () => {};
    const pipelinePerformance = options.performanceDiagnostics === true
        ? createPipelinePerformance({ emit: metrics => transport.send('performance', { pipeline: true, metrics }) }) : null;
    const responseTiming = options.measureResponse === true
        ? createGameChatReplyTiming(metrics => transport.send('game-chat-reply-timing', { metrics })) : null;
    try {
        signal?.throwIfAborted();
        // The world list exists only for this session: the companion resolves the world key given at invite.
        tree.mkdirSync(path.join(root, 'data'), { recursive: true });
        await tree.writeFile(path.join(root, 'data', 'worlds.json'), JSON.stringify([{ id: world.id, name: world.name, save_path: null }]));
        signal?.throwIfAborted();
        shelf = createSchematicShelf();
        uninstallChatSplit = installChatSplit(Conversation);
        // Before CompanionApp: its game creates the minecraft-protocol client at join time.
        if (hello) {
            try {
                const { protocol, bodyData } = protocolLoader(companionSourceDir);
                uninstallHello = installAroHello(protocol, { secret: hello, bodyData });
            } catch { /* without the answer the bridge lets Aro in unmarked, as before */ }
        }
        const gateway = new GatewayClient({ url: serviceBase, protocol: 2, fetchImpl: createProxyFetch(transport, { base: serviceBase,
            diagnostics: Boolean(pipelinePerformance || responseTiming), onDecisionTiming: (id, metrics) => {
                pipelinePerformance?.network(id, metrics);
                responseTiming?.network(id, metrics);
            } }),
            // The real token stays in the main process; GatewayClient only needs to know it is signed in.
            credentials: { token: 'held-by-the-main-process', tester_id: TESTER_ID, expires_at: new Date(now() + 7 * 24 * 3600 * 1000).toISOString() } });
        // The service configuration (public pipeline, character id and name) comes first: CompanionApp.init reads it.
        await gateway.account();
        signal?.throwIfAborted();
        app = await new CompanionApp(companionSourceDir, { dataRoot: root, remoteConfiguration: () => gateway.configuration,
            hasLLMAccess: (provider) => provider === 'openai' && gateway.ready, llmFactory: (_key, provider) => gateway.llm(provider),
            ...(gameFactory ? { game: gameFactory() } : {}), ...(shelf ? { schematics: shelf } : {}),
            ...(minecraftUsername ? { minecraftUsername } : {}),
            // An engine pinned before set_my_name ignores the option.
            ...(canRename === true ? { saveMyName: (name) => transport.request('aro-name', { name }) } : {}) }).init();
        signal?.throwIfAborted();
        transport.send('progress', { stage: 'configured' });
        // Tell the main process why the companion is about to leave, so the player is not left guessing.
        // pauseReason is the service's code when it paused Aro (a play limit or maintenance), else unset.
        gateway.onUnavailable = (reason) => {
            recoveryAbort.abort();
            transport.send('service-lost', { pause: PAUSE_REASONS.includes(gateway.pauseReason) ? gateway.pauseReason : null });
            app.endConnection('Model connection uncertain', new Error(reason));
        };
        const markTransportLost = () => {
            if (eligible && !recovery && !recoveryAbort.signal.aborted) transportLost = true;
        };
        app.game.on('disconnected', (_reason, error) => {
            if (error?.code !== 'MINECRAFT_KICKED') markTransportLost();
        });
        app.game.on('fault', error => {
            if (NETWORK_FAULTS.has(error?.code) || KEEPALIVE_TIMEOUT.test(error?.message ?? '')) markTransportLost();
        });
        uploader = new TraceUploader({ directory: path.join(root, 'trace-outbox'), gateway });
        app.on('broadcast', (event, value) => {
            if (event === 'trace') {
                pipelinePerformance?.trace(value);
                responseTiming?.trace(value);
                void uploader.enqueue(value, TESTER_ID);
            }
            else if (event === 'status' && !recovery) {
                if (value.connection !== 'disconnected' || !transportLost || recoveryAbort.signal.aborted) { sendStatus(value); return; }
                transportLost = false;
                recovery = recoverWorld();
                void recovery.then((state) => {
                    recovery = null;
                    if (stopping) return;
                    transport.send('world-reconnect', { state });
                    if (state === 'reconnected') {
                        try { onReconnected(); } catch { /* Aro's view does not own the game connection. */ }
                    }
                    sendStatus(app.status);
                });
            }
        });
        uploader.start();
        await app.invite(characterId, port, app.pipelineFile, world.id, { signal,
            ...(options.nemesisOpponent ? { nemesisOpponent: options.nemesisOpponent,
                beforePlay: () => transport.request('nemesis-spawn', {}, { signal }) } : {}) });
        eligible = canReconnect && !options.nemesisOpponent;
    } catch (error) {
        pipelinePerformance?.close();
        responseTiming?.close();
        await uploader?.stop().catch(() => {});
        await app?.shutdown().catch(() => {});
        uninstallHello();
        uninstallChatSplit();
        router.uninstall();
        throw error;
    }
    // The companion's own leave order (finishSession), then the trace outbox, then every memory upload.
    function stop() {
        stopping ??= (async () => {
            recoveryAbort.abort();
            await recovery;
            let failure = null;
            try { await app.shutdown(); } catch (error) { failure = error; }
            await uploader.stop().catch(() => {});
            try { await tree.flush(); } catch (error) { failure ??= error; }
            uninstallHello();
            uninstallChatSplit();
            pipelinePerformance?.close();
            responseTiming?.close();
            router.uninstall();
            return { saved: !failure, error: failure ? { code: typeof failure.code === 'string' ? failure.code : 'ERR_COMPANION_SAVE', message: String(failure.message).slice(0, 300) } : null };
        })();
        return stopping;
    }
    // A .litematic file from the main process; read at once, so a broken one is refused now.
    function addSchematic(name, bytes) {
        if (!shelf) return { ok: false, error: { code: 'ERR_SCHEMATICS_UNSUPPORTED', message: 'This version of Aro cannot build schematics yet.' } };
        try { return { ok: true, summary: shelf.add(name, bytes) }; }
        catch (error) { return { ok: false, error: { code: 'ERR_SCHEMATIC_UNREADABLE', message: String(error?.message ?? error).slice(0, 300) } }; }
    }
    return { app, tree, uploader, stop, addSchematic, refusals: router.refusals };
}
