// Browser authorization pairs the existing encrypted device credential. No web
// session, OAuth token, or pairing secret is exposed through the renderer API.
// Sign-in (owner decision 2026-10-21): PKCE with a loopback redirect. This app keeps the verifier; the
// website sends the browser back to startLoopbackCallback with a one-time code, and only this app can
// redeem it, so no number has to be compared.
import { createHash, randomBytes } from 'node:crypto';
import { isAppearance, normalizeAroText, normalizeCallName, normalizeCompanionName } from '@companion/protocol';
import { siteOriginForGateway } from '../core/release-channel.js';
import { startLoopbackCallback } from './loopback-callback.js';

class AccountClientError extends Error {}
const LINK_MS = 10 * 60000;
// While the browser has not come back, the service is asked at most this often whether that browser joined the waitlist
// instead of signing in (owner 2026-11-11).
const WAITLIST_CHECK_MS = 6000;
export function createAccountClient({ gateway, ageAllowed, isBusy, openExternal, focusApp = () => {}, startCallback = startLoopbackCallback,
    fetchImpl = fetch, now = Date.now }) {
    // pending: the sign-in waiting for the browser; finished: its account when the browser's return
    // finished it before the renderer asked.
    let pending = null, finished = null, flight = null;
    const errors = {
        approval_pending: 'Finish signing in in your browser.',
        waitlisted: 'You’re on the list. We’ll email you when it’s your turn.',
        link_expired: 'This sign-in request expired. Start sign-in again.',
        invalid_grant: 'This sign-in did not go through. Select Continue to Aro in your browser again.',
        update_required: 'Update Aro to sign in.',
        already_linked: 'Sign out before connecting another account.',
        stop_before_sign_out: 'Stop Aro before signing out.',
        // Staging's account reset (POST /v1/account/reset).
        reset_session_active: 'Aro is still in a game. Stop Aro there, then try again.',
        reset_busy: 'Aro is still answering in the chat. Try again in a moment.',
        reset_failed: 'Couldn’t reset the account. Try again.',
        account_maintenance: 'Your account is busy. Try again in a moment.',
        account_changed: 'This app is signed in to another account now. Open Your account again.',
        invalid_token: 'Your sign-in expired. Stop Aro and try again.',
        try_later: 'Too many requests. Try again in a moment.',
        account_required: 'Sign in to save this to your account.',
    };
    function base() {
        // Signing in comes before the age (owner decision 2026-11-03); only an answer under 16 in this run stops it.
        if (!ageAllowed()) throw new AccountClientError('Aro is only for people 16 and older.');
        const value = gateway();
        if (!value.client || !value.baseUrl) throw new AccountClientError('Account services are not configured in this version.');
        return value;
    }
    async function request(suffix = '', body, suppliedToken, { adultCheck = true } = {}) {
        const { client, baseUrl } = adultCheck ? base() : gateway();
        let access = suppliedToken ? { ok: true, token: suppliedToken } : client.peekToken?.();
        if (!access?.ok) {
            if (isBusy()) throw new AccountClientError('Stop Aro before refreshing your sign-in.');
            access = await client.ensureToken();
        }
        if (!access?.ok) throw new AccountClientError('Could not authenticate with Aro. Try again.');
        const response = await fetchImpl(`${baseUrl}/account${suffix}`, { method: body === undefined ? 'GET' : 'POST',
            headers: { authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: AbortSignal.timeout(10000) });
        if (response.status === 401) {
            await response.body?.cancel();
            if (!adultCheck) return null;
            if (!suppliedToken && !isBusy() && client.renewAfterRejection) {
                const renewed = await client.renewAfterRejection();
                if (renewed?.ok) return request(suffix, body, renewed.token);
            }
            throw Object.assign(new AccountClientError(errors.invalid_token), { authRejected: true });
        }
        if (response.status === 404 && suffix === '') return { enabled: false, signedIn: false };
        const chunks = []; let size = 0;
        for await (const chunk of response.body ?? []) {
            size += chunk.length; if (size > 16384) throw new AccountClientError('The account service returned an invalid response.');
            chunks.push(chunk);
        }
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!response.ok) {
            // The renderer keeps waiting on a pairing the browser has not approved yet and stops on an
            // expired one; already_linked stays in main (signin shows the linked account instead).
            throw Object.assign(new AccountClientError(errors[value.error] ?? 'Could not update your account. Try again.'),
                (['approval_pending', 'link_expired', 'already_linked'].includes(value.error) || suffix === '/play-rating') ? { code: value.error } : {});
        }
        return value;
    }
    // Preferences and confirmations saved with the account (null: never chosen on any Desktop).
    function publicSettings(value) {
        if (!value || typeof value !== 'object' || typeof value.adultConfirmed !== 'boolean' || typeof value.backupConfirmed !== 'boolean'
            || (value.theme !== null && !['system', 'light', 'dark'].includes(value.theme))
            || (value.lanDiscovery !== null && typeof value.lanDiscovery !== 'boolean')
            // A confirmation always comes with the age step's band.
            || (value.adultConfirmed && !['16_17', '18_plus'].includes(value.ageBand))) throw new AccountClientError('Invalid account response.');
        return { adultConfirmed: value.adultConfirmed, ageBand: value.adultConfirmed ? value.ageBand : null,
            backupConfirmed: value.backupConfirmed, theme: value.theme, lanDiscovery: value.lanDiscovery,
            // The Aro look: only the closed set of color keys; anything else (or an older server) reads as never chosen.
            appearance: isAppearance(value.appearance) ? { ...value.appearance } : null,
            // What Aro calls the player: a valid call name, else none (an older server sends none).
            callName: normalizeCallName(value.callName),
            // The player's name for their Aro (#530) and its earlier names, newest first; an older server sends neither.
            companionName: normalizeCompanionName(value.companionName) ?? null,
            companionNamesBefore: Array.isArray(value.companionNamesBefore)
                ? value.companionNamesBefore.filter((name) => typeof name === 'string' && normalizeCompanionName(name) === name).slice(0, 8) : [],
            // What the player wrote about their own Aro (#530): its play style and the rest of it; an older server sends neither.
            aroPlayStyle: normalizeAroText(value.aroPlayStyle) ?? null, aroAbout: normalizeAroText(value.aroAbout) ?? null,
            // Usage events (owner decision 2026-10-22): on unless the account turned them off; an older server sends none.
            shareUsage: value.shareUsage !== false,
            // "Improve Aro for everyone" (owner decision 2026-10-25): on unless the account turned it off. The one-time
            // notice of it shows only when the server says it was not answered; an older server sends neither.
            improveAro: value.improveAro !== false, dataNoticeSeen: value.dataNoticeSeen !== false,
            // The Builds tab's first-visit tour (owner decision 2026-10-26): taken once per account.
            buildsTourSeen: value.buildsTourSeen === true,
            // "Had fun? Invite a friend" after the first play (owner decision 2026-11-02): shown once per account.
            invitePromptSeen: value.invitePromptSeen === true,
            // The Friends tab's first-visit tour (owner 2026-11-17): taken once per account.
            friendsTourSeen: value.friendsTourSeen === true,
            // The live picture on the main window's view card (owner 2026-11-20): on unless the account turned it off.
            livePreview: value.livePreview !== false,
            // The play rating window (owner 2026-11-10): done once the account rated, or closed it three times without.
            playRatingDone: value.playRatingDone === true, playRatingSupported: value.playRatingSupported === true,
            // A rating an earlier run still owes (owner 2026-11-22); a server that names it at all takes 'due' and 'shown'.
            playRatingDue: value.playRatingDue === true, playRatingDueSupported: typeof value.playRatingDue === 'boolean' };
    }
    // The player's own invite link (owner decision 2026-11-02): its address on the website and its seats. Anything else
    // (or an older server) reads as no link.
    function publicInvite(value) {
        if (!value || typeof value !== 'object' || typeof value.url !== 'string' || value.url.length > 300 || typeof value.code !== 'string' || value.code.length > 20
            || ![value.seats, value.used, value.left].every((n) => Number.isSafeInteger(n) && n >= 0) || typeof value.paused !== 'boolean') return null;
        let url;
        try { url = new URL(value.url); } catch { return null; }
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.pathname.startsWith('/i/')) return null;
        return { url: url.href, code: value.code, seats: value.seats, used: value.used, left: value.left, paused: value.paused };
    }
    // Today's share of the free beta's daily play limit (owner 2026-11-16): a whole percent and when it resets. The limit
    // itself never reaches the app. Anything else (or an older server) reads as none.
    function publicDaily(value) {
        if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.percent) || value.percent < 0 || value.percent > 100
            || typeof value.resetsAt !== 'string' || value.resetsAt.length > 40 || !Number.isFinite(Date.parse(value.resetsAt))) return null;
        return { percent: value.percent, resetsAt: new Date(Date.parse(value.resetsAt)).toISOString() };
    }
    function publicSummary(value) {
        if (value.enabled === false) return { enabled: false, signedIn: false };
        if (typeof value.signedIn !== 'boolean') throw new AccountClientError('Invalid account response.');
        if (!value.signedIn) return { enabled: true, signedIn: false };
        if (typeof value.email !== 'string' || value.email.length > 254 || typeof value.plan !== 'string' || value.plan.length > 80
            || typeof value.status !== 'string' || value.status.length > 40
            || !Number.isSafeInteger(value.usage?.usedSeconds) || value.usage.usedSeconds < 0
            || !Number.isSafeInteger(value.usage?.includedSeconds) || value.usage.includedSeconds < 0) throw new AccountClientError('Invalid account response.');
        return { enabled: true, signedIn: true, email: value.email, plan: value.plan, status: value.status,
            allowed: value.allowed === true, cancelAtPeriodEnd: value.cancelAtPeriodEnd === true,
            periodEnd: typeof value.periodEnd === 'string' && Number.isFinite(Date.parse(value.periodEnd)) ? value.periodEnd : null,
            usage: { usedSeconds: value.usage.usedSeconds, includedSeconds: value.usage.includedSeconds }, testMode: value.testMode === true,
            billingAvailable: value.billingAvailable === true,
            // The free beta is invite-only (owner decision 2026-10-22): this account still needs a code.
            inviteRequired: value.inviteRequired === true,
            // On the waitlist since 2026-11-02: queued when a friend's link put the account at the front. invite: its own link.
            queued: value.queued === true, invite: publicInvite(value.invite),
            // The free beta (owner decision 2026-10-24) has no play-time limit: the account window says so.
            unlimitedTrial: value.unlimitedTrial === true, daily: publicDaily(value.daily),
            // Aro has joined this account's world before (a rename then asks first).
            played: value.played === true,
            settings: value.settings === undefined ? null : publicSettings(value.settings) };
    }
    async function get(suppliedToken) { return { ok: true, account: publicSummary(await request('', undefined, suppliedToken)), pending: Boolean(pending) }; }
    function endPending() { pending?.callback.close(); pending = null; }
    // Redeems the browser's one-time code with this app's verifier; one request at a time per sign-in.
    function redeem(entry) {
        entry.done ??= request('/link/finish', { code: entry.code, authorization_code: entry.grant, code_verifier: entry.verifier })
            .then((value) => {
                const account = publicSummary(value);
                if (pending === entry) { endPending(); finished = account; }
                return account;
            }, (error) => {
                entry.done = null;
                // The service refused this code (expired or already replaced): wait for the browser's next
                // Continue rather than asking again. A network failure keeps it for the next try.
                if (error instanceof AccountClientError && !error.authRejected) entry.grant = null;
                if (error.code === 'link_expired' && pending === entry) endPending();
                throw error;
            });
        return entry.done;
    }
    // The browser came back with a code: bring the window forward and finish now, before the next poll.
    async function returned(entry, grant) {
        if (pending !== entry) return false;
        entry.grant = grant; focusApp();
        try { await redeem(entry); return true; } catch { return false; }
    }
    async function perform(action) {
        if (action === 'refresh') return get();
        if (action === 'website') {
            const { baseUrl } = base(); await openExternal(`${siteOriginForGateway(baseUrl)}/account`); return { ok: true };
        }
        // The legal pages: linked from the first-run screen, so they open before the age step too.
        if (action === 'terms' || action === 'privacy' || action === 'safety') {
            const { baseUrl } = gateway();
            if (!baseUrl) throw new AccountClientError('Account services are not configured in this version.');
            await openExternal(`${siteOriginForGateway(baseUrl)}/${action}`); return { ok: true };
        }
        if (isBusy()) throw new AccountClientError('Stop Aro before changing the connected account.');
        // Open the browser again (the first run's sign-in screen, 2026-11-24): the sign-in still waiting for the
        // browser opens its own page again, with the same link, verifier and loopback listener, so a tab the player is
        // finishing in still comes back. A new sign-in (signin) would close that listener and replace the link. Only
        // with nothing pending, or a pending sign-in past its time, does it start a new one as signin does.
        if (action === 'reopen' && pending && now() < pending.expires && pending.url) {
            await openExternal(pending.url);
            return { ok: true, pending: true };
        }
        if (action === 'signin' || action === 'reopen') {
            const { baseUrl } = base();
            endPending(); finished = null;
            const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url');
            const entry = { code: null, verifier, grant: null, done: null, callback: null, expires: now() + LINK_MS };
            entry.callback = await startCallback({ state, onCode: (grant) => returned(entry, grant) });
            let result;
            try {
                result = await request('/link', { code_challenge: createHash('sha256').update(verifier).digest('base64url'),
                    code_challenge_method: 'S256', redirect_uri: entry.callback.redirectUri, state });
                const url = new URL(result.url);
                // The website may sit on the gateway origin or on its own host (api.<site> serves <site>).
                const origins = new Set([new URL(baseUrl).origin, siteOriginForGateway(baseUrl)]);
                if (!origins.has(url.origin) || url.username || url.password || url.pathname !== '/account' || url.search
                    || result.pkce !== true || !/^[A-Za-z0-9_-]{43}$/.test(result.code)
                    || url.hash !== `#link=${result.code}`) throw new AccountClientError('Invalid sign-in response.');
                entry.code = result.code; entry.url = url.href; pending = entry;
                await openExternal(url.href);
            } catch (error) {
                if (pending === entry) pending = null;
                entry.callback.close();
                // This Desktop is already signed in (an earlier read failed and showed it signed out):
                // show that account rather than asking to sign out of an account the panel does not show.
                if (error.code === 'already_linked') return get();
                throw error;
            }
            return { ok: true, pending: true };
        }
        if (action === 'finish') {
            if (!pending) {
                if (!finished) throw new AccountClientError('Start sign-in before finishing.');
                const account = finished; finished = null;
                return { ok: true, account, pending: false };
            }
            if (now() >= pending.expires) { endPending(); throw Object.assign(new AccountClientError(errors.link_expired), { code: 'link_expired' }); }
            // The browser has not come back yet. It may have joined the waitlist instead (owner 2026-11-11: the website marks
            // the link), and then the sign-in ends with code 'waitlisted' so the app shows You're on the list. A service
            // without the check, or a failed check, keeps waiting.
            if (!pending.grant) {
                if (now() - (pending.checked ?? 0) >= WAITLIST_CHECK_MS) {
                    const entry = pending;
                    entry.checked = now();
                    const status = await request('/link/status', { code: entry.code }).catch(() => null);
                    if (status?.waitlisted === true && pending === entry) {
                        endPending();
                        throw Object.assign(new AccountClientError(errors.waitlisted), { code: 'waitlisted' });
                    }
                }
                throw Object.assign(new AccountClientError(errors.approval_pending), { code: 'approval_pending' });
            }
            const account = await redeem(pending); finished = null;
            return { ok: true, account, pending: false };
        }
        if (action === 'logout') { await request('/logout', {}); endPending(); finished = null; return get(); }
        throw new AccountClientError('Invalid account action.');
    }
    function guarded(operation) {
        return Promise.resolve().then(operation).catch((error) => ({ ok: false, ...(error.authRejected ? { authRejected: true } : {}),
            ...(error instanceof AccountClientError && error.code ? { code: error.code } : {}),
            error: error instanceof AccountClientError
                ? error.message : 'Couldn’t reach Aro. Check your internet connection.' }));
    }
    return {
        // Startup only: the saved account settings through a token stored by an earlier run, before
        // this run knows the age. A PC that never held a token asks nothing and reports no account. A
        // token that ran out, or that the service refused, is replaced for this read (as 'unknown' until
        // the account gives the band), so a returning player goes straight in (owner request 2026-11-04).
        load: () => guarded(async () => {
            const { client } = gateway();
            const stored = client?.peekStoredToken?.();
            let value = stored?.ok ? await request('', undefined, stored.token, { adultCheck: false }) : null;
            if (value === null && client?.getInfo?.().hasToken && !isBusy()) {
                const renewed = await (stored?.ok ? client.renewAfterRejection() : client.ensureToken());
                if (!renewed.ok) throw new AccountClientError('Could not authenticate with Aro. Try again.');
                value = await request('', undefined, renewed.token, { adultCheck: false });
            }
            return { ok: true, account: value ? publicSummary(value) : null };
        }),
        // One preferences model: theme, LAN discovery, the Aro look and confirmations. Independent of
        // the sign-in flight: saving never changes the linked account.
        saveSettings(patch) {
            if (patch?.appearance !== undefined && !isAppearance(patch.appearance)) return Promise.resolve({ ok: false, error: 'Invalid appearance.' });
            if (patch?.callName !== undefined && patch.callName !== null && normalizeCallName(patch.callName) === null) return Promise.resolve({ ok: false, error: 'Invalid name.' });
            if (patch?.companionName !== undefined && normalizeCompanionName(patch.companionName) === undefined) return Promise.resolve({ ok: false, error: 'Invalid name.' });
            if (['aroPlayStyle', 'aroAbout'].some((key) => patch?.[key] !== undefined && normalizeAroText(patch[key]) === undefined)) return Promise.resolve({ ok: false, error: 'Invalid text.' });
            const body = patch?.appearance === undefined ? patch : { ...patch, appearance: { ...patch.appearance } };
            return guarded(async () => ({ ok: true, settings: publicSettings((await request('/settings', body))?.settings) }));
        },
        savePlayRating: (body) => guarded(async () => ({ ok: true,
            settings: publicSettings((await request('/play-rating', body))?.settings) })),
        // Staging's account reset (owner request 2026-11-18): the account this app is signed in to, named by the email
        // the app shows, goes back to a new one; the server answers 404 everywhere else. Resolves { ok, settings }.
        reset: (email) => guarded(async () => ({ ok: true,
            settings: publicSettings((await request('/reset', { confirmation: 'RESET', email }))?.settings) })),
        get: () => guarded(() => get()),
        checkAccess: (token) => guarded(() => get(token)),
        // Closes the loopback listener of a sign-in still waiting for the browser.
        dispose() { endPending(); finished = null; },
        action(action) {
            if (flight) return Promise.resolve({ ok: false, error: 'Wait for the current account action to finish.' });
            flight = guarded(() => perform(action)).finally(() => { flight = null; }); return flight;
        }
    };
}
