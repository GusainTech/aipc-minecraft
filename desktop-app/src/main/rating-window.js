import { fileURLToPath } from 'node:url';
import { isTrustedSenderUrl, RATING_CHANNELS } from './ipc-contract.js';

// After real play, the 1-5 rating of it in a window of its own (owner 2026-11-10): asked in the chat it was missed.
// The main window says when a play of 2+ minutes ended (renderer.js 'open'); this controller keeps that owed rating
// until it may show (services.playRatingMoment): once the played world closed, or, while the world stays open after
// Aro left, the daily limit or an error, once the player is in Aro's window (owner 2026-11-22: never over the game).
// A blocked open waits for the next change (status, worlds, settings, Aro's window taking the focus) or a short retry.
// It stays until the player answers or closes it, then offers Discord and, once per account, the player's invite link.
// A rating still owed when the app closed is asked once in the next run (renderer.js 'resume', the account's
// playRatingDue). Scores are usage events, and so are rating_shown and rating_closed (codes and a time only); the
// account keeps completion and the owed note only.
const PAGE = new URL('../renderer/rating.html', import.meta.url);
// The card is 380x316; the window is transparent round it so the card's own rounded corners and shadow show on
// Windows 10 too, where a frameless window has square corners and no shadow (rating.css, the 28px margin).
export const RATING_SIZE = Object.freeze({ width: 520, height: 388 });
const FACE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const FACE_MAX = 200000;
const NAME_MAX = 40;
// A shown rating closed without an answer this many times stops asking for that play.
export const RATING_DUE_SHOWS = 2;
// A failed eligibility read (the account GET) is tried again after this, besides on the next change.
export const RATING_RETRY_MS = 15000;

// The player's own invite link as account-client.js reads it: the website's /i/ address and nothing else.
export function inviteUrl(value) {
    if (typeof value !== 'string' || value.length > 300) return null;
    let url;
    try { url = new URL(value); } catch { return null; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !url.pathname.startsWith('/i/')) return null;
    return url.href;
}

// The window in the middle of `over` (Aro's window, else the work area), kept inside the display's work area.
export function ratingBounds(display, over = display.workArea) {
    const { x, y, width, height } = display.workArea;
    const w = Math.min(RATING_SIZE.width, width), h = Math.min(RATING_SIZE.height, height);
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    return { x: clamp(Math.round(over.x + (over.width - w) / 2), x, x + width - w),
        y: clamp(Math.round(over.y + (over.height - h) / 2), y, y + height - h), width: w, height: h };
}

