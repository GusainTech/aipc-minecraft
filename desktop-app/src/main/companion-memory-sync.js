import { MAX_MEMORY_OPS, MEMORY_ROUTES, createMemoryRoutes } from '@companion/protocol';
import { createMemoryCopy, isMemoryOp } from '../companion/memory-ops.js';

// The main process's half of the companion's memory (owner decision 2026-10-19: memory lives on the
// server; the PC keeps it in RAM only). The companion sends every memory file operation here
// (src/companion/memory-tree.js through the companion transport). This keeps a RAM copy, uploads the
// operations to the service in the order the companion made them, and settles each one only after
// the service stored it, so a companion write that waits for its operation waits for the service.
//   - Block knowledge (a cache the companion rebuilds by observing) goes at most every `batchMs`, and
//     only the newest write of that file (design decision D4). Every other operation goes at once.
//   - A connection failure or a 5xx is retried in order with backoff until the sync is closed.
//   - A refusal fails only that operation (memory_conflict, memory_full, an invalid batch).
//   - A session the service no longer has fails everything still queued.
// If the companion process exits, the queue still holds what it sent, so the uploads can finish.

export const MEMORY_SYNC_ERRORS = Object.freeze({
    CLOSED: 'ERR_MEMORY_SYNC_CLOSED',
    ENDED: 'ERR_MEMORY_SESSION_ENDED',
    REFUSED: 'ERR_MEMORY_REFUSED',
    TIMEOUT: 'ERR_MEMORY_SYNC_TIMEOUT'
});
// Base64 bytes per upload; one larger operation still goes alone.
const MAX_BATCH_BYTES = 8 * 1024 * 1024;
const RETRY_MS = Object.freeze([500, 1000, 2000, 5000, 10000]);

export class MemorySyncError extends Error {
    constructor(code, message, cause) {
        super(message, cause ? { cause } : undefined);
        this.name = 'MemorySyncError';
        this.code = code;
    }
}

