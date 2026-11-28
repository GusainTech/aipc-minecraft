// Matches the account workstream's public preload contract. No provider, price,
// credential or checkout logic belongs in this presentation module.
(() => {
    'use strict';
    const el = id => document.getElementById(id), api = window.companion;
    // While the browser sign-in is pending, Desktop asks every few seconds whether it has finished. The
    // browser normally hands the sign-in back at once (main finishes it); the check picks that up.
    const APPROVAL_POLL_MS = 3000;
    let adult = false, gameBusy = false, busy = false, account = null, pending = false, available = Boolean(api?.getAccount && api?.accountAction);
    let approvalTimer = null;
    // The first run's sign-in (renderer.js signInStep): it waits for the account read that the age step began,
    // and this resolves it once that read is done.
    let signInNext = null;
    // One Sign in (owner 2026-11-02): the browser page signs in or creates the account.
    const actions = ['signin', 'refresh', 'website', 'logout'];
    // The waitlist card (owner decisions 2026-10-22 and 2026-11-02): an account that needs an invite waits here; invites come
    // only through a friend's link on the website. inviteDone: it got in while this window ran. While it waits the account
    // is read again every few minutes, so an approval shows without a restart.
    let inviteDone = false, waitTimer = null;
    const WAITLIST_POLL_MS = 5 * 60000;
    // listed: the browser this app opened joined the waitlist instead of signing in (owner 2026-11-11), so this signed-out
    // app shows the waitlist card too, until the next Sign in.
    let listed = false;
    // What Aro calls the player (renderer.js passes every change). Invite: the bar shows this many seats at most, and Copied shows this long.
    let callName = '', copiedTimer = null, inviteUrl = '';
    const MAX_BAR_SEATS = 8, COPIED_MS = 2000;
    // The pill shows the link without its scheme, so the code fits; Copy takes the whole address, which every chat app turns into a link.
    const shortLink = url => url.replace(/^https?:\/\//, '');
    function controls() {
        for (const name of actions) el(`account-${name}`).disabled = !adult || !available || busy || (gameBusy && ['signin', 'logout'].includes(name));
        el('account-panel').setAttribute('aria-busy', String(busy));
        // Staging's Reset to a new player (staging-reset.js), when the Aro Staging install added it: not while Aro plays.
        const reset = el('account-reset');
        if (reset) reset.disabled = busy || gameBusy;
    }
    // Daily play (owner 2026-11-16): today's share of the free beta's daily limit, as a ring and a one-line popover. The popover
    // closes on another click, the ring again or Escape. While a game runs the account is read every two minutes so the ring moves,
    // once more when the game ends (play may have stopped at the limit), and again at the reset, so an app left open overnight
    // never keeps Play together waiting. A share whose reset has passed is no longer today's: until the next read there is none.
    const USAGE_POLL_MS = 2 * 60000, RESET_READ_DELAY_MS = 5000, RING_LENGTH = 2 * Math.PI * 7.5;
    let usageTimer = null, resetTimer = null;
    const resetTime = iso => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
    const daily = () => (account?.signedIn === true && account.daily && !(Date.parse(account.daily.resetsAt) <= Date.now()) ? { ...account.daily } : null);
    function watchReset() {
        if (resetTimer) { window.clearTimeout?.(resetTimer); resetTimer = null; }
        const at = Date.parse(daily()?.resetsAt);
        if (!Number.isFinite(at)) return;
        const wait = Math.min(Math.max(0, at - Date.now()) + RESET_READ_DELAY_MS, 0x7fffffff);
        resetTimer = window.setTimeout?.(() => { resetTimer = null; render(); void refresh(); }, wait) ?? null;
    }
    function renderUsage() {
        watchReset();
        const d = daily();
        el('usage-open').hidden = !d;
        // The account window's line, and in a narrow window the ring around the avatar (styles.css).
        const avatar = el('account-open').querySelector?.('.account-avatar');
        el('account-daily').hidden = !d;
        if (avatar) { if (d) { avatar.dataset.daily = ''; avatar.style.setProperty('--daily', String(d.percent)); } else delete avatar.dataset.daily; }
        if (!d) { closeUsage(); return; }
        el('account-daily-reset').textContent = `Resets ${resetTime(d.resetsAt)}`;
        el('account-daily-percent').textContent = `${d.percent}%`;
        el('account-daily-fill').style.width = `${d.percent}%`;
        const fill = el('usage-ring-fill');
        fill.setAttribute('stroke-dasharray', String(RING_LENGTH));
        fill.setAttribute('stroke-dashoffset', String(RING_LENGTH * (1 - d.percent / 100)));
        el('usage-reset').textContent = `Resets ${resetTime(d.resetsAt)}`;
        el('usage-percent').textContent = `${d.percent}%`;
        el('usage-bar-fill').style.width = `${d.percent}%`;
        el('usage-open').setAttribute('aria-label', `Daily play, ${d.percent}% used`);
    }
    function closeUsage() { el('usage-pop').hidden = true; el('usage-open').setAttribute('aria-expanded', 'false'); }
    function pollUsage() {
        const want = gameBusy && Boolean(daily());
        if (want && !usageTimer) usageTimer = window.setInterval?.(() => { void refresh(); }, USAGE_POLL_MS) ?? null;
        else if (!want && usageTimer) { window.clearInterval?.(usageTimer); usageTimer = null; }
    }
    function render() {
        const signedIn = account?.signedIn === true;
        // Who is signed in (owner 2026-11-04): the name Aro uses, else the start of the email. The whole email shows only in the window.
        const shown = signedIn ? callName || account.email?.split('@')[0] : '';
        el('account-name').textContent = el('account-heading').textContent = shown || 'Your account';
        const waiting = signedIn && account.inviteRequired === true, listedOut = !signedIn && listed;
        // Signed out, the account window offers only Sign in. A build without account services still keeps the name.
        el('account-name-row').hidden = waiting || (available && !signedIn);
        // Before the first read nothing is known yet: a returning player must not read "Sign in" here.
        el('account-plan').textContent = waiting || listedOut ? 'On the waitlist' : signedIn ? account.plan : account ? 'Sign in' : '';
        el('account-plan').hidden = !available;
        // Signed out, the Sign in button says it all (owner 2026-11-02: no helper line).
        el('account-summary').textContent = signedIn ? account.email : available ? '' : 'Account services are not available in this build.';
        el('account-summary').hidden = !el('account-summary').textContent;
        el('account-membership').hidden = !signedIn || waiting;
        el('account-signin').hidden = !available || signedIn;
        el('account-signin').textContent = pending ? 'Start again' : 'Sign in';
        el('account-signin').className = pending ? 'text-button' : 'primary wide';
        // On the waitlist the window shows only the waitlist card and Sign out (owner 2026-11-02: keep it simple).
        el('account-website').hidden = !signedIn || waiting;
        // Refresh usage only where there is play time to show (not for the free beta or unlimited accounts).
        el('account-refresh').hidden = !signedIn || waiting || !(account.usage?.includedSeconds >= 60);
        el('account-logout').hidden = !signedIn;
        // Staging's Reset to a new player: a signed-in account, or this run's choices in a build without account services (smoke).
        const reset = el('account-reset');
        if (reset) reset.hidden = !(signedIn || (account !== null && !available));
        if (signedIn) {
            const used = Math.floor(account.usage.usedSeconds / 60), included = Math.floor(account.usage.includedSeconds / 60);
            el('account-plan-name').textContent = account.plan;
            // The free beta (the only free play since 2026-11-02) and unlimited accounts have no play-time limit to show,
            // and their plan name ("Free beta", "Unlimited") says the rest.
            el('account-plan-status').textContent = ['free_trial', 'unlimited'].includes(account.status) ? ''
                : account.testMode ? 'Test plan' : account.cancelAtPeriodEnd ? 'Ends this period' : account.status.replaceAll('_', ' ');
            el('account-usage').textContent = `${used.toLocaleString()} / ${included.toLocaleString()} min used`;
            // Before its invite code, and with no limit, an account has no play time to show.
            el('account-usage').hidden = account.inviteRequired === true || included === 0;
            el('account-meter').value = included ? Math.min(100, used / included * 100) : 0;
            el('account-meter').hidden = included === 0;
            el('account-period').textContent = account.periodEnd ? `${account.cancelAtPeriodEnd ? 'Available until' : 'Period ends'} ${new Date(account.periodEnd).toLocaleDateString()}` : '';
            el('account-period').hidden = !account.periodEnd;
        }
        const inviteNeeded = waiting || listedOut;
        el('account-invite').hidden = !inviteNeeded;
        el('account-invite-text').textContent = waiting && account.queued ? 'You’re at the front of the list.' : 'We’ll email you when it’s your turn.';
        el('account-invite-done').hidden = !(signedIn && inviteDone && !inviteNeeded);
        friends(signedIn ? account.invite : null);
        controls();
        renderUsage(); pollUsage();
        window.aroAccountChanged?.();
    }
    // The player's own invite link (referrals on the service), shown in its own window (owner 2026-11-02; 2026-11-04: a thin
    // bar of seats, the seats left, the link and Copy in one pill). Invite under Play together opens it while there is a link.
    function friends(invite) {
        el('invite-friends-open').hidden = !invite;
        if (!invite) { if (el('friends-dialog').open) el('friends-dialog').close(); return; }
        // With no seat open, or invites paused, the link leads nowhere, so it does not show.
        const closed = invite.paused || invite.left === 0;
        inviteUrl = invite.url;
        el('friends-url').value = shortLink(inviteUrl);
        el('friends-seats').textContent = invite.paused ? 'Referrals are paused for now.' : invite.left === 0 ? 'All seats are taken.' : `${invite.left} left`;
        // One segment per seat, filled once a friend took it. An admin can give many seats: past the bar the number says it.
        const taken = invite.seats - invite.left;
        el('friends-bar').replaceChildren(...(invite.paused || invite.seats > MAX_BAR_SEATS ? [] : Array.from({ length: invite.seats }, (_, index) => {
            const seat = document.createElement('span');
            seat.className = index < taken ? 'taken' : '';
            return seat;
        })));
        el('friends-link').hidden = closed;
        el('friends-copy').hidden = closed;
    }
    function watchWaitlist() {
        if (waitTimer !== null) { window.clearTimeout?.(waitTimer); waitTimer = null; }
        if (account?.inviteRequired === true && typeof window.setTimeout === 'function') {
            waitTimer = window.setTimeout(() => { waitTimer = null; void refresh(undefined, true); }, WAITLIST_POLL_MS);
        }
    }
    const announceIn = () => {
        inviteDone = true;
        if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('companion-invite-redeemed'));
    };
    function stopWaiting() {
        if (approvalTimer !== null) { window.clearTimeout?.(approvalTimer); approvalTimer = null; }
    }
    function waitForApproval() {
        stopWaiting();
        if (pending && typeof window.setTimeout === 'function') {
            approvalTimer = window.setTimeout(() => { approvalTimer = null; void refresh('finish', true); }, APPROVAL_POLL_MS);
        }
    }
    // quiet: the approval check, which keeps the controls and the notice as they are. Resolves { ok, error }.
    // Signing in comes before the age (owner decision 2026-11-03: the website asks it at sign-up); the main process
    // still refuses every account request after an answer under 16.
    async function refresh(action, quiet = false) {
        if (!available || busy) { if (quiet) { waitForApproval(); watchWaitlist(); } return { ok: false }; }
        const focused = document.activeElement;
        const restoreFocus = actions.some(name => focused === el(`account-${name}`));
        let keepWaiting = false, outcome = { ok: true };
        busy = true;
        if (!quiet) { controls(); el('account-notice').hidden = true; }
        try {
            if (action === 'signin' || action === 'reopen') listed = false;
            const result = action ? await api.accountAction(action) : await api.getAccount();
            if (!result.ok) {
                // The browser joined the waitlist instead of signing in (owner 2026-11-11): the sign-in ends and the app
                // shows You're on the list, here and on the first run (renderer.js).
                if (result.code === 'waitlisted') {
                    listed = true; pending = false; el('account-link-help').hidden = true; render();
                    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('companion-account-waitlisted'));
                    return outcome;
                }
                // The browser has not approved this Desktop yet: keep waiting without a notice.
                if (result.code === 'approval_pending') { keepWaiting = true; return outcome; }
                // A failed check (a network blip, a timeout, a busy service) keeps waiting too, since the
                // approval may still come; only an expired request or a rejected credential ends it.
                if (quiet && result.code !== 'link_expired' && !result.authRejected) { keepWaiting = true; return outcome; }
                if (result.code === 'link_expired') el('account-link-help').hidden = true;
                throw new Error(result.error || 'Could not load your account. Try again.');
            }
            if (result.account) {
                const initial = account === null, wasSignedIn = account?.signedIn === true, wasWaiting = account?.inviteRequired === true;
                account = result.account; available = account.enabled !== false;
                if (account.signedIn === true) listed = false;
                // An admin let this account in while the app ran.
                if (wasWaiting && account.signedIn === true && account.inviteRequired !== true) announceIn();
                if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                    // A sign-in or sign-out changes whose conversation is shown. `initial` marks the
                    // first read of this run, which only reports the account the app started with.
                    if (wasSignedIn !== (account.signedIn === true)) {
                        window.dispatchEvent(new CustomEvent('companion-account-changed', { detail: { signedIn: account.signedIn === true, initial } }));
                    }
                    // Every read may adopt the look saved on the account; the sidebar Aro re-reads it.
                    window.dispatchEvent(new CustomEvent('companion-account-read'));
                }
            }
            if (typeof result.pending === 'boolean') pending = result.pending;
            el('account-link-help').hidden = !pending;
            render();
            keepWaiting = pending;
        } catch (error) {
            const message = error.message || 'Could not load your account. Try again.';
            outcome = { ok: false, error: message };
            el('account-notice').textContent = message;
            el('account-notice').hidden = false;
            // The first run shows it on its sign-in step too.
            if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                window.dispatchEvent(new CustomEvent('companion-account-notice', { detail: { message } }));
            }
        } finally {
            busy = false; controls();
            // Disabling or hiding the active button can move native focus to the body.
            // Never pull it back after Escape or a deliberate move elsewhere.
            if (restoreFocus && el('account-dialog').open && [document.body, focused].includes(document.activeElement)) {
                const candidates = [focused, ...['website', 'signin', 'refresh', 'close'].map(name => el(`account-${name}`))];
                candidates.find(button => !button.hidden && !button.disabled)?.focus();
            }
            if (keepWaiting) waitForApproval(); else stopWaiting();
            watchWaitlist();
            if (signInNext) { const { resolve, reopen } = signInNext; signInNext = null; void startSignIn(reopen).then(resolve); }
        }
        return outcome;
    }
    // { state: 'unavailable' } without account services, 'signed-in' when this PC is linked already, 'started' once the
    // browser opened, or 'failed' with the error. reopen: open the page of the sign-in still waiting again, keeping it
    // (account-client.js 'reopen'); without one it starts a new sign-in.
    async function startSignIn(reopen = false) {
        // Signing in is now the first thing a new player does, so the first read of the run comes here: it tells
        // whether this service has accounts at all (smoke and tests have none) and whether this PC is linked.
        if (available && account === null) await refresh();
        if (!available) return { state: 'unavailable' };
        if (account?.signedIn === true) return { state: 'signed-in' };
        const result = await refresh(reopen ? 'reopen' : 'signin');
        return !available ? { state: 'unavailable' } : account?.signedIn === true ? { state: 'signed-in' }
            : result.ok ? { state: 'started' } : { state: 'failed', error: result.error };
    }
    for (const name of actions) el(`account-${name}`).addEventListener('click', () => { void refresh(name); });
    el('account-invite-discord').addEventListener('click', () => el('discord-open').click());
    el('friends-copy').addEventListener('click', () => {
        const field = el('friends-url'), button = el('friends-copy'), status = el('friends-status');
        field.value = inviteUrl; field.select();
        const copied = document.execCommand('copy');
        // Copied shows on the button, so the window keeps its shape. Only a failed copy adds a line, and leaves the link selected.
        status.textContent = 'Select the link and copy it.'; status.hidden = copied;
        if (!copied) return;
        field.value = shortLink(inviteUrl); button.focus();
        button.textContent = 'Copied';
        window.clearTimeout?.(copiedTimer);
        copiedTimer = window.setTimeout?.(() => { button.textContent = 'Copy'; }, COPIED_MS);
    });
    el('friends-close').addEventListener('click', () => el('friends-dialog').close());
    el('account-open').addEventListener('click', () => { void refresh(); });
    el('usage-open').addEventListener('click', (event) => {
        event.stopPropagation();
        const open = el('usage-pop').hidden;
        el('usage-pop').hidden = !open; el('usage-open').setAttribute('aria-expanded', String(open));
        if (open) void refresh();
    });
    document.addEventListener?.('click', (event) => { if (!el('usage-pop').hidden && !el('usage-pop').contains(event.target)) closeUsage(); });
    document.addEventListener?.('keydown', (event) => { if (event.key === 'Escape' && !el('usage-pop').hidden) { closeUsage(); el('usage-open').focus(); } });
    el('account-close').addEventListener('click', () => el('account-dialog').close());
    window.CompanionAccount = { setContext(value) {
        const newlyAdult = !adult && value.adult, gameEnded = gameBusy && !value.gameBusy;
        adult = value.adult; gameBusy = value.gameBusy; controls(); pollUsage();
        if (newlyAdult || (gameEnded && account?.daily)) void refresh();
    }, refresh() { void refresh(); }, setCallName(name) { callName = name; render(); },
    // Draws the window again (staging-reset.js after it added its button).
    redraw() { render(); },
    // The player's own invite link while it has seats left (renderer.js asks after the first play).
    // Today's share of the daily play limit, or null (renderer.js: Play together waits for the reset once it is used).
    daily,
    invite() { return account?.signedIn === true && account.invite && !account.invite.paused && account.invite.left > 0 ? { ...account.invite } : null; },
    // The waitlist (owner 2026-11-02): null, or { queued } while this signed-in account waits for an invite.
    waiting() { return account?.signedIn === true && account.inviteRequired === true ? { queued: account.queued === true } : null; },
    // Signed out, and the browser this app opened joined the waitlist (owner 2026-11-11).
    listed() { return account?.signedIn !== true && listed; },
    signOut() { void refresh('logout'); },
    // The website's account page, where an account without an age gives its birthday.
    openWebsite() { void refresh('website'); },
    // Starts the browser sign-in (again, while one waits); resolves like startSignIn. { reopen: true } opens the waiting
    // sign-in's page again instead of replacing it.
    signIn({ reopen = false } = {}) {
        if (!busy) return startSignIn(reopen);
        return new Promise(resolve => {
            signInNext?.resolve({ state: 'replaced' });
            signInNext = { resolve, reopen };
        });
    } };
    render();
})();
