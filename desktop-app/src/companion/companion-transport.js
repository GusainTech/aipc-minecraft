// Messages between the companion (an Electron utility process) and the Desktop main process.
// A request carries an id and waits for { type: 'reply', id, ok, value | error }; a plain
// message needs no answer. Requests from the companion: 'memory-op' (store one memory file
// operation on the server), 'fetch' (a companion service request the main process sends
// with the device token) and 'aro-name' (set_my_name: save the name the inviting player gave Aro in game
// on the account, answered { ok, name } or { ok: false, code }). The companion never holds the token.

export const TRANSPORT_REQUESTS = Object.freeze(['memory-op', 'fetch', 'nemesis-spawn', 'aro-name', 'check-reconnect-world']);
// 'hello' tells the main process the companion listens, so it can send 'start'.
// service-lost: the companion is leaving the world because the Aro service stopped answering; `pause`
// names the service's reason when it gave one (DAILY_ALLOWANCE, GLOBAL_DAILY_ALLOWANCE, TESTING_PAUSED).
// schematic: the answer to the main process's { type: 'schematic', name, bytes } (a .litematic file the
// player dropped into the app): { name, ok, summary } or { name, ok: false, error }.
// aro-view: a local preview frame for the currently subscribed mini window.
// preloaded / preload-failed: the answer to { type: 'preload' } (companion-runtime.js prepareCompanion).
// progress: how far the start is, { stage: 'loaded' } (the engine's modules are in) and { stage: 'configured' }
// (the service's configuration and the engine's init are done; joining the game comes next).
export const TRANSPORT_EVENTS = Object.freeze(['hello', 'ready', 'status', 'stopped', 'failed', 'service-lost', 'schematic', 'aro-view',
    'performance', 'game-chat-reply-timing', 'preloaded', 'preload-failed', 'progress', 'world-reconnect']);
// A schematic file the companion takes from the main process: its name and at most this many bytes.
export const SCHEMATIC_NAME_MAX = 200;
export const SCHEMATIC_BYTES_MAX = 16 * 1024 * 1024;
export const isSchematicFile = (name, bytes) => typeof name === 'string' && name.length > 0 && name.length <= SCHEMATIC_NAME_MAX && /\.litematic$/i.test(name) && !/[\\/]/.test(name)
    && bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= SCHEMATIC_BYTES_MAX;
// 'failed' keeps more of the companion's error than other messages: a world's kick reason arrives as NBT
// JSON, and the main process reads it to tell the player why Aro could not join (src/core/join-failure.js).
export const START_ERROR_MAX = 2000;

export class CompanionTransportError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'CompanionTransportError';
        this.code = code;
    }
}

export function createTransport({ post, timeoutMs = 120000 }) {
    let next = 0;
    let closed = null;
    const pending = new Map();
    function request(type, payload = {}, { signal } = {}) {
        if (!TRANSPORT_REQUESTS.includes(type)) return Promise.reject(new CompanionTransportError('ERR_COMPANION_REQUEST', `Unknown companion request: ${type}`));
        if (closed) return Promise.reject(closed);
        if (signal?.aborted) return Promise.reject(signal.reason);
        const id = ++next;
        return new Promise((resolve, reject) => {
            const finish = () => {
                pending.delete(id);
                clearTimeout(timer);
                signal?.removeEventListener('abort', aborted);
            };
            const aborted = () => {
                finish();
                post({ type: 'abort', id });
                reject(signal.reason);
            };
            const timer = setTimeout(() => {
                finish();
                post({ type: 'abort', id });
                reject(new CompanionTransportError('ERR_COMPANION_TIMEOUT', `The main process did not answer ${type}`));
            }, timeoutMs);
            timer.unref?.();
            signal?.addEventListener('abort', aborted, { once: true });
            pending.set(id, { resolve: (value) => { finish(); resolve(value); }, reject: (error) => { finish(); reject(error); } });
            post({ type, id, ...payload });
        });
    }
    function send(type, payload = {}) {
        if (!TRANSPORT_EVENTS.includes(type)) throw new CompanionTransportError('ERR_COMPANION_EVENT', `Unknown companion event: ${type}`);
        if (!closed) post({ type, ...payload });
    }
    // Returns true when the message answered a request.
    function receive(message) {
        if (message?.type !== 'reply' || !pending.has(message.id)) return false;
        const entry = pending.get(message.id);
        if (message.ok === true) entry.resolve(message.value);
        else entry.reject(new CompanionTransportError(typeof message.error?.code === 'string' ? message.error.code : 'ERR_COMPANION_FAILED',
            typeof message.error?.message === 'string' ? message.error.message : 'The main process refused the request'));
        return true;
    }
    function close(reason = new CompanionTransportError('ERR_COMPANION_CLOSED', 'The companion connection closed')) {
        closed ??= reason;
        for (const entry of [...pending.values()]) entry.reject(closed);
    }
    return { request, send, receive, close, get pending() { return pending.size; } };
}
