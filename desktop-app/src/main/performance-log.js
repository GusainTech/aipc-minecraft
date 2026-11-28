import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { VIEW_RENDER_SOURCE } from '../core/native-view-wire.js';

const VIEW_FRAME_COUNTERS = new Map([[VIEW_RENDER_SOURCE.ATTACHED, 'viewAttachedFrames'], [VIEW_RENDER_SOURCE.ARO, 'viewAroFrames']]);

// Only these bounded numeric measurements may cross into the local diagnostic file.
export const PERFORMANCE_FIELDS = Object.freeze([...new Set([
    ...['statusCode', 'renderMs', 'readbackMs', 'transmitMs', 'primaryFrameMs', 'sourceGapMs', 'frames', 'frameBytes',
        'captured', 'primaryRestores', 'errors', 'renderCalls', 'transformMask', 'failureStage', 'readbackBusy',
        'primaryGapMs', 'ackWaitMs', 'skipReadback', 'skipDeadline', 'skipAck', 'extraPolls', 'assemblyMs', 'handoffMs',
        'sendBufferBytes', 'receiveHighWaterBytes', 'captureWidth', 'captureHeight', 'pixelBudget']
        .map(field => `native${field[0].toUpperCase()}${field.slice(1)}`),
    'fps', 'updates', 'motionFps', 'frameMs', 'maxFrameGapMs', 'packetGapMs', 'sourceGapMs', 'sampleMs', 'packetAgeMs',
    'frameIntervalMedianMs', 'frameIntervalP95Ms', 'frameIntervalP99Ms',
    'renderMs', 'meshPostMs', 'meshWaitMs', 'meshUploadMs', 'rafWaitMs', 'terrainUpdates', 'actorCount',
    'utilityLagMs', 'collectMs', 'observationMs', 'playObserveMs', 'playChangedMs', 'persistSyncMs', 'portalScanMs', 'elapsedMs',
    'transportMs', 'playbackAgeMs', 'underrunTracks', 'utilityWindowMs', 'visionWaitMs',
    'utilityCpuWindowMs', 'utilityCpuMs', 'utilityThreadCpuMs', 'utilityLoopActiveMs', 'utilityLoopIdleMs',
    'utilityRssMiB', 'utilityHeapUsedMiB', 'utilityHeapTotalMiB', 'utilityExternalMiB', 'utilityArrayBuffersMiB',
    'utilityMotionSamples', 'utilityPositionChanges', 'utilityAngleChanges', 'utilityStillMs', 'utilityActionActive',
    'gcCalls', 'gcMajorCalls', 'gcTotalMs', 'gcMs', 'gcMaxStartAtMs', 'gcMaxEndAtMs',
    ...['draw', 'input', 'utility'].flatMap(stage => [
        ...[100, 250, 500, 1000].map(limit => `${stage}GapOver${limit}`),
        `${stage}StallMs`, `${stage}StallStartAtMs`, `${stage}StallEndAtMs`
    ]),
    ...['collect', 'observedBlocks', 'observation', 'playObserve', 'playChanged', 'persistSync', 'portalScan', 'personalObserve', 'visionChunk', 'visionSample', 'visionPost',
        'traceSync', 'traceReference', 'traceCodec', 'playSnapshot', 'conversationSnapshot', 'pathContinue']
        .flatMap(phase => [`${phase}Ms`, `${phase}TotalMs`, `${phase}Calls`])
])]);
export const PIPELINE_FIELDS = Object.freeze(['pipelineSequence', 'flowStartAtMs', 'observeStartAtMs', 'observeEndAtMs', 'prepareObservationMs',
    'observationStatus', 'observationWaitMs',
    'inferenceStartAtMs', 'lastRequestAtMs', 'inferenceEndAtMs', 'applyStartAtMs', 'applyEndAtMs', 'firstActionAtMs', 'flowEndAtMs',
    'flowStatus', 'gatewayCalls', 'httpWaitMs', 'httpStartAtMs', 'httpEndAtMs', 'serverWaitMs', 'serverTotalMs', 'queueWaitMs', 'upstreamWaitMs', 'upstreamCalls']);
const LATEST = new Set(['fps', 'updates', 'motionFps', 'actorCount', 'packetAgeMs', 'transportMs', 'playbackAgeMs', 'underrunTracks', 'utilityActionActive', 'utilityStillMs',
    'nativeCaptureWidth', 'nativeCaptureHeight', 'nativePixelBudget',
    'utilityRssMiB', 'utilityHeapUsedMiB', 'utilityHeapTotalMiB', 'utilityExternalMiB', 'utilityArrayBuffersMiB']);
const ADDITIVE = new Set(['utilityWindowMs', 'utilityCpuWindowMs', 'utilityCpuMs', 'utilityThreadCpuMs', 'utilityLoopActiveMs', 'utilityLoopIdleMs',
    'utilityMotionSamples', 'utilityPositionChanges', 'utilityAngleChanges', 'nativeSkipReadback', 'nativeSkipDeadline', 'nativeSkipAck', 'nativeExtraPolls']);
const INTERVALS = [...['draw', 'input', 'utility'].map(stage => [`${stage}StallMs`, `${stage}StallStartAtMs`, `${stage}StallEndAtMs`]),
    ['gcMs', 'gcMaxStartAtMs', 'gcMaxEndAtMs']];
const INTERVAL_FIELDS = new Set(INTERVALS.flat());
function injectedTempDirectory(directory) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) return false;
    try {
        const stat = fsSync.lstatSync(directory);
        const relative = path.relative(fsSync.realpathSync(os.tmpdir()), fsSync.realpathSync(directory));
        return stat.isDirectory() && !stat.isSymbolicLink() && relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
    } catch { return false; }
}
export function numericPerformance(value) {
    const result = {};
    if (!value || typeof value !== 'object') return result;
    for (const key of PERFORMANCE_FIELDS) {
        const number = value[key];
        if (typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= (key.endsWith('AtMs') ? 1e15 : 1e9)) result[key] = Math.round(number * 1000) / 1000;
    }
    return result;
}