// upload(ops) sends wire operations ({ seq, op, path, offset?, data? }, see protocol
// isMemoryOpBatch) and resolves to { through }. It rejects with an error carrying `transient`
// (retry), `ended` (the session is gone) or, for a refusal, `through` and `code`.
// onState({ state: 'retrying' | 'ok', attempt }) reports a connection that is failing or back.
export function createMemorySync({ characterId, upload, batchMs = 30000, retryMs = RETRY_MS, maxBatchBytes = MAX_BATCH_BYTES,
    timers = { setTimeout, clearTimeout }, now = Date.now, onState = () => {} }) {
    const routes = createMemoryRoutes(characterId);
    const copy = createMemoryCopy({ routes });
    // Entries in the companion's order: { seq, wire, path, batched, waiters: [{ resolve, reject }] }.
    const queue = [];
    const idle = new Set();
    // uploading: a request is in flight (bounded by its own timeout). answeredAt: when the service last
    // stored or refused a batch. failedAt: the first failed attempt since then, or null. A waiting stop
    // measures its quiet time from the later of the two, and only a first attempt in flight holds it, so
    // retries get the stop's own quiet time and no longer (progress()).
    let running = false, uploading = false, answeredAt = now(), failedAt = null, timer = null, closed = null, attempt = 0, forced = 0;
    const holding = () => uploading && failedAt === null;
    const quietSince = () => failedAt ?? answeredAt;
    // refusal: the service's code for the last write it refused (memory_full, memory_conflict, ...), or 'refused'.
    const counts = { uploads: 0, retries: 0, refused: 0, refusal: null };
    const clearTimer = () => { if (timer) { timers.clearTimeout(timer); timer = null; } };
    const wire = (op) => ({ seq: op.seq, op: op.op, path: op.path, ...(op.op === 'append' ? { offset: op.offset } : {}),
        ...(op.op === 'unlink' ? {} : { data: Buffer.from(op.data.buffer, op.data.byteOffset, op.data.byteLength).toString('base64') }) });
    function settleIdle() {
        if (queue.length || running) return;
        for (const done of idle) done.resolve();
        idle.clear();
    }
    function schedule() {
        if (closed || running) return;
        if (!queue.length) { settleIdle(); return; }
        if (forced || queue.some((entry) => !entry.batched)) { clearTimer(); void send(); return; }
        // Only block knowledge is waiting: it goes at most every batchMs.
        timer ??= timers.setTimeout(() => { timer = null; void send(); }, batchMs);
    }
    // The newest queued write of a block-knowledge file replaces the older queued ones.
    function coalesce() {
        const byPath = new Map();
        for (const entry of queue) if (entry.batched) byPath.set(entry.path, [...(byPath.get(entry.path) ?? []), entry]);
        for (const entries of byPath.values()) {
            if (entries.length < 2 || entries.some((entry) => entry.wire.op === 'append')) continue;
            const newest = entries.at(-1);
            for (const entry of entries.slice(0, -1)) {
                newest.waiters.push(...entry.waiters);
                queue.splice(queue.indexOf(entry), 1);
            }
        }
    }
    function finish(entries, through, failure) {
        const rest = [];
        let failed = false;
        for (const entry of entries) {
            if (entry.seq <= through) for (const waiter of entry.waiters) waiter.resolve();
            else if (failure && !failed) {
                failed = true;
                counts.refused++;
                for (const waiter of entry.waiters) waiter.reject(failure);
            } else rest.push(entry);
        }
        // Operations after a refused one were not applied: they go again, in order.
        queue.unshift(...rest);
    }
    async function send() {
        if (closed || running || !queue.length) return;
        clearTimer();
        coalesce();
        const batch = [];
        let bytes = 0;
        while (queue.length && batch.length < MAX_MEMORY_OPS) {
            const size = (queue[0].wire.data?.length ?? 0) + 128;
            if (batch.length && bytes + size > maxBatchBytes) break;
            batch.push(queue.shift());
            bytes += size;
        }
        running = true;
        uploading = true;
        try {
            let result;
            try { result = await upload(batch.map((entry) => entry.wire)); } finally { uploading = false; }
            answeredAt = now();
            failedAt = null;
            counts.uploads++;
            if (attempt) { attempt = 0; onState({ state: 'ok', attempt: 0 }); }
            finish(batch, Number.isSafeInteger(result?.through) ? result.through : 0, null);
        } catch (error) {
            if (error?.ended) {
                queue.unshift(...batch);
                close(new MemorySyncError(MEMORY_SYNC_ERRORS.ENDED, 'The companion session ended before its memories were stored', error));
            } else if (error?.transient && !closed) {
                queue.unshift(...batch);
                failedAt ??= now();
                counts.retries++;
                onState({ state: 'retrying', attempt: ++attempt });
                await new Promise((resolve) => timers.setTimeout(resolve, retryMs[Math.min(attempt - 1, retryMs.length - 1)]));
            } else if (error?.transient) {
                queue.unshift(...batch);
            } else {
                answeredAt = now();
                failedAt = null;
                counts.refusal = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(error.code) ? error.code : 'refused';
                finish(batch, Number.isSafeInteger(error?.through) ? error.through : 0,
                    new MemorySyncError(MEMORY_SYNC_ERRORS.REFUSED, `The service refused a memory write (${error?.code ?? 'refused'})`, error));
            }
        } finally {
            running = false;
            if (closed) for (const entry of queue.splice(0)) for (const waiter of entry.waiters) waiter.reject(closed);
            schedule();
        }
    }
    function close(error = new MemorySyncError(MEMORY_SYNC_ERRORS.CLOSED, 'Memory uploads stopped')) {
        if (closed) return;
        closed = error;
        clearTimer();
        if (!running) for (const entry of queue.splice(0)) for (const waiter of entry.waiters) waiter.reject(error);
        for (const done of idle) done.reject(error);
        idle.clear();
    }
    return {
        // The session's memory files as the service sent them at start.
        load(files) { copy.load(files); },
        // One operation from the companion ({ seq, op, path, offset?, data: Uint8Array }); resolves once stored.
        submit(op) {
            if (closed) return Promise.reject(closed);
            if (!isMemoryOp(op, routes)) return Promise.reject(new MemorySyncError(MEMORY_SYNC_ERRORS.REFUSED, 'Not a companion memory operation'));
            try { copy.apply(op); } catch (error) { return Promise.reject(error); }
            return new Promise((resolve, reject) => {
                queue.push({ seq: op.seq, wire: wire(op), path: op.path, batched: routes.route(op.path) === MEMORY_ROUTES.BATCHED, waiters: [{ resolve, reject }] });
                schedule();
            });
        },
        // Sends everything now, block knowledge included. With timeoutMs it rejects once no first attempt has been
        // in flight and the service answered none for timeoutMs (the uploads go on): a large final save keeps it
        // waiting while it is stored, and a lost connection still ends it, retries included.
        flush({ timeoutMs = null } = {}) {
            if (closed) return Promise.reject(closed);
            forced++;
            const done = {};
            const settled = new Promise((resolve, reject) => { done.resolve = resolve; done.reject = reject; });
            idle.add(done);
            const started = now();
            let deadline = null;
            const check = () => {
                deadline = null;
                if (!idle.has(done)) return;
                const quiet = holding() ? 0 : now() - Math.max(started, quietSince());
                if (quiet < timeoutMs) { deadline = timers.setTimeout(check, timeoutMs - quiet); return; }
                idle.delete(done);
                done.reject(new MemorySyncError(MEMORY_SYNC_ERRORS.TIMEOUT, 'Memory uploads did not finish in time'));
            };
            if (timeoutMs !== null) deadline = timers.setTimeout(check, timeoutMs);
            schedule();
            return settled.finally(() => { forced--; if (deadline) timers.clearTimeout(deadline); });
        },
        // For a waiting stop: whether a first attempt is in flight (it holds the wait), and since when the uploads
        // are quiet: the service's last answer, or the first failure after it (ms, `now`'s clock).
        progress() { return { uploading: holding(), answeredAt: quietSince() }; },
        close,
        get closed() { return closed; },
        stats() { return { queued: queue.length, running, bytes: copy.bytes, ...counts }; },
        // The RAM copy: path -> bytes, as this session has written them.
        files() { return new Map(copy.files); }
    };
}
