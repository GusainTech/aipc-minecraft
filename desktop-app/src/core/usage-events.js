// The app's usage events (owner decision 2026-10-22; the server's analytics-events.js lists their fields): setup
// steps, worlds found, failed invites, why play stopped, window crashes and the player's ratings. Never text.
// Events wait in memory and go out in small batches with the device token. For an account that turned usage data
// off (a switch the app offered until 2026-10-26), only the ratings a player sends are kept. An account that is not linked yet (403 account_required) keeps
// its events for later, so the first steps still arrive once the player signs in; other refusals drop them.
import { ANALYTICS_BATCH_MAX, ANALYTICS_CLIENT_EVENTS, ANALYTICS_SUBPATH } from '@companion/protocol';

export const USAGE_FLUSH_MS = 60 * 1000;
const QUEUE_MAX = 200;
const EXPLICIT = new Set(['chat_rating', 'session_rating', 'nps_rating']);

export function createUsageEvents({ fetchImpl = fetch, access, enabled = () => true, now = Date.now, setInterval: every = setInterval,
    clearInterval: stopEvery = clearInterval, log = () => {} }) {
    const queue = [];
    let timer = null, flushing = null, disposed = false;
    function track(type, fields = {}) {
        if (disposed || !ANALYTICS_CLIENT_EVENTS.includes(type)) return false;
        if (!EXPLICIT.has(type) && !enabled()) return false;
        const plain = {};
        for (const [key, value] of Object.entries(fields ?? {})) {
            if (['string', 'number', 'boolean'].includes(typeof value) && String(value).length <= 64) plain[key] = value;
        }
        queue.push({ type, at: new Date(now()).toISOString(), ...plain });
        if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX);
        return true;
    }
    async function send() {
        while (queue.length) {
            const credentials = await access().catch(() => ({ ok: false }));
            if (!credentials?.ok || !credentials.baseUrl || !credentials.token) return 'waiting';
            // Turned off since queued: only the ratings go.
            if (!enabled()) for (let i = queue.length - 1; i >= 0; i--) if (!EXPLICIT.has(queue[i].type)) queue.splice(i, 1);
            const batch = queue.slice(0, ANALYTICS_BATCH_MAX);
            if (!batch.length) return 'sent';
            let response;
            try {
                response = await fetchImpl(`${credentials.baseUrl}${ANALYTICS_SUBPATH}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
                    headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ events: batch }) });
            } catch { return 'waiting'; }
            const body = await response.json().catch(() => ({}));
            if (response.ok) { queue.splice(0, batch.length); continue; }
            if (response.status === 403 && body?.error === 'account_required') return 'waiting';
            if (response.status === 429 || response.status >= 500) return 'waiting';
            log(`Usage events refused (${response.status}); dropped`);
            queue.splice(0, batch.length);
        }
        return 'sent';
    }
    function flush() {
        flushing ??= send().finally(() => { flushing = null; });
        return flushing;
    }
    return {
        track,
        flush,
        pending: () => queue.length,
        start() {
            if (timer || disposed) return;
            timer = every(() => { void flush(); }, USAGE_FLUSH_MS);
            timer?.unref?.();
        },
        // A last try on quit, then nothing more is kept.
        async dispose() {
            if (disposed) return;
            stopEvery(timer);
            timer = null;
            await flush().catch(() => {});
            disposed = true;
            queue.length = 0;
        }
    };
}
