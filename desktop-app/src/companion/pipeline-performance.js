// Consume existing trace metadata only. Opaque correlation keys stay in these bounded RAM maps;
// emitted snapshots contain a local ordinal, numeric timestamps and durations, never trace bodies.
export function createPipelinePerformance({ emit = () => {} } = {}) {
    const flows = new Map(), requests = new Map(), actions = new Map();
    let sequence = 0, applying = null, closed = false;
    const put = (map, key, value) => { map.set(key, value); while (map.size > 32) map.delete(map.keys().next().value); };
    const send = flow => { if (flow && !closed) { try { emit({ ...flow }); } catch { /* Diagnostics never affect play. */ } } };
    function trace(record) {
        if (closed || !record || typeof record !== 'object') return;
        const time = Date.parse(record.timestamp);
        if (!Number.isFinite(time)) return;
        if (record.kind === 'run_started' && typeof record.run_id === 'string') {
            const flow = { pipelineSequence: ++sequence, flowStartAtMs: time, gatewayCalls: 0 };
            put(flows, record.run_id, flow); send(flow); return;
        }
        const flow = flows.get(record.run_id);
        if (flow) {
            if (record.kind === 'step_started' && record.node === 'prepare_observation') flow.observeStartAtMs = time;
            if (record.kind === 'step_completed' && record.node === 'prepare_observation') {
                flow.observeEndAtMs = time;
                if (Number.isFinite(record.duration_ms)) flow.prepareObservationMs = record.duration_ms;
                const status = { ready: 1, timeout: 2, skipped: 3, unavailable: 4 }[record.output?.status];
                if (typeof status === 'number') flow.observationStatus = status;
                const waited = record.output?.waited_ms;
                if (typeof waited === 'number' && Number.isFinite(waited) && waited >= 0) flow.observationWaitMs = waited;
            }
            if (record.kind === 'gateway_request' && typeof record.request_id === 'string') {
                flow.gatewayCalls++;
                flow.inferenceStartAtMs ??= time;
                flow.lastRequestAtMs = time;
                put(requests, record.request_id, { flow, values: {} });
            }
            if (record.kind === 'gateway_response') flow.inferenceEndAtMs = time;
            if (record.kind === 'step_started' && record.node === 'apply_play_decision') {
                flow.applyStartAtMs = time; applying = flow;
            }
            if (record.kind === 'step_completed' && record.node === 'apply_play_decision') {
                flow.applyEndAtMs = time; if (applying === flow) applying = null;
            }
            if (['run_completed', 'run_cancelled', 'run_failed'].includes(record.kind)) {
                flow.flowEndAtMs = time;
                flow.flowStatus = record.kind === 'run_completed' ? 1 : record.kind === 'run_cancelled' ? 2 : 3;
                if (applying === flow) applying = null;
            }
            if (['gateway_request', 'gateway_response', 'run_completed', 'run_cancelled', 'run_failed'].includes(record.kind)
                || ['step_started', 'step_completed'].includes(record.kind) && ['prepare_observation', 'apply_play_decision'].includes(record.node)) send(flow);
        }
        if (record.kind === 'play_action_queued' && applying && (record.action?.origin === null || record.action?.origin === undefined) && typeof record.action?.id === 'string') {
            put(actions, record.action.id, applying);
        }
        if (record.kind === 'play_action_started') {
            const owner = actions.get(record.action?.id);
            if (owner && owner.firstActionAtMs === undefined) { owner.firstActionAtMs = time; send(owner); }
        }
    }
    return { trace,
        network(requestId, values) {
            const request = requests.get(requestId), flow = request?.flow;
            if (!flow || closed) return;
            for (const key of ['httpWaitMs', 'httpStartAtMs', 'httpEndAtMs', 'serverWaitMs', 'serverTotalMs', 'queueWaitMs', 'upstreamWaitMs', 'upstreamCalls']) {
                const number = values?.[key];
                if (typeof number !== 'number' || !Number.isFinite(number) || number < 0) continue;
                if (key === 'httpStartAtMs') flow[key] = Math.min(flow[key] ?? number, number);
                else if (key === 'httpEndAtMs') flow[key] = Math.max(flow[key] ?? number, number);
                else flow[key] = (flow[key] ?? 0) + number - (request.values[key] ?? 0);
                request.values[key] = number;
            }
            send(flow);
        },
        close() { closed = true; flows.clear(); requests.clear(); actions.clear(); applying = null; }
    };
}
