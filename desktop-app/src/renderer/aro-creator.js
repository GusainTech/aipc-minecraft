// The Aro character creator, in two places with the same controls (#creator-body moves between them):
// - the first-run window (skippable, keeps the default look): colors, and the name when signed in;
// - the sidebar's Customize page (#530: one click from home instead of Settings > Character): colors, the
//   name and, signed in, what the player writes about their own Aro (Play style and Personality).
// A tab per part (body, ring and eyes; the headset stays white), the figure on the left and that part's swatches
// on the right. Each part's last swatch, Custom, swaps the swatches for a color picker (#209): a saturation and
// brightness square, a hue bar and the hex value, for any #RRGGBB. The main process validates the choice and
// keeps it on the signed-in Aro account. Signed in, Aro's name under the figure renames Aro (#530): a Minecraft
// name, with one red line only when there is a problem, and saving locked until it is fixed. Renaming an Aro that
// has played asks first (its items move to the new name).
(() => {
    'use strict';
    const api = window.companion, rig = window.AroRig;
    const el = id => document.getElementById(id);
    if (!rig || typeof api?.getCharacter !== 'function' || typeof api.saveCharacter !== 'function' || typeof api.skipCharacter !== 'function') return;
    const LABELS = { body: 'Body', ring: 'Ring', eyes: 'Eyes' };
    const EXPRESSION = 'happy';
    const dialog = el('creator-dialog'), body = el('creator-body');
    // mode: 'first-run' (the window) or 'page' (the Customize page). saved: what the account holds now, to tell
    // whether the page has changes to save.
    let figure = null, look = null, active = rig.CHOOSABLE[0], firstRun = false, busy = false, loaded = false, settle = null;
    let mode = null, saved = { look: null, playStyle: '', about: '' }, texts = { editable: false }, savedTimer = 0;
    // picking: the part whose color picker shows (null: the swatches); hsv: the picker's color.
    let picking = null, hsv = { h: 0, s: 0, v: 0 }, dragging = false;
    // aro: the Name field's state (editable, the saved name or null for Aro, played, inGame); nameRefused: the main
    // process's reason for the last name it refused, until the field changes.
    let aro = { editable: false, saved: null, played: false, inGame: false }, nameRefused = '';
    const shown = name => name ?? 'Aro';
    // The problems the field shows as the player types; main also refuses names of others and words not allowed.
    function nameProblem(value) {
        if (value.length < 3) return 'At least 3 characters';
        if (/[^A-Za-z0-9_]/.test(value)) return 'Letters, numbers and _ only';
        return value.length > 16 ? 'At most 16 characters' : '';
    }
    const nameValue = () => el('creator-aro-name').value.trim();
    // The name to save, or null when it is the saved one (Aro and aro are the same default Aro).
    function nameWanted() {
        if (!aro.editable) return null;
        const value = nameValue();
        return value === shown(aro.saved) || (aro.saved === null && value.toLowerCase() === 'aro') ? null : value;
    }
    function nameError() { return aro.editable ? (nameProblem(nameValue()) || nameRefused) : ''; }
    // Rename Aro to Bolt? Resolves true for Rename, false for Cancel or Escape.
    function confirmRename(name) {
        const ask = el('rename-confirm'), before = shown(aro.saved), after = name.toLowerCase() === 'aro' ? 'Aro' : name;
        el('rename-confirm-text').textContent = `Rename ${before} to ${after}?`;
        el('rename-confirm-detail').textContent = `${after} keeps ${before}’s items in your worlds.`;
        el('rename-confirm-next').hidden = !aro.inGame;
        return new Promise(resolve => {
            const done = answer => { el('rename-confirm-go').onclick = null; el('rename-confirm-cancel').onclick = null; ask.onclose = null;
                if (ask.open) ask.close(); resolve(answer); };
            el('rename-confirm-go').onclick = () => done(true);
            el('rename-confirm-cancel').onclick = () => done(false);
            ask.onclose = () => done(false);
            ask.showModal();
        });
    }
    const tabs = {};
    const clamp = value => Math.min(1, Math.max(0, value));
    function hexToHsv(hex) {
        const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
        const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
        const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return { h: h * 60, s: max ? d / max : 0, v: max };
    }
    function hsvToHex({ h, s, v }) {
        const channel = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
        return `#${[5, 3, 1].map(n => Math.round(channel(n) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
    }
    // A grey or black has no hue of its own: the hue bar stays where it was.
    function pickerFrom(hex) { const next = hexToHsv(hex); hsv = next.s && next.v ? next : { ...next, h: hsv.h }; }

    function build() {
        for (const part of rig.CHOOSABLE) {
            const tab = document.createElement('button');
            tab.type = 'button'; tab.className = 'creator-tab'; tab.id = `creator-tab-${part}`;
            tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', `creator-swatches-${part}`);
            const dot = document.createElement('span'); dot.className = 'creator-tab-dot'; dot.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span'); label.textContent = LABELS[part];
            tab.append(dot, label);
            tab.addEventListener('click', () => select(part));
            tab.addEventListener('keydown', event => {
                const order = rig.CHOOSABLE, at = order.indexOf(part);
                const next = { ArrowRight: order[(at + 1) % order.length], ArrowLeft: order[(at + order.length - 1) % order.length],
                    Home: order[0], End: order[order.length - 1] }[event.key];
                if (!next) return;
                event.preventDefault(); select(next); tabs[next].tab.focus();
            });
            el('creator-tabs').append(tab);

            const panel = document.createElement('div');
            panel.id = `creator-swatches-${part}`; panel.className = 'creator-swatches';
            panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', tab.id);
            for (const entry of rig.PALETTE[part]) {
                const id = `creator-${part}-${entry.key}`;
                const swatch = document.createElement('span'); swatch.className = 'creator-swatch';
                const input = document.createElement('input');
                input.type = 'radio'; input.name = `creator-${part}`; input.id = id; input.value = entry.key;
                input.setAttribute('aria-label', `${LABELS[part]}: ${entry.name}`);
                const chip = document.createElement('label'); chip.htmlFor = id; chip.title = entry.name;
                chip.style.background = entry.swatch;
                input.addEventListener('change', () => { if (input.checked) change({ ...look, [part]: entry.key }); });
                swatch.append(input, chip); panel.append(swatch);
            }
            const swatch = document.createElement('span'); swatch.className = 'creator-swatch';
            const custom = document.createElement('input');
            custom.type = 'radio'; custom.name = `creator-${part}`; custom.id = `creator-${part}-custom`; custom.value = 'custom';
            custom.setAttribute('aria-label', `${LABELS[part]}: Custom color`);
            const chip = document.createElement('label'); chip.htmlFor = custom.id; chip.title = 'Custom color'; chip.className = 'creator-custom-chip';
            // A click opens the picker even when Custom is already the part's color.
            for (const type of ['change', 'click']) custom.addEventListener(type, () => { if (custom.checked) pick(part); });
            swatch.append(custom, chip); panel.append(swatch);
            el('creator-panels').append(panel);
            tabs[part] = { tab, dot, panel, custom, chip };
        }
        buildPicker();
        figure = rig.create(el('creator-stage'), { appearance: look, expression: EXPRESSION, label: 'Your Aro' });
        el('creator-save').addEventListener('click', save);
        el('creator-skip').addEventListener('click', skip);
        el('creator-form').addEventListener('submit', event => event.preventDefault());
        el('creator-aro-name').addEventListener('input', () => { nameRefused = ''; render(); });
        el('creator-aro-name').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); event.target.blur(); } });
        for (const id of ['creator-play-style', 'creator-about']) el(id).addEventListener('input', () => { error(''); render(); });
        // Escape is the same as Skip (the window opens only on first run).
        dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) skip(); });
        // The close event is queued and can arrive after the creator was opened again, so a stale
        // one is ignored; closes started here settle at once in finish().
        dialog.addEventListener('close', () => { if (!dialog.open) finish(); });
        loaded = true;
    }
    function buildPicker() {
        const sv = el('creator-picker-sv');
        const fromPointer = event => {
            const box = sv.getBoundingClientRect();
            hsv = { ...hsv, s: clamp((event.clientX - box.left) / box.width), v: 1 - clamp((event.clientY - box.top) / box.height) };
            applyPicker();
        };
        sv.addEventListener('pointerdown', event => {
            dragging = true;
            try { sv.setPointerCapture?.(event.pointerId); } catch { /* a pointer that already ended */ }
            fromPointer(event);
        });
        sv.addEventListener('pointermove', event => { if (dragging) fromPointer(event); });
        for (const type of ['pointerup', 'pointercancel']) sv.addEventListener(type, () => { dragging = false; });
        sv.addEventListener('keydown', event => {
            const step = event.shiftKey ? 0.1 : 0.02;
            const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowDown: [0, -step], ArrowUp: [0, step] }[event.key];
            if (!delta) return;
            event.preventDefault();
            hsv = { ...hsv, s: clamp(hsv.s + delta[0]), v: clamp(hsv.v + delta[1]) };
            applyPicker();
        });
        el('creator-picker-hue').addEventListener('input', () => { hsv = { ...hsv, h: Number(el('creator-picker-hue').value) || 0 }; applyPicker(); });
        // A typed value counts once it is six hex digits; leaving the field shows the color in use again.
        el('creator-picker-hex').addEventListener('input', () => {
            const typed = el('creator-picker-hex').value.trim().replace(/^#?/, '#').toUpperCase();
            if (!/^#[0-9A-F]{6}$/.test(typed)) return;
            pickerFrom(typed);
            change({ ...look, [picking]: typed }, { typing: true });
        });
        el('creator-picker-hex').addEventListener('change', () => render());
        el('creator-picker-back').addEventListener('click', () => { picking = null; render(); tabs[active].custom.focus(); });
    }
    function pick(part) {
        if (picking === part) return;
        picking = part;
        pickerFrom(rig.find(part, look[part]).color);
        render();
    }
    function applyPicker() { if (picking) change({ ...look, [picking]: hsvToHex(hsv) }); }
    // One frame is composed at a time; while the picker moves, only the newest look waits for it.
    let painting = null, repaint = false;
    function paint() {
        if (painting) { repaint = true; return; }
        painting = figure.set({ appearance: look, expression: EXPRESSION }).finally(() => {
            painting = null;
            if (repaint) { repaint = false; paint(); }
        });
    }
    function finish() { if (dialog.open) dialog.close(); const done = settle; settle = null; done?.(); }
    function select(part) { active = part; picking = null; render(); }
    function change(next, { typing = false } = {}) { look = next; error(''); render({ typing }); }
    function error(text) { el('creator-error').textContent = text; el('creator-error').hidden = !text; }
    function render({ typing = false } = {}) {
        paint();
        el('creator-hint').hidden = !rig.lowEyeContrast(look);
        for (const part of rig.CHOOSABLE) {
            const entry = rig.find(part, look[part]), { tab, dot, panel, custom, chip } = tabs[part], selected = part === active;
            tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1;
            dot.style.background = entry.swatch;
            panel.hidden = !selected || picking === part;
            const own = rig.isCustom(part, look[part]);
            chip.style.background = own ? entry.swatch : '';
            const input = own || picking === part ? custom : el(`creator-${part}-${entry.key}`); if (input) input.checked = true;
        }
        el('creator-picker').hidden = picking !== active;
        if (picking) {
            const hex = hsvToHex(hsv);
            el('creator-picker-sv').style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${Math.round(hsv.h)} 100% 50%))`;
            el('creator-picker-thumb').style.left = `${(hsv.s * 100).toFixed(1)}%`;
            el('creator-picker-thumb').style.top = `${((1 - hsv.v) * 100).toFixed(1)}%`;
            el('creator-picker-sv').setAttribute('aria-valuetext', `Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`);
            el('creator-picker-hue').value = String(Math.round(hsv.h));
            if (!typing) el('creator-picker-hex').value = hex;
        }
        el('creator-name').textContent = picking === active ? 'Custom' : rig.find(active, look[active]).name;
        for (const id of ['creator-save', 'creator-skip']) el(id).disabled = busy;
        const problem = nameError();
        el('creator-aro-name-row').hidden = !aro.editable;
        el('creator-aro-name').disabled = busy;
        el('creator-aro-name').setAttribute('aria-invalid', String(Boolean(problem)));
        el('creator-aro-name-error').textContent = problem;
        el('creator-aro-name-error').hidden = !problem;
        // While Aro is in a world, one line under the name says when a new name starts (the rename question says it too).
        el('creator-aro-name-note').hidden = Boolean(problem) || !aro.inGame || !nameWanted();
        el('creator-texts').hidden = mode !== 'page' || !texts.editable;
        for (const id of ['creator-play-style', 'creator-about']) el(id).disabled = busy;
        if (problem || (mode === 'page' && !changed())) el('creator-save').disabled = true;
        el('creator-form').setAttribute('aria-busy', String(busy));
        el('creator-save').textContent = busy ? 'Saving…' : mode === 'page' ? 'Save' : 'Done';
        el('creator-skip').hidden = !firstRun;
    }
    const textValue = id => el(id).value.trim();
    const sameLook = (a, b) => Boolean(a && b) && rig.PARTS.every(part => a[part] === b[part]);
    // Whether the page holds something the account does not have yet.
    function changed() {
        return !sameLook(look, saved.look) || nameWanted() !== null
            || (texts.editable && (textValue('creator-play-style') !== saved.playStyle || textValue('creator-about') !== saved.about));
    }
    async function save() {
        if (busy || nameError()) return;
        const name = nameWanted();
        if (name && aro.played && !(await confirmRename(name))) return;
        busy = true; error(''); clearTimeout(savedTimer); el('creator-saved').hidden = true; render();
        try {
            if (name) {
                const named = await api.saveAroName(name);
                // A name main refused stays in the field with its reason; anything else is the window's error line.
                if (!named?.ok && named?.code) { nameRefused = named.error || 'Pick another name'; return; }
                if (!named?.ok) throw new Error(named?.error || '');
                aro.saved = named.name ?? null;
                el('creator-aro-name').value = shown(aro.saved);
            }
            if (mode === 'page' && texts.editable && typeof api.saveAroTexts === 'function') {
                const playStyle = textValue('creator-play-style'), about = textValue('creator-about');
                if (playStyle !== saved.playStyle || about !== saved.about) {
                    const wrote = await api.saveAroTexts({ playStyle: playStyle || null, about: about || null });
                    if (!wrote?.ok) throw new Error(wrote?.error || '');
                    saved = { ...saved, playStyle: wrote.playStyle ?? '', about: wrote.about ?? '' };
                    el('creator-play-style').value = saved.playStyle; el('creator-about').value = saved.about;
                }
            }
            if (!sameLook(look, saved.look) || mode !== 'page') {
                const result = await api.saveCharacter({ ...look });
                if (!result?.ok) throw new Error(result?.error || '');
                saved = { ...saved, look: { ...look } };
            }
            busy = false;
            if (mode === 'page') {
                el('creator-saved').hidden = false;
                savedTimer = setTimeout(() => { el('creator-saved').hidden = true; }, 2500);
                listeners.forEach(listener => listener({ name: shown(aro.saved) }));
            } else finish();
        } catch (failure) { error(failure.message || 'Couldn’t save your Aro. Try again.'); }
        finally { busy = false; if (dialog.open || mode === 'page') render(); }
    }
    // Called after the page saved, so the sidebar's figure and name follow.
    const listeners = new Set();
    // Skipping never blocks the first conversation.
    async function skip() {
        if (busy) return;
        busy = true; render();
        try { await api.skipCharacter(); } catch { /* shown again on the next start */ }
        finally { busy = false; finish(); }
    }
    // Loads the account's Aro into the controls. Returns the character answer.
    async function load(next) {
        let character = null;
        try { character = await api.getCharacter(); } catch { character = null; }
        if (next === 'first-run' && (!character?.ok || character.creatorDone)) return null;
        // Without the saved look the creator still opens, starting from the first swatches.
        look = character?.ok ? { ...character.appearance } : Object.fromEntries(rig.PARTS.map(part => [part, rig.PALETTE[part][0].key]));
        mode = next; firstRun = next === 'first-run'; active = rig.CHOOSABLE[0]; busy = false; picking = null;
        aro = { editable: character?.ok === true && character.nameEditable === true && typeof api.saveAroName === 'function',
            saved: typeof character?.name === 'string' ? character.name : null, played: character?.played === true, inGame: character?.inGame === true };
        texts = { editable: aro.editable && typeof api.saveAroTexts === 'function' };
        saved = { look: character?.ok ? { ...character.appearance } : null,
            playStyle: typeof character?.playStyle === 'string' ? character.playStyle : '', about: typeof character?.about === 'string' ? character.about : '' };
        nameRefused = '';
        el('creator-aro-name').value = shown(aro.saved);
        el('creator-play-style').value = saved.playStyle; el('creator-about').value = saved.about;
        el('creator-saved').hidden = true;
        if (!loaded) build();
        error(character?.ok ? '' : 'Couldn’t load your saved Aro. You can still choose colors and save.');
        return character ?? {};
    }
    async function show(next) {
        if (dialog.open) return;
        // The window takes the controls back from the page.
        const top = dialog.querySelector('.creator-top');
        if (body.parentNode !== dialog && typeof top?.after === 'function') top.after(body);
        if (!(await load(next))) return;
        el('creator-heading').textContent = 'Customize your Aro';
        render();
        return new Promise(resolve => {
            settle = () => resolve(true); dialog.showModal();
        });
    }
    // The Customize page: the controls move into it. Unsaved changes stay while the app runs. rename: from the pencil
    // beside Aro's name in the sidebar (owner 2026-11-16), the name field is selected, ready to type.
    async function showPage(rename = false) {
        if (dialog.open) return;
        el('aro-page-host').append(body);
        if (!(mode === 'page' && changed())) await load('page');
        render();
        if (rename && aro.editable) { el('creator-aro-name').focus(); el('creator-aro-name').select?.(); }
    }
    window.AroCreator = Object.freeze({
        // Resolves true once the first-run step is done, or at once (undefined) when it was already done or unavailable.
        firstRun: () => show('first-run').catch(() => {}),
        // Opens the Customize page's controls (renderer.js shows the page itself).
        showPage: ({ rename = false } = {}) => showPage(rename).catch(() => {}),
        // Whether a rename can be offered: the creator saves names only for a signed-in account (main says nameEditable).
        canRename: () => typeof api.saveAroName === 'function',
        onSaved: (listener) => { listeners.add(listener); return () => listeners.delete(listener); }
    });
})();
