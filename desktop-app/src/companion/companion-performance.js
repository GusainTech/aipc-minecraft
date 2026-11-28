// Staging-only synchronous timings. Wrappers retain the original receiver, return value,
// promise identity and exceptions; no arguments or engine state enter diagnostics.
export function instrumentCompanion(body, { now = () => performance.now() } = {}) {
    const game = body?.app?.game, play = body?.app?.runner?.play;
    const vision = game?.observationState?.vision;
    const trace = body?.app?.trace;
    const targets = [[game, 'collectObservation', 'collectMs'], [game, 'recordVisibleBlocks', 'observedBlocksMs'], [game?.observations, 'refresh', 'observationMs'],
        [game, 'nearbyPortals', 'portalScanMs'], [play, 'observe', 'playObserveMs'],
        [play, 'changed', 'playChangedMs'], [play?.experience, 'observe', 'personalObserveMs'], [play, 'persistExperience', 'persistSyncMs'],
        [vision, 'chunk', 'visionChunkMs'], [vision, 'sample', 'visionSampleMs'], [vision, 'send', 'visionPostMs'],
        [trace, 'record', 'traceSyncMs'], [trace, 'referenceDecisionContext', 'traceReferenceMs'], [trace?.blobs, 'encode', 'traceCodecMs'],
        [play, 'modelSnapshot', 'playSnapshotMs'], [body?.app?.runner?.conversation, 'snapshot', 'conversationSnapshotMs']];
    let values = {}, closed = false, previousPose = null, lastMovedAt = now();
    const restore = [];
    const sent = new Map();
    const measure = (target, key, field) => {
        if (!target || typeof target[key] !== 'function') return () => {};
        const original = target[key], owned = Object.hasOwn(target, key);
        function measured(...args) {
            const began = now();
            try { return original.apply(this, args); }
            finally {
                if (!closed) {
                    const duration = now() - began, total = field.replace(/Ms$/, 'TotalMs'), calls = field.replace(/Ms$/, 'Calls');
                    values[field] = Math.max(values[field] ?? 0, duration);
                    values[total] = (values[total] ?? 0) + duration;
                    values[calls] = (values[calls] ?? 0) + 1;
                }
            }
        }
        target[key] = measured;
        return () => { if (target[key] === measured) { if (owned) target[key] = original; else delete target[key]; } };
    };
    for (const [target, key, field] of targets) {
        if (!target || typeof target[key] !== 'function') continue;
        const original = target[key], owned = Object.hasOwn(target, key);
        function measured(...args) {
            const began = now();
            if (target === vision && key === 'send' && typeof args[0]?.key === 'string') {
                sent.set(args[0].key, began);
                while (sent.size > 2) sent.delete(sent.keys().next().value);
            }
            try { return original.apply(this, args); }
            finally {
                if (!closed) {
                    const duration = now() - began, total = field.replace(/Ms$/, 'TotalMs'), calls = field.replace(/Ms$/, 'Calls');
                    values[field] = Math.max(values[field] ?? 0, duration);
                    values[total] = (values[total] ?? 0) + duration;
                    values[calls] = (values[calls] ?? 0) + 1;
                }
            }
        }
        target[key] = measured;
        restore.push(() => { if (target[key] === measured) { if (owned) target[key] = original; else delete target[key]; } });
    }
    if (typeof vision?.worker?.on === 'function' && typeof vision.worker.off === 'function') {
        const received = message => {
            if (closed || message?.type === 'entities' || !sent.has(message?.key)) return;
            values.visionWaitMs = Math.max(values.visionWaitMs ?? 0, now() - sent.get(message.key));
            sent.delete(message.key);
        };
        vision.worker.on('message', received);
        restore.push(() => vision.worker.off('message', received));
    }
    // Pathfinder is loaded lazily. Its first result exposes the live A* context;
    // time subsequent continuation slices without keeping old search contexts.
    const bot = game?.bot;
    if (typeof bot?.on === 'function' && typeof bot.off === 'function') {
        let search, undoSearch = () => {};
        const updated = result => {
            if (closed || result?.context === search) return;
            undoSearch(); search = result?.context;
            undoSearch = measure(search, 'compute', 'pathContinueMs');
        };
        bot.on('path_update', updated);
        restore.push(() => { bot.off('path_update', updated); undoSearch(); search = null; });
    }
    return { sample() {
        if (closed) return;
        try {
            const entity = game?.bot?.entity, p = entity?.position;
            if (!p || ![p.x, p.y, p.z, entity.yaw, entity.pitch].every(Number.isFinite)) { previousPose = null; return; }
            const pose = [p.x, p.y, p.z, entity.yaw, entity.pitch], time = now();
            values.utilityMotionSamples = (values.utilityMotionSamples ?? 0) + 1;
            if (!previousPose) lastMovedAt = time;
            else {
                if (Math.hypot(...pose.slice(0, 3).map((n, i) => n - previousPose[i])) > .0001) {
                    values.utilityPositionChanges = (values.utilityPositionChanges ?? 0) + 1; lastMovedAt = time;
                }
                if (Math.abs(pose[3] - previousPose[3]) > .00001 || Math.abs(pose[4] - previousPose[4]) > .00001)
                    values.utilityAngleChanges = (values.utilityAngleChanges ?? 0) + 1;
            }
            previousPose = pose;
            values.utilityStillMs = Math.max(0, time - lastMovedAt);
            values.utilityActionActive = Number(Boolean(play?.actions?.active));
        } catch { /* Sampling diagnostics must never affect the session. */ }
    }, take() { const result = values; values = {}; return result; },
        close() { if (closed) return; closed = true; for (const undo of restore) undo(); values = {}; previousPose = null; sent.clear(); } };
}
