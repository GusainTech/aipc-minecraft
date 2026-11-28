// Two counts from an app that never signed in on this PC (owner 2026-11-24: of the Windows sign-ups that downloaded, 27%
// never signed in to the app, and nothing told an installer that never ran from an app where nobody pressed Sign in):
// opened (the app started) and signin (Sign in was pressed), each at most once a run. The body is the step and the app's
// version and nothing else: no token, account, device id or install id, and nothing is kept on the PC. A failed send is
// not tried again; the service counts each address once a day (the server's accounts/app-steps.js).
import { APP_STEP_SUBPATH, APP_STEPS } from '@companion/protocol';

export const APP_STEP_TIMEOUT_MS = 5000;

/**
 * @param {{ fetchImpl?: typeof fetch, baseUrl: () => string|null, version: string, log?: (line: string) => void }} options
 * baseUrl: the service address (ending in /v1), or null where nothing may be sent (smoke, tests, no accounts).
 */
export function createAppSteps({ fetchImpl = fetch, baseUrl, version, log = () => {} }) {
    const sent = new Set();
    return {
        // Starts the send and says whether it did; the answer is never waited for.
        send(step) {
            if (!APP_STEPS.includes(step) || sent.has(step)) return false;
            const base = baseUrl();
            if (!base) return false;
            sent.add(step);
            void Promise.resolve().then(() => fetchImpl(`${base}${APP_STEP_SUBPATH}`, { method: 'POST', redirect: 'error',
                signal: AbortSignal.timeout(APP_STEP_TIMEOUT_MS), headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ step, version }) }))
                .then((response) => response.body?.cancel())
                .catch(() => log(`App step ${step} not sent`));
            return true;
        },
        sent: () => [...sent]
    };
}
