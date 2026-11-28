// The Aro character look chosen in the first-run creator or Settings. This PC keeps it in
// memory only: the signed-in Aro account holds the saved copy the website reads, and a choice
// made while signed out waits here until this run signs in. Display only: the in-game
// appearance never changes. No electron import and no file access.
import { DEFAULT_APPEARANCE, isAppearance } from '@companion/protocol';

const copy = (look) => ({ ...look });
const sameLook = (a, b) => Boolean(a && b) && Object.keys(DEFAULT_APPEARANCE).every((part) => a[part] === b[part]);

// accountClient is the optional account client (saveSettings: the look is settings.appearance, one
// account preferences model); services pass every account
// read through observeAccount. get() waits up to waitMs for the first read, so a signed-in
// account that already has a look never sees the first-run step. Uploads run on one queue.
export function createCharacter({ accountClient = null, isClosing = () => false, waitMs = 8000 } = {}) {
    // look: the account's look or this run's choice; null follows DEFAULT_APPEARANCE.
    // pending: 'save' (this run's choice, not on the account yet) or 'skip' (adopt the account's
    // look, or save the default to an account without one). account: the latest read,
    // undefined before the first one and null when it failed.
    let look = null, pending = null, decided = false, account, queue = Promise.resolve(), markRead;
    const firstRead = new Promise((resolve) => { markRead = resolve; });
    function firstRunNeeded() {
        if (decided) return false;
        // Without account services (smoke and test runs) nothing can keep a choice past this run.
        if (!accountClient) return true;
        // Unknown, or a service without accounts: Settings > Character still opens it.
        if (!account?.enabled) return false;
        return !account.signedIn || !account.appearance;
    }
    function describe() {
        return { ok: true, appearance: copy(look ?? DEFAULT_APPEARANCE), defaultAppearance: copy(DEFAULT_APPEARANCE),
            creatorDone: !firstRunNeeded(), savedTo: account?.signedIn && !pending ? 'account' : 'memory' };
    }
    function remember(value) {
        account = { enabled: value.enabled !== false, signedIn: value.signedIn === true,
            appearance: isAppearance(value.settings?.appearance) ? copy(value.settings.appearance) : null };
        // Without a pending choice the account's look applies at once, so a getCharacter() right
        // after this read already sees it. Signing out takes it away; a waiting choice stays.
        if (!pending) look = account.signedIn && account.appearance ? copy(account.appearance) : null;
    }
    function serial(task) { const run = queue.then(task); queue = run.catch(() => {}); return run; }
    async function upload(choice) {
        const result = await accountClient?.saveSettings?.({ appearance: choice });
        if (!result?.ok || !result.settings) return result ?? null;
        // The account now holds the look it saved; without a pending choice it applies at once.
        if (account?.signedIn) {
            account.appearance = isAppearance(result.settings.appearance) ? copy(result.settings.appearance) : null;
            if (!pending) look = account.appearance ? copy(account.appearance) : null;
        }
        return result;
    }
    // A pending choice uploads; a pending skip adopts the account's look, or saves the default to
    // an account without one so the first-run step does not return. Otherwise the account's look
    // replaces the copy in memory.
    async function reconcile() {
        if (!account?.signedIn) return;
        if (pending === 'save' || (pending === 'skip' && !account.appearance)) {
            const kind = pending, choice = kind === 'save' ? copy(look) : copy(DEFAULT_APPEARANCE);
            const result = await upload(choice);
            // Still pending after a failure; the next account read retries. A newer choice stays pending for its own upload.
            if (result?.ok && account.signedIn && pending === kind && (kind === 'skip' || sameLook(look, choice))) { look = choice; pending = null; }
            return;
        }
        pending = null;
        look = account.appearance ? copy(account.appearance) : null;
    }
    return {
        async get() {
            if (accountClient && account === undefined) {
                await Promise.race([firstRead, new Promise((resolve) => { setTimeout(resolve, waitMs).unref?.(); })]);
            }
            return describe();
        },
        save(appearance) {
            if (!isAppearance(appearance)) return Promise.resolve({ ok: false, error: 'Choose colors from the list.' });
            if (isClosing()) return Promise.resolve({ ok: false, error: 'The app is closing.' });
            const choice = copy(appearance);
            return serial(async () => {
                if (account?.signedIn && accountClient?.saveSettings) {
                    const result = await upload(choice);
                    if (!result?.ok) return { ok: false, error: result?.error || 'Couldn’t save your Aro. Try again.' };
                }
                // Signed out (or signed out during the upload): kept here until sign-in.
                look = choice; pending = account?.signedIn ? null : 'save'; decided = true;
                return describe();
            });
        },
        // Skipping never fails or blocks the first conversation; the account keeps (or gets) a look.
        skip() {
            if (isClosing()) return Promise.resolve({ ok: false, error: 'The app is closing.' });
            return serial(async () => {
                if (!decided) { decided = true; pending ??= 'skip'; await reconcile(); }
                return describe();
            });
        },
        // Staging's account reset: the account has no look again, so the first run's creator shows once more.
        reset() { look = null; pending = null; decided = false; if (account) account.appearance = null; },
        // Every account read reconciles. Returns the result unchanged.
        observeAccount(result) {
            if (result?.ok && result.account && typeof result.account.signedIn === 'boolean') {
                remember(result.account);
                void serial(reconcile);
                markRead();
            } else if (result?.ok === false) {
                if (account === undefined) account = null;
                markRead();
            }
            return result;
        },
        // Resolves when queued saves and uploads have settled (tests, shutdown).
        settled: () => queue
    };
}