export function createStagingPerformanceLog({ appName, appVersion = '', mode = {}, localAppData, directory = null,
    maxBytes = 512 * 1024, fileCount = 3, now = Date.now, intervalMs = 1000 } = {}) {
    const isolated = mode.smoke || mode.test || mode.e2e;
    const enabled = appName === 'Aro Staging' && (isolated ? injectedTempDirectory(directory) : typeof localAppData === 'string' && path.isAbsolute(localAppData));
    const folder = enabled ? isolated ? path.resolve(directory) : path.join(localAppData, 'Aro', 'diagnostics', 'staging') : null;
    maxBytes = Math.max(4096, Math.min(1024 * 1024, maxBytes));
    fileCount = Math.max(1, Math.min(5, Math.floor(fileCount)));
    const version = typeof appVersion === 'string' && appVersion.length <= 64 && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(appVersion) ? appVersion : null;
    let pending = {}, writing = null, closed = false, failures = 0, written = 0, active = false, changed = false;
    const pipelines = new Map();
    let lastRendererAt = null, activeAt = now(), rendererReports = 0;
    const filename = index => path.join(folder, index ? `performance.${index}.jsonl` : 'performance.jsonl');
    async function flush() {
        if (!enabled || writing || !active && !changed && !Object.keys(pending).length && !pipelines.size) return;
        const atMs = now();
        const record = { version: 1, ...(version ? { appVersion: version } : {}), atMs, viewActive: Number(active), rendererReports,
            rendererAgeMs: Math.max(0, atMs - (lastRendererAt ?? activeAt)), ...pending };
        const records = [...pipelines.values()].map(value => ({ version: 1, ...(version ? { appVersion: version } : {}), atMs, viewActive: Number(active), ...value }));
        pipelines.clear();
        if (active || changed || Object.keys(pending).length) records.unshift(record);
        pending = {};
        changed = false;
        writing = (async () => {
            await fs.mkdir(folder, { recursive: true });
            for (const record of records) {
                const line = JSON.stringify(record) + '\n';
                const lineBytes = Buffer.byteLength(line);
                // Custom small test budgets must remain hard bounds too. A single
                // expanded numeric row cannot be made safe by rotating files.
                if (lineBytes > maxBytes) { failures++; continue; }
                const size = await fs.stat(filename(0)).then(stat => stat.size, error => { if (error.code === 'ENOENT') return 0; throw error; });
                if (size + lineBytes > maxBytes) {
                    await fs.rm(filename(fileCount - 1), { force: true });
                    for (let index = fileCount - 2; index >= 0; index--) {
                        await fs.rename(filename(index), filename(index + 1)).catch(error => { if (error.code !== 'ENOENT') throw error; });
                    }
                }
                await fs.appendFile(filename(0), line, 'utf8');
                written++;
            }
        })().catch(() => { failures++; }).finally(() => { writing = null; });
        await writing;
    }
    const timer = enabled ? setInterval(() => { void flush(); }, Math.max(1000, intervalMs)) : null;
    timer?.unref();
    return {
        enabled,
        setActive(value) { if (enabled && !closed) { active = value === true; changed = true; if (active) { activeAt = now(); lastRendererAt = null; } } },
        recordViewFrame(source) {
            if (!enabled || closed || !active) return;
            const key = VIEW_FRAME_COUNTERS.get(source);
            if (!key) return;
            pending.viewRenderSource = source;
            pending[key] = (pending[key] ?? 0) + 1;
        },
        record(value, { renderer = false } = {}) {
            if (!enabled || closed) return;
            if (renderer) { lastRendererAt = now(); rendererReports++; }
            const safe = numericPerformance(value);
            for (const [duration, ...times] of INTERVALS) if (safe[duration] !== undefined && safe[duration] >= (pending[duration] ?? 0)) {
                pending[duration] = safe[duration];
                for (const field of times) { if (safe[field] === undefined) delete pending[field]; else pending[field] = safe[field]; }
            }
            for (const [key, number] of Object.entries(safe)) {
                if (INTERVAL_FIELDS.has(key)) continue;
                const sum = key.endsWith('TotalMs') || key.endsWith('Calls') || ADDITIVE.has(key) || /GapOver(?:100|250|500|1000)$/.test(key);
                pending[key] = sum ? (pending[key] ?? 0) + number : LATEST.has(key) ? number : Math.max(pending[key] ?? 0, number);
            }
        },
        recordPipeline(value) {
            if (!enabled || closed || !Number.isSafeInteger(value?.pipelineSequence) || value.pipelineSequence < 1) return;
            const safe = {};
            for (const key of PIPELINE_FIELDS) {
                const number = value[key];
                if (typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= (key.endsWith('AtMs') ? 1e15 : 1e9)) safe[key] = Math.round(number * 1000) / 1000;
            }
            pipelines.set(safe.pipelineSequence, safe);
            while (pipelines.size > 32) pipelines.delete(pipelines.keys().next().value);
        },
        get state() { return { written, failures, pendingFields: Object.keys(pending).length, pendingPipelines: pipelines.size }; },
        async close() {
            closed = true; clearInterval(timer);
            let timeout;
            await Promise.race([(async () => { await writing; await flush(); })(),
                new Promise(resolve => { timeout = setTimeout(resolve, 1000); timeout.unref(); })]);
            clearTimeout(timeout);
        },
        flush
    };
}
