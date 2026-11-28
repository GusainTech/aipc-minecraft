import { GAME_RESPONSE_MAX_MS } from '@companion/protocol';

const MAX_PENDING = 32;

export function createGameChatReplyTiming(emit) {
    const chats = [], flows = new Map(), calls = new Map();
    function remember(map, key, value) {
        map.set(key, value);
        if (map.size > MAX_PENDING) map.delete(map.keys().next().value);
    }
    function breakdown(flow, heardAt) {
        if (!flow.calls.length) return null;
        let previous = heardAt, preparation = 0, connection = 0, queue = 0, server = 0, gateway = 0, provider = 0;
        for (const call of flow.calls) {
            if (!call.finished || call.started < previous || call.finished > flow.replyAt || call.replayed) return;
            const roundTrip = call.finished - call.started;
            const m = call.timing;
            if (!m || ![m.serverTotalMs, m.queueWaitMs, m.upstreamWaitMs, m.providerWaitMs].every(Number.isFinite)
                || m.serverTotalMs > roundTrip + 5 || m.queueWaitMs + m.upstreamWaitMs > m.serverTotalMs + 5
                || m.providerWaitMs > m.upstreamWaitMs + 5) return;
            const serverTotal = Math.min(roundTrip, Math.round(m.serverTotalMs));
            const serverQueue = Math.min(serverTotal, Math.round(m.queueWaitMs));
            const modelTime = Math.min(serverTotal - serverQueue, Math.round(m.upstreamWaitMs));
            const providerTime = Math.min(modelTime, Math.round(m.providerWaitMs));
            preparation += call.started - previous;
            connection += roundTrip - serverTotal;
            queue += serverQueue;
            server += serverTotal - serverQueue - modelTime;
            gateway += modelTime - providerTime;
            provider += providerTime;
            previous = call.finished;
        }
        return { prepare_ms: preparation, connection_ms: connection, queue_ms: queue, server_ms: server,
            gateway_ms: gateway, openai_ms: provider, reply_ms: flow.replyAt - previous };
    }
    function finish(flow) {
        if (!flow.chatTriggered || !flow.replyAt) return;
        const chat = chats.findLast(({ at, sender, text }) => at <= flow.started && at >= flow.started - GAME_RESPONSE_MAX_MS
            && sender === flow.sender && text === flow.text);
        if (!chat) return;
        flows.delete(flow.id);
        if (chat.measured) return;
        const total = flow.replyAt - chat.at;
        if (total <= 0 || total > GAME_RESPONSE_MAX_MS) return;
        chat.measured = true;
        emit({ response_ms: total, ...breakdown(flow, chat.at) });
    }
    function trace(record) {
        const at = Date.parse(record?.timestamp);
        if (!Number.isFinite(at)) return;
        const { kind, node, run_id: id, request_id: requestId } = record;
        if (kind === 'conversation_received') {
            const { at: received, speaker, text } = record.message ?? {};
            const messageAt = Date.parse(received);
            if (!Number.isFinite(messageAt) || typeof speaker !== 'string' || typeof text !== 'string') return;
            chats.push({ at: messageAt, sender: speaker, text });
            if (chats.length > MAX_PENDING) chats.shift();
            for (const flow of flows.values()) finish(flow);
            return;
        }
        if (kind === 'run_started' && typeof record.input?.sender === 'string' && typeof record.input.text === 'string') {
            remember(flows, id, { id, started: at, sender: record.input.sender, text: record.input.text, calls: [] });
            return;
        }
        const flow = flows.get(id);
        if (flow && kind === 'step_started' && node === 'on_chat') flow.chatTriggered = true;
        if (flow && kind === 'gateway_request' && typeof requestId === 'string' && flow.calls.length < 8) {
            const call = { started: at };
            flow.calls.push(call);
            remember(calls, requestId, call);
        }
        if (kind === 'gateway_response' && record.status === 200) {
            const call = calls.get(requestId);
            if (call) call.finished = at;
            calls.delete(requestId);
        }
        // speak() records this after the Minecraft server broadcasts the first reply back to the engine.
        if (flow && kind === 'conversation_sent' && node === 'speak' && !flow.replyAt) {
            flow.replyAt = at;
            finish(flow);
        }
    }
    return {
        trace,
        network(id, timing) {
            const call = calls.get(id);
            if (call) { call.timing = timing; call.replayed = timing.replayed; }
        },
        close() { chats.length = 0; flows.clear(); calls.clear(); }
    };
}
