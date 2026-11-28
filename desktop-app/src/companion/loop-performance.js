import { PerformanceObserver, constants, performance } from 'node:perf_hooks';

function observeGc(accept) {
    const observer = new PerformanceObserver(list => accept(list.getEntries()));
    observer.observe({ entryTypes: ['gc'] });
    return () => observer.disconnect();
}
const read = operation => { try { return operation(); } catch { return null; } };

// Diagnostics only: timestamps, CPU/heap counters and GC durations, never game values.
// Process CPU includes workers; thread CPU and ELU describe this event-loop thread.
export function createLoopPerformance({ now = () => performance.now(), timeOrigin = performance.timeOrigin,
    cpu = () => process.cpuUsage(), threadCpu = () => process.threadCpuUsage?.(),
    utilization = () => performance.eventLoopUtilization(), memory = () => process.memoryUsage(),
    observe = observeGc } = {}) {
    let previousAt = now(), windowAt = previousAt, previousCpu = read(cpu), previousThread = read(threadCpu), previousElu = read(utilization);
    let values = {}, closed = false;
    const disconnect = read(() => observe(entries => {
        if (closed) return;
        for (const entry of entries) {
            if (!Number.isFinite(entry.duration) || entry.duration < 0) continue;
            values.gcCalls = (values.gcCalls ?? 0) + 1;
            values.gcTotalMs = (values.gcTotalMs ?? 0) + entry.duration;
            if ((entry.detail?.kind ?? 0) & constants.NODE_PERFORMANCE_GC_MAJOR) values.gcMajorCalls = (values.gcMajorCalls ?? 0) + 1;
            if (entry.duration >= (values.gcMs ?? 0)) {
                values.gcMs = entry.duration;
                if (Number.isFinite(entry.startTime)) {
                    values.gcMaxStartAtMs = timeOrigin + entry.startTime;
                    values.gcMaxEndAtMs = timeOrigin + entry.startTime + entry.duration;
                }
            }
        }
    }));
    const cpuDelta = (next, previous) => next && previous
        ? Math.max(0, next.user - previous.user + next.system - previous.system) / 1000 : null;
    return {
        tick(time = now()) {
            if (closed || !Number.isFinite(time)) return;
            const gap = Math.max(0, time - previousAt);
            for (const limit of [100, 250, 500, 1000]) if (gap > limit) {
                const field = `utilityGapOver${limit}`;
                values[field] = (values[field] ?? 0) + 1;
            }
            if (gap > 100 && gap >= (values.utilityStallMs ?? 0)) Object.assign(values, {
                utilityStallMs: gap, utilityStallStartAtMs: timeOrigin + previousAt, utilityStallEndAtMs: timeOrigin + time
            });
            previousAt = time;
        },
        take() {
            if (closed) return {};
            const at = now(), nextCpu = read(cpu), nextThread = read(threadCpu), nextElu = read(utilization), usage = read(memory);
            const result = { ...values, utilityCpuWindowMs: Math.max(0, at - windowAt) };
            const processMs = cpuDelta(nextCpu, previousCpu), threadMs = cpuDelta(nextThread, previousThread);
            if (processMs !== null) result.utilityCpuMs = processMs;
            if (threadMs !== null) result.utilityThreadCpuMs = threadMs;
            if (nextElu && previousElu) {
                const active = nextElu.active - previousElu.active, idle = nextElu.idle - previousElu.idle;
                // Electron utility processes can expose an unimplemented 0/0 ELU.
                // Missing counters must not make a busy thread look idle.
                if (Number.isFinite(active) && Number.isFinite(idle) && active >= 0 && idle >= 0 && active + idle > 0) {
                    result.utilityLoopActiveMs = active;
                    result.utilityLoopIdleMs = idle;
                }
            }
            for (const [key, field] of [['rss', 'utilityRssMiB'], ['heapUsed', 'utilityHeapUsedMiB'], ['heapTotal', 'utilityHeapTotalMiB'],
                ['external', 'utilityExternalMiB'], ['arrayBuffers', 'utilityArrayBuffersMiB']]) {
                if (Number.isFinite(usage?.[key]) && usage[key] >= 0) result[field] = usage[key] / 1048576;
            }
            previousCpu = nextCpu; previousThread = nextThread; previousElu = nextElu; windowAt = at; values = {};
            return result;
        },
        close() { if (closed) return; closed = true; read(() => disconnect?.()); values = {}; }
    };
}