export function createRatingWindow({ BrowserWindow, screen, ipcMain, clipboard, main, mainUrl, preloadPath, services,
    setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout, now = Date.now }) {
    let win = null, ready = false, offer = null, openEpoch = 0, opening = false, due = null, retryTimer = null;
    let resumeValue = null, resumeTaken = false;
    // Whether the player is in Aro's window, from its own focus and blur (the game in front blurs it).
    let appInFront = Boolean(main.isFocused?.());
    const moment = () => ({ inApp: appInFront && !main.isDestroyed() && main.isVisible() && !main.isMinimized() });

    function send() {
        if (win && ready && offer) win.webContents.send(RATING_CHANNELS.state, { name: offer.name, face: offer.face, invite: Boolean(offer.invite) });
    }

    // Aro's window comes up right under the rating. While the game holds the foreground Windows refuses that (show(),
    // moveTop() and making it topmost all failed in the real checks of 2026-11-10); once the player clicks or types in
    // the rating, Aro holds the foreground and moveTop() works, so it is tried again then.
    function lift(current) {
        if (main.isDestroyed() || !main.isVisible() || win !== current) return;
        main.moveTop();
        current.moveTop();
    }

    function stopRetry() { cancel(retryTimer); retryTimer = null; }

    // Ends the window (and an open still preparing). A rating that showed sends rating_closed: how it was answered
    // (scored, dismissed) or else why it closed (closed by the player, replaced_by_play, app_quit, cancelled).
    function closeWindow(how) {
        openEpoch += 1;
        opening = false;
        if (!win) return;
        const current = win, shown = ready ? offer : null;
        win = null; ready = false; offer = null;
        if (shown) {
            services.trackUsage('rating_closed', { how: shown.scored ? 'scored' : shown.dismissed ? 'dismissed' : how,
                shown_ms: Math.max(0, now() - shown.shownAt) });
        }
        if (!current.isDestroyed()) current.destroy();
    }
    function dropDue() { due = null; stopRetry(); }

    async function tryShow() {
        stopRetry();
        if (!due || win || opening || main.isDestroyed()) return;
        if (services.isPlayRatingDone() || due.shows >= RATING_DUE_SHOWS) { dropDue(); return; }
        if (!services.playRatingMoment(moment())) return;
        const epoch = ++openEpoch, target = due;
        opening = true;
        let context = null;
        try { context = await services.preparePlayRating(moment()); } catch { context = null; }
        if (epoch !== openEpoch) return;
        opening = false;
        if (due !== target || main.isDestroyed()) return;
        if (!context) {
            // Still owed: the next change or this retry tries again (one failed check never loses the rating).
            retryTimer = later(() => { retryTimer = null; void tryShow(); }, RATING_RETRY_MS);
            retryTimer?.unref?.();
            return;
        }
        const mode = services.playRatingMoment(moment());
        if (!mode) return;
        const value = target.value;
        const name = typeof value?.name === 'string' && value.name.trim() ? value.name.trim().slice(0, NAME_MAX) : 'Aro';
        const face = typeof value?.face === 'string' && value.face.length <= FACE_MAX && FACE.test(value.face) ? value.face : '';
        offer = { context, name, face, invite: inviteUrl(value?.invite), mode, when: target.carried ? 'next_run' : mode,
            scored: false, inviteSeen: false, dismissed: false, shownAt: 0 };
        // The game is over, so Aro's window comes back (owner 2026-11-10: the rating sits on the app) and the rating
        // opens in its middle. While Aro Mini stands in for it (the main window hidden), the middle of the screen.
        if (main.isMinimized()) main.restore();
        const over = main.isVisible() ? main.getBounds() : null;
        const display = over ? screen.getDisplayMatching(over) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        // With the world closed it stays on top of everything; with the world open it is an ordinary window over Aro's,
        // so going back to the game covers it.
        const top = mode === 'world_closed';
        const current = new BrowserWindow({
            ...ratingBounds(display, over ?? undefined),
            frame: false, transparent: true, hasShadow: false, backgroundColor: '#00000000', show: false, alwaysOnTop: top,
            resizable: false, minimizable: false, maximizable: false, fullscreenable: false, title: `How was playing with ${name}?`,
            webPreferences: { preload: preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false }
        });
        win = current;
        current.setMenu(null);
        // The level Aro Mini uses: plain topmost can fall behind a non-topmost Windows taskbar.
        if (top && process.platform === 'win32') current.setAlwaysOnTop(true, 'pop-up-menu');
        current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        current.webContents.on('will-navigate', (event) => event.preventDefault());
        current.webContents.on('render-process-gone', () => { if (win === current) closeWindow('cancelled'); });
        // Closed some other way (Alt+F4): the player closed it.
        current.on('closed', () => { if (win === current) { closeWindow('closed'); dropDue(); } });
        current.webContents.on('input-event', (_event, input) => {
            if (['mouseDown', 'rawKeyDown', 'keyDown'].includes(input?.type)) lift(current);
        });
        void current.loadFile(fileURLToPath(PAGE)).catch(() => { if (win === current) closeWindow('cancelled'); });
    }

    // A play of 2+ minutes ended: its rating is owed. A new one replaces an unanswered question rather than stacking.
    function owe(value) {
        closeWindow('replaced_by_play');
        due = { value, carried: false, shows: 0 };
        resumeTaken = true;
        services.notePlayRatingDue();
        return tryShow();
    }
    // The main window is ready (renderer.js 'resume'): a rating an earlier run owed this account is asked once.
    function checkResume() {
        if (!resumeValue || resumeTaken || due || !services.carriedPlayRating()) return;
        resumeTaken = true;
        due = { value: resumeValue, carried: true, shows: 0 };
        return tryShow();
    }

    ipcMain.handle(RATING_CHANNELS.action, async (event, action, value) => {
        if (main.isDestroyed()) return null;
        const senderFrame = event.senderFrame;
        if (!senderFrame || senderFrame.detached) return null;
        if (event.sender === main.webContents && senderFrame === main.webContents.mainFrame && isTrustedSenderUrl(senderFrame.url, mainUrl)) {
            if (action === 'open') await owe(value);
            else if (action === 'resume') { resumeValue ??= value ?? {}; await checkResume(); }
            else if (action === 'close') { closeWindow(services.isCompanionActive?.() ? 'replaced_by_play' : 'cancelled'); dropDue(); }
            return null;
        }
        if (!win || win.isDestroyed() || event.sender !== win.webContents || senderFrame !== win.webContents.mainFrame
            || !isTrustedSenderUrl(senderFrame.url, PAGE.href)) throw new Error('Untrusted sender');
        if (!services.validRatingContext(offer.context)) { closeWindow('cancelled'); return null; }
        if (action === 'ready' && !ready) {
            // Checked again: the player may have gone back to the game while the page loaded. Still owed then.
            if (!services.canShowPlayRating(offer.context, moment())) { closeWindow('cancelled'); return null; }
            if (offer.mode === 'world_closed' && services.playRatingMoment(moment()) === 'in_app') { offer.mode = 'in_app'; win.setAlwaysOnTop(false); }
            ready = true;
            offer.shownAt = now();
            if (due) due.shows += 1;
            services.trackUsage('rating_shown', { when: offer.when });
            if (due?.carried) services.markPlayRatingShown();
            send();
            // The rating on top and focused so the keys answer it, Aro's window under it (lift).
            win.show();
            win.focus();
            lift(win);
        } else if (action === 'score' && !offer.scored && Number.isInteger(value) && value >= 0 && value <= 10) {
            // The NPS answer, 0-10 (owner 2026-11-27), in place of the 1-5 stars (session_rating) of earlier versions.
            offer.scored = true;
            dropDue();
            services.trackUsage('nps_rating', { score: value });
            void services.markPlayRated(offer.context)?.catch?.(() => {});
        } else if (action === 'dismiss' && !offer.scored && !offer.dismissed) {
            // Not now, × or Escape before rating: the third such close ends the window for this account.
            offer.dismissed = true;
            dropDue();
            void services.markPlayRatingDismissed(offer.context)?.catch?.(() => {});
        } else if (action === 'discord') {
            return services.openDiscord();
        } else if (action === 'invite-seen' && offer.invite && !offer.inviteSeen) {
            offer.inviteSeen = true;
            await services.markInvitePromptSeen();
        } else if (action === 'copy') {
            if (!offer.invite) return false;
            clipboard.writeText(offer.invite);
            return true;
        } else if (action === 'close') {
            // Not now, × or Escape leave the player on Aro's window, not on the game Windows would bring back. After
            // Discord the browser it opened keeps the front (rating.js sends no toAro then).
            if (value?.toAro === true && !main.isDestroyed() && main.isVisible()) main.focus();
            closeWindow('closed');
            dropDue();
        }
        return null;
    });

    // Playing with Aro again ends an owed rating (the next play of 2+ minutes owes its own). A world opening again
    // closes a rating shown on top for a closed world, which may then show once more (RATING_DUE_SHOWS).
    const onStatus = (status) => {
        if (['starting', 'in-game'].includes(status?.state)) { closeWindow('replaced_by_play'); dropDue(); }
        else if (status?.state === 'stopping') closeWindow('cancelled');
        else void tryShow();
    };
    const onWorlds = (worlds) => {
        if (worlds.length && offer?.mode === 'world_closed') closeWindow('replaced_by_play');
        void tryShow();
    };
    const onSettings = () => { checkResume(); void tryShow(); };
    const onInvalidated = (reason) => { closeWindow(reason === 'app_quit' ? 'app_quit' : 'cancelled'); dropDue(); };
    const onFocus = () => { appInFront = true; void tryShow(); };
    const onBlur = () => { appInFront = false; };
    services.on('rating-invalidated', onInvalidated);
    services.on('status-changed', onStatus);
    services.on('worlds-changed', onWorlds);
    services.on('settings-changed', onSettings);
    main.on('focus', onFocus);
    main.on('blur', onBlur);
    return {
        // The main window closed: the app is quitting.
        close() { closeWindow('app_quit'); dropDue(); },
        isOpen: () => Boolean(win),
        dispose() {
            closeWindow('app_quit'); dropDue();
            services.removeListener('rating-invalidated', onInvalidated);
            services.removeListener('status-changed', onStatus);
            services.removeListener('worlds-changed', onWorlds);
            services.removeListener('settings-changed', onSettings);
            if (!main.isDestroyed()) { main.removeListener('focus', onFocus); main.removeListener('blur', onBlur); }
            ipcMain.removeHandler(RATING_CHANNELS.action);
        }
    };
}
