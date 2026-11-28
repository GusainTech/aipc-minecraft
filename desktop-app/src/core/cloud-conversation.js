import { COMPANION_PATH, CHAT_REQUEST_MS, isChatRequest, isConversationPage } from '@companion/protocol';

const ACCOUNT_MESSAGES = Object.freeze({
    account_required: 'Sign in to your Aro account to chat.',
    subscription_required: 'Chat isn’t open on this account yet. Open Account to see why.',
    account_usage_exhausted: 'This period’s included time is used up. Chat returns when your plan renews.',
    account_maintenance: 'Your account is being updated. Try again in a moment.'
});

// Main-process-only transport. No transcript is written to this computer.
export function createCloudConversation({ fetchImpl = fetch, access, timeoutMs = CHAT_REQUEST_MS }) {
    const controllers = new Set();
    let disposed = false;
    // input.app (the app's own state, chat-app-state.js) is an addition: a service from before it refuses the whole
    // message as invalid, so that one answer is retried once without it (a rolled-back service must still chat).
    async function request(input, before = null) {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        let credentials = await access();
        if (!credentials.ok) return credentials;
        const controller = new AbortController();
        controllers.add(controller);
        if (disposed) controller.abort();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const perform = () => fetchImpl(`${credentials.baseUrl}${COMPANION_PATH}/conversation${before === null ? '' : `?before=${before}`}`, {
                method: input ? 'POST' : 'GET', redirect: 'error', signal: controller.signal,
                headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' },
                ...(input ? { body: JSON.stringify(input) } : {})
            });
            let response = await perform();
            if (response.status === 400 && input?.app) {
                const code = await response.json().then(body => body.error).catch(() => '');
                if (code === 'invalid_message') {
                    input = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'app'));
                    response = await perform();
                } else return { ok: false, rejected: true, error: 'These photos could not be sent. Try fewer or smaller photos.' };
            }
            if (response.status === 401) {
                await response.body?.cancel();
                credentials = await access({ rejected: true });
                if (!credentials.ok) return credentials;
                response = await perform();
            }
            if (response.status === 403) {
                // Account-enabled services refuse before saving or spending. Keep the draft.
                const code = await response.json().then(body => body.error).catch(() => '');
                return { ok: false, rejected: true, error: ACCOUNT_MESSAGES[code] ?? ACCOUNT_MESSAGES.account_required };
            }
            if ([400, 413, 422, 507].includes(response.status)) {
                const code = await response.json().then(body => body.error).catch(() => '');
                return { ok: false, rejected: true, error: code === 'photo_capacity'
                    ? 'Photo storage is full. Remove the photos to keep chatting.'
                    : code === 'conversation_capacity' ? 'Conversation storage is full. Your message was not sent.'
                        : response.status === 422 ? 'This message is too large. Try fewer photos or a shorter message.'
                            : 'These photos could not be sent. Try fewer or smaller photos.' };
            }
            if (!response.ok) return { ok: false, error: response.status === 409
                ? 'A reply is already on its way. Try again in a moment.'
                : 'Couldn’t reach Aro. Try again.', recoverable: true };
            const body = await response.json();
            if (!isConversationPage(body)) throw new Error('Invalid conversation');
            return { ok: true, ...body };
        } catch {
            return { ok: false, error: 'Connection interrupted. Your message may already be saved. Try again to check.', recoverable: true };
        } finally { clearTimeout(timeout); controllers.delete(controller); }
    }
    return {
        history(before = null) {
            if (before !== null && (!Number.isSafeInteger(before) || before < 1)) return Promise.resolve({ ok: false, error: 'Invalid page.' });
            return request(null, before);
        },
        send(input) {
            if (!isChatRequest(input)) return Promise.resolve({ ok: false, error: 'Add a message or up to four photos.' });
            return request(input);
        },
        dispose() { disposed = true; for (const controller of controllers) controller.abort(); }
    };
}
