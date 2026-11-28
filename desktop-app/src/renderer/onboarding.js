// How to play: "Let’s get you playing", a checklist at the top of the conversation (owner pick
// 2026-10-21, in place of a Driver.js tour). Its steps are grouped by where they happen, In Minecraft
// and In Aro, show real game screens up to the moment the player comes back to Aro, and check
// themselves off from what the app can see: a world found, Aro joining, Aro in the game (renderer.js
// passes that to sync()). It shows after the first-run creator and from Settings > How to play; Hide
// puts it away. Display only: Play together uses the sidebar's own button, and it stores nothing.
(() => {
    'use strict';
    const el = id => document.getElementById(id), api = window.companion;
    const guide = el('start-guide');
    if (!guide) return;
    // The game screens, each opened larger from its thumbnail.
    const SHOTS = Object.freeze({
        title: ['mc-title.webp', 'On the title screen, choose Singleplayer.'],
        worlds: ['mc-worlds.webp', 'Pick a world, then Play Selected World. Or create a new one.'],
        world: ['mc-world.webp', 'You’re in your world. Now come back to Aro and press Play together.'],
        chat: ['mc-chat.webp', 'Press T to open the chat, type, then press Enter. Aro answers right there.']
    });
    let shown = false;
    // World not showing? (#start-world-help): after the step has waited this long for a world, with nothing found and
    // nothing in the way, a button opens the game dialog's Open to LAN and port steps (owner 2026-11-24: 7 of 37
    // players never found a world). Each change of what the step says starts the wait again.
    const WORLD_HELP_MS = 45000;
    let waitState = '', waitTimer = null;
    function watchWait(next) {
        if (next === waitState) return;
        waitState = next;
        clearTimeout(waitTimer); waitTimer = null;
        el('start-world-help').hidden = true;
        if (next === 'waiting') waitTimer = setTimeout(() => { waitTimer = null; if (waitState === 'waiting') el('start-world-help').hidden = false; }, WORLD_HELP_MS);
    }

    // The supported versions come from the main process (the companion's table, "Java 1.20–1.20.6, 1.21–1.21.11,
    // 26.1–26.3"), one chip each. Without them the step only says to press Play.
    async function showVersions() {
        let support = null;
        try { support = await api?.getPlaySupport?.(); } catch { support = null; }
        const parts = typeof support?.versions === 'string' ? support.versions.split(',').map(part => part.trim()).filter(Boolean) : [];
        el('start-versions').replaceChildren(...parts.map(text => { const chip = document.createElement('span'); chip.textContent = text; return chip; }));
        el('start-versions').hidden = !parts.length;
        el('start-pick').hidden = !parts.length;
    }
    function mark(step, state) { el(`start-step-${step}`).dataset.state = state; }
    function say(id, text) { el(id).textContent = text; el(id).hidden = !text; }
    // world: the ready world's name, or ''; busy: an invite or a game is under way; playing: Aro is in
    // the game; canPlay: Play together can be pressed now; block: what keeps a world from being ready
    // (renderer.js setupBlock), so a player never waits for a world that cannot come.
    function sync({ world = '', busy = false, playing = false, canPlay = false, block = null } = {}) {
        const found = Boolean(world) || busy || playing;
        mark(1, found ? 'done' : 'now'); mark(2, found ? 'done' : 'now');
        mark(3, playing ? 'done' : found ? 'now' : 'later');
        mark(4, playing ? 'now' : 'later');
        const stuck = found ? null : block;
        say('start-world', world ? `Found your world: ${world}` : found ? '' : stuck ? stuck.title : 'Waiting for your world… Aro finds it by itself.');
        el('start-world').dataset.found = String(Boolean(world));
        el('start-world').dataset.blocked = String(Boolean(stuck));
        say('start-block-detail', stuck ? stuck.detail : '');
        el('start-block-help').hidden = !stuck?.help;
        // The Helper's one-time setup is a block too ('checking'), so the wait counts only a plain "Waiting for your world…".
        watchWait(found ? 'found' : stuck ? `block:${stuck.code}` : 'waiting');
        // Only once it can be pressed: before a world is found the sidebar's button stays usable (it opens the world
        // list), and a dimmed copy here read as the same action being unavailable (owner 2026-11-05).
        el('start-play').hidden = playing || busy || !world;
        el('start-play').disabled = !canPlay;
        say('start-play-status', playing ? 'Aro is in your world.' : busy ? 'Aro is joining your world…' : '');
    }
    function setShown(value) { shown = value; guide.hidden = !value; }

    el('start-hide').addEventListener('click', () => setShown(false));
    el('start-play').addEventListener('click', () => el('invite').click());
    el('start-block-help').addEventListener('click', () => el('invite').click());
    el('start-world-help').addEventListener('click', () => window.dispatchEvent(new CustomEvent('aro-world-help')));
    for (const [name, [file, caption]] of Object.entries(SHOTS)) {
        el(`start-shot-${name}`).addEventListener('click', () => {
            el('shot-image').src = `assets/how-to-play/${file}`;
            el('shot-image').alt = caption;
            el('shot-caption').textContent = caption;
            el('shot-dialog').showModal();
            el('shot-close').focus();
        });
    }
    el('shot-close').addEventListener('click', () => el('shot-dialog').close());
    // A click on the dimmed space around the picture closes it too.
    el('shot-dialog').addEventListener('click', event => { if (event.target === el('shot-dialog')) el('shot-dialog').close(); });

    window.AroOnboarding = Object.freeze({
        // Shows the checklist at the top of the conversation, with the step to do now in view. It is not
        // a dialog, so this resolves at once.
        open() {
            setShown(true); void showVersions();
            el('chat-scroll').scrollTop = 0; el('start-guide-title').focus({ preventScroll: true });
            [1, 2, 3, 4].map(step => el(`start-step-${step}`)).find(step => step.dataset.state === 'now')?.scrollIntoView?.({ block: 'nearest' });
            return Promise.resolve();
        },
        isOpen: () => shown,
        sync
    });
})();
