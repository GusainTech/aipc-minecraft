// The companion's figure in the sidebar and in How to play: the Aro the player chose in the
// creator, drawn from the original renders by aro-rig.js and recolored with the saved look
// (window.companion.getCharacter()). renderer.js derives data-state and data-gesture; each state
// shows one of the nine expressions and companion-avatar.css adds a short motion. A fixed
// data-pose (How to play) overrides the state. Display only: the look is never written here.
(() => {
    'use strict';
    const rig = window.AroRig, api = window.companion;
    if (!rig) return;
    const EXPRESSIONS = Object.freeze({ still: 'neutral', idle: 'neutral', greeting: 'happy', listening: 'neutral', thinking: 'thinking',
        reply: 'happy', connecting: 'focused', playing: 'gaming', celebrating: 'excited', leaving: 'wink', error: 'sorry', caring: 'neutral' });
    // Gestures that vary a state's pose as well as its motion.
    const GESTURES = Object.freeze({ 'soft-smile': 'wink' });
    // The main process answers once the first account read is in (or after its own wait); the
    // sidebar figure stays hidden that long, at most this, so a chosen look does not flash the default.
    const LOOK_WAIT_MS = 1500;
    const POSES = [...new Set([...Object.values(EXPRESSIONS), ...Object.values(GESTURES), 'nemesis'])];
    const figures = new Map();
    let look = null, reads = 0, known = false, warming = 0;
    const same = (a, b) => rig.PARTS.every(part => a?.[part] === b?.[part]);
    const expressionOf = avatar => avatar.dataset.pose || (avatar.dataset.nemesis === 'true' ? 'nemesis' : null) || GESTURES[avatar.dataset.gesture] || EXPRESSIONS[avatar.dataset.state] || 'neutral';
    function express(avatar) {
        const figure = figures.get(avatar), expression = expressionOf(avatar);
        if (figure && figure.element.dataset.expression !== expression) void figure.set({ expression });
    }
    // A posed figure (How to play) shows the default at once instead of waiting for the look.
    for (const avatar of document.querySelectorAll('.companion-avatar')) {
        const ground = document.createElement('span'); ground.className = 'avatar-ground';
        const body = document.createElement('span'); body.className = 'avatar-body';
        avatar.replaceChildren(ground, body);
        if (!avatar.dataset.pose) avatar.dataset.look = 'waiting';
        figures.set(avatar, rig.create(body, { appearance: look, expression: expressionOf(avatar), label: 'Your Aro', fit: true }));
    }
    const reveal = () => { for (const avatar of figures.keys()) delete avatar.dataset.look; };
    // A figure inside a dialog has no size until the dialog opens, so it is drawn again then.
    const observer = new MutationObserver(records => {
        for (const { target } of records) {
            if (figures.has(target)) express(target);
            else if (target.open) for (const [avatar, figure] of figures) if (target.contains(avatar)) void figure.set({});
        }
    });
    for (const avatar of figures.keys()) {
        observer.observe(avatar, { attributes: true, attributeFilter: ['data-state', 'data-gesture', 'data-pose', 'data-nemesis'] });
        const dialog = avatar.closest?.('dialog');
        if (dialog) observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    }
    // Composes the sidebar's other poses for the current look one at a time while the window is
    // idle, so a state change (a send, a reply, joining a game) only repaints. A new look starts over.
    function warm() {
        const run = ++warming, queue = [...POSES];
        const sidebar = [...figures].filter(([avatar]) => !avatar.dataset.pose).map(([, figure]) => figure);
        const idle = callback => (typeof window.requestIdleCallback === 'function' ? window.requestIdleCallback(callback, { timeout: 3000 }) : setTimeout(callback, 250));
        const next = () => {
            const name = queue.shift();
            if (run !== warming || !name) return;
            Promise.all(sidebar.map(figure => figure.prepare(name))).catch(() => {}).then(() => idle(next));
        };
        idle(next);
    }
    // The chat's small Aro (renderer.js): the head of the Neutral figure for the current look, cut
    // from the 640 x 672 frame once per look by a rig kept out of the page and shared as one image.
    const FACE = Object.freeze({ x: 108, y: 8, size: 420, pixels: 144 });
    const faceListeners = new Set();
    let face = '', faceRig = null, faceRun = 0;
    async function paintFace() {
        const run = ++faceRun;
        if (faceRig) await faceRig.set({ appearance: look });
        else { faceRig = rig.create(document.createElement('div'), { appearance: look, expression: 'neutral', label: 'Aro' }); await faceRig.ready; }
        const source = faceRig.element.querySelector?.('.aro-canvas');
        if (run !== faceRun || faceRig.element.dataset.ready !== 'true' || !source?.width) return;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = FACE.pixels;
        const context = canvas.getContext('2d');
        context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
        context.drawImage(source, FACE.x, FACE.y, FACE.size, FACE.size, 0, 0, FACE.pixels, FACE.pixels);
        const url = canvas.toDataURL?.('image/png');
        if (!url || url === face) return;
        face = url;
        for (const listener of faceListeners) listener(face);
    }
    function onFace(listener) { faceListeners.add(listener); if (face) listener(face); }
    // A friend's picture (the Friends tab, decision 17): the head of the Neutral figure for that friend's look, drawn
    // the same way, one at a time on one rig kept out of the page, and kept per look. null is the default look.
    const friendFaces = new Map();
    let friendRig = null, friendQueue = Promise.resolve();
    function faceFor(appearance) {
        const known = appearance && rig.PARTS.every(part => typeof appearance[part] === 'string');
        const key = known ? JSON.stringify(rig.PARTS.map(part => appearance[part])) : 'default';
        if (!friendFaces.has(key)) {
            const drawn = friendQueue.then(async () => {
                const lookFor = known ? Object.fromEntries(rig.PARTS.map(part => [part, appearance[part]])) : null;
                if (friendRig) await friendRig.set({ appearance: lookFor });
                else { friendRig = rig.create(document.createElement('div'), { appearance: lookFor, expression: 'neutral', label: 'Aro' }); await friendRig.ready; }
                const source = friendRig.element.querySelector?.('.aro-canvas');
                if (!source?.width) return '';
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = FACE.pixels;
                const context = canvas.getContext('2d');
                context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
                context.drawImage(source, FACE.x, FACE.y, FACE.size, FACE.size, 0, 0, FACE.pixels, FACE.pixels);
                return canvas.toDataURL?.('image/png') ?? '';
            }).catch(() => '');
            friendQueue = drawn;
            if (friendFaces.size > 200) friendFaces.clear();
            friendFaces.set(key, drawn);
        }
        return friendFaces.get(key);
    }
    // Reads the saved look again; the newest read wins. A failed read keeps the current look
    // (the default before the first successful read).
    async function refresh() {
        const read = ++reads;
        let character = null;
        try { character = await api?.getCharacter?.(); } catch { character = null; }
        if (read !== reads) return;
        const changed = character?.ok && !same(character.appearance, look);
        if (changed) {
            look = Object.fromEntries(rig.PARTS.map(part => [part, character.appearance[part]]));
            for (const figure of figures.values()) void figure.set({ appearance: look });
        }
        if (changed || !known) { warm(); void paintFace().catch(() => {}); }
        known = true;
        reveal();
    }
    // An account read can adopt a look saved on another device (account-ui.js).
    window.addEventListener('companion-account-read', () => { void refresh(); });
    window.CompanionAvatar = Object.freeze({ refresh, onFace, faceFor });
    // A slow first read: the default look shows in the sidebar and the chat until it arrives.
    setTimeout(() => { reveal(); if (!known) void paintFace().catch(() => {}); }, LOOK_WAIT_MS);
    void refresh();
})();
