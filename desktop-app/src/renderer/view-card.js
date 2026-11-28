// The main window's view card (owner 2026-11-20): under Play together, a small live picture of what Aro sees, so a
// player can tell at a glance what Aro's view is. A click opens it large in Mini (renderer.js, 'open-view').
// While the main window shows with Aro in the world, the card asks the main process for a preview (mini-window.js
// syncPreview): Aro's renderer only (session-view.js), drawn here at PREVIEW_FPS. A hidden or covered window, the
// icon-only sidebar or Aro out of the world stops it, so it costs nothing while the player is in the game. With the
// live preview off (Settings, or the card's hide button, renderer.js) the card is a pill and asks for nothing.
// data-state on the card: off (Aro is not in the world), loading, live, still (in the world, no picture here);
// data-preview: on or off.
(() => {
    const api = window.aroMini;
    const card = document.getElementById('aro-view-card');
    const open = document.getElementById('aro-view-open');
    const canvas = document.getElementById('aro-view-preview');
    if (!api || !card || !open || !canvas) return;
    const PREVIEW_FPS = 30;
    // A quick look at another window and back keeps the preview: each restart sends the terrain again.
    const HIDE_GRACE_MS = 3000;
    // No picture by then (the sampler gave up, session-view.js): the card shows its camera and stops asking until
    // the window shows again or Aro joins again. A click still opens the view in Mini, which tries every renderer.
    const STALL_MS = 20000;
    let active = false, previewOn = true, wanted = false, view = null, broken = false, stalled = false, hideTimer = null, stallTimer = null;
    const setState = (value) => { card.dataset.state = value; };
    // The icon-only sidebar hides the screen (styles.css), and a covered window counts as hidden.
    const shown = () => !document.hidden && canvas.getClientRects().length > 0;

    function request(on) {
        if (on === wanted) return;
        wanted = on;
        void api.action('preview', on)?.catch?.(() => {});
    }
    function stop() {
        clearTimeout(hideTimer); hideTimer = null;
        clearTimeout(stallTimer); stallTimer = null;
        request(false);
    }
    function armStall() {
        if (stallTimer !== null) return;
        stallTimer = setTimeout(() => {
            stallTimer = null;
            if (!wanted || card.dataset.state === 'live') return;
            stalled = true; stop(); setState('still');
        }, STALL_MS);
    }
    function sync() {
        if (!active || !previewOn) { stop(); return; }
        if (broken || stalled) { stop(); setState('still'); return; }
        if (shown()) {
            clearTimeout(hideTimer); hideTimer = null;
            if (!wanted) { request(true); if (card.dataset.state !== 'live') setState('loading'); armStall(); }
        } else if (wanted && hideTimer === null) {
            // A covered window waits a moment; the icon-only sidebar stops at once.
            if (document.hidden) hideTimer = setTimeout(stop, HIDE_GRACE_MS);
            else stop();
        }
    }
    function fail() {
        broken = true; stop();
        try { view?.clear(); } catch { /* a lost context has nothing left to free */ }
        view = null; setState('still');
    }

    api.onFrame((frame) => {
        if (!wanted || broken || frame?.type === 'native') return;
        if (!frame) {
            // Aro's chunks went away for a moment (another dimension, a respawn): the sampler sends them again.
            view?.clear({ keepAssets: true }); setState('loading'); armStall();
            return;
        }
        if (!view) {
            try { view = window.createVoxelView(canvas, { maxFps: PREVIEW_FPS }); } catch { fail(); return; }
        }
        if (view.render(frame)) { clearTimeout(stallTimer); stallTimer = null; setState('live'); }
        else if (card.dataset.state !== 'live') setState('loading');
    });
    canvas.addEventListener('webglcontextlost', fail);
    canvas.addEventListener('viewerror', fail);
    canvas.addEventListener('viewready', () => { if (wanted && view) { clearTimeout(stallTimer); stallTimer = null; setState('live'); } });
    new ResizeObserver(() => { view?.redraw(); sync(); }).observe(card);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) stalled = false; sync(); });

    window.AroViewCard = {
        // inGame: Aro is in the world; enabled: the card can open the view (renderer.js controls()); name: the
        // player's name for their Aro; preview: the account's live preview choice (on unless false).
        update({ inGame, enabled, name, preview = true }) {
            const aro = typeof name === 'string' && name ? name : 'Aro';
            const label = `Watch ${aro}`;
            if (card.querySelector('#aro-view-label').textContent !== label) card.querySelector('#aro-view-label').textContent = label;
            open.setAttribute('aria-label', label);
            // The empty screen says when the card works; in the world the picture says what it is.
            const waiting = `Available when ${aro} is in your world`;
            card.querySelector('#aro-view-note').textContent = waiting;
            card.querySelector('#aro-view-note').hidden = inGame === true;
            open.title = inGame && enabled ? `See what ${aro} sees` : inGame ? label : waiting;
            const nextPreview = preview !== false;
            if (nextPreview !== previewOn) {
                previewOn = nextPreview;
                card.dataset.preview = previewOn ? 'on' : 'off';
                if (!previewOn) {
                    stop();
                    // Turned on again later, the card starts from its camera, not an old picture.
                    view?.clear(); if (active) setState('still');
                } else stalled = false;
            }
            const next = inGame === true && enabled === true;
            if (next !== active) {
                active = next; stalled = false; broken = false;
                if (active) setState('still');
                else {
                    stop();
                    // The next time Aro is in a world the card starts from its camera, not an old picture.
                    view?.clear(); setState('off');
                }
            }
            sync();
        }
    };
})();
