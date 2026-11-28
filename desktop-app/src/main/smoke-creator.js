import { setSmokeViewport } from './smoke-viewport.js';
// Offline proof of the first-run Aro creator in the real renderer, preload and IPC, called by the
// smoke conversation check right after the age step. Smoke mode has no account service,
// so the look stays in memory only. No game, account or network is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkTitleStrip } from './smoke-titlebar.js';

// The headset is not chosen (owner decision 2026-10-22), so it keeps the default white.
const LOOK = { body: 'navy', ring: 'tangerine', eyes: 'white', headset: 'white' };
// A belly pixel in every expression's art (scripts/aro/build-art.js framing), in canvas pixels.
const BELLY = { x: 320, y: 430 };

export async function checkCreatorUi(win, services, captureDir) {
    const run = code => win.webContents.executeJavaScript(code);
    async function until(code, tries = 250) {
        for (let i = 0; i < tries; i++) { if (await run(code)) return; await new Promise(resolve => setTimeout(resolve, 20)); }
        throw new Error(`Creator UI did not settle: ${code}`);
    }
    const media = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    const figure = "document.querySelector('#creator-stage .aro-figure')";
    const belly = () => run(`Array.from(${figure}.querySelector('.aro-canvas').getContext('2d').getImageData(${BELLY.x}, ${BELLY.y}, 1, 1).data)`);
    async function capture(name) {
        if (!captureDir) return;
        win.showInactive();
        await run('document.fonts.ready.then(() => new Promise(resolve => setTimeout(() => requestAnimationFrame(() => resolve(true)), 450)))');
        await fs.mkdir(captureDir, { recursive: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    }
    const layout = () => run(`(() => {
        const dialog = document.getElementById('creator-dialog'), rect = dialog.getBoundingClientRect(), done = document.getElementById('creator-save').getBoundingClientRect();
        const art = ${figure}.getBoundingClientRect();
        return { dialog: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }, figure: { width: art.width, height: art.height },
            viewport: { width: innerWidth, height: innerHeight }, horizontalScroll: dialog.scrollWidth > dialog.clientWidth,
            verticalScroll: dialog.scrollHeight > dialog.clientHeight, doneVisible: done.bottom <= rect.bottom && done.top >= rect.top,
            pageOverflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight };
    })()`);
    const fits = (box, name) => {
        assert.ok(box.dialog.top >= 0 && box.dialog.bottom <= box.viewport.height && box.dialog.left >= 0 && box.dialog.right <= box.viewport.width, `${name}: the creator fits the window`);
        assert.equal(box.horizontalScroll, false, `${name}: no sideways scrolling`);
        assert.equal(box.verticalScroll, false, `${name}: everything fits without scrolling`);
        assert.equal(box.doneVisible, true, `${name}: Done is in view`);
        assert.equal(box.pageOverflow, false, `${name}: no page overflow`);
        assert.ok(box.figure.width > 120 && box.figure.height > 120, `${name}: the character is drawn`);
    };
    const proof = { checks: [] };

    // First run: the creator follows the age step and comes before the conversation.
    await until("document.getElementById('creator-dialog').open");
    assert.equal((await services.getCharacter()).creatorDone, false);
    assert.equal(await run("document.getElementById('creator-heading').textContent"), 'Customize your Aro');
    assert.equal(await run("!document.getElementById('creator-skip').hidden"), true, 'First run offers Skip for now');
    await until(`${figure}?.dataset.ready === 'true'`);
    assert.equal(await run(`${figure}.getAttribute('aria-label')`), 'Your Aro: Powder blue body, Sunset ring, Navy eyes');
    const original = await belly();
    assert.ok(original[3] === 255 && original[2] > original[0] + 40, `The default look shows the original powder blue art (${original})`);
    assert.deepEqual(await run("[document.querySelectorAll('#creator-form input[type=radio]').length, document.querySelectorAll('#creator-tabs [role=tab]').length]"), [32, 3]);
    assert.equal(await run("document.getElementById('creator-tab-headset')"), null, 'No headset tab');
    assert.equal(await run("[...document.querySelectorAll('.creator-swatches')].filter(panel => panel.offsetParent !== null).map(panel => panel.id).join()"), 'creator-swatches-body', 'Only the Body swatches show');
    assert.ok(await run(`${figure}.querySelector('.aro-breath').getAnimations().length`) > 0, 'Idle breathing runs with motion allowed');
    assert.equal(await run(`!${figure}.querySelector('.aro-blink').hidden`), false, 'The creator shows Happy, which has no blink frame');
    proof.checks.push('first-run-after-consent', 'original-art-for-default-look', 'idle-motion');
    win.webContents.debugger.attach('1.3');
    try {
        await media('reduce');
        await until(`${figure}.querySelector('.aro-breath').getAnimations().length === 0 && ${figure}.querySelector('.aro-blink').getAnimations().length === 0`);
        proof.checks.push('reduced-motion-still');
    } finally {
        await media('no-preference');
        win.webContents.debugger.detach();
    }
    fits(await layout(), 'wide');
    await capture('creator-01-first-run');

    // Custom swaps the body swatches for the color picker (#209): a pointer on the square and a typed hex
    // both repaint the body, and the picker fits the window at both sizes.
    await run("document.getElementById('creator-body-custom').click()");
    await until("!document.getElementById('creator-picker').hidden && document.getElementById('creator-swatches-body').hidden");
    assert.equal(await run("document.getElementById('creator-picker-hex').value"), '#A9C6EE', 'Custom starts from the current color');
    await run(`(() => {
        const sv = document.getElementById('creator-picker-sv'), box = sv.getBoundingClientRect();
        for (const type of ['pointerdown', 'pointerup']) sv.dispatchEvent(new PointerEvent(type, { clientX: box.right - 2, clientY: box.top + 2, pointerId: 1, bubbles: true }));
    })()`);
    assert.match(await run("document.getElementById('creator-picker-hex').value"), /^#[0-9A-F]{6}$/);
    await run("const hex = document.getElementById('creator-picker-hex'); hex.value = '#D02020'; hex.dispatchEvent(new Event('input', { bubbles: true }))");
    await until(`${figure}.dataset.ready === 'true' && ${figure}.getAttribute('aria-label') === 'Your Aro: Custom body, Sunset ring, Navy eyes'`);
    const red = await belly();
    assert.ok(red[0] > red[1] + 60 && red[0] > red[2] + 60, `The picked color repaints the body (${red})`);
    fits(await layout(), 'picker');
    await capture('creator-04-picker');
    await setSmokeViewport(win, 640, 580);
    await new Promise(resolve => setTimeout(resolve, 150));
    fits(await layout(), 'compact picker');
    await capture('creator-05-compact-picker');
    await setSmokeViewport(win, 1080, 800);
    await run("document.getElementById('creator-picker-back').click()");
    await until("document.getElementById('creator-picker').hidden && !document.getElementById('creator-swatches-body').hidden && document.getElementById('creator-body-custom').checked");
    proof.checks.push('color-picker');

    // Choose colors the way a player does: a part tab, then one of its swatches.
    for (const [part, color] of Object.entries(LOOK).filter(([part]) => part !== 'headset')) {
        await run(`document.getElementById('creator-tab-${part}').click()`);
        await until(`document.getElementById('creator-swatches-${part}').offsetParent !== null && document.getElementById('creator-tab-${part}').getAttribute('aria-selected') === 'true'`);
        assert.ok(await run(`document.querySelector('label[for="creator-${part}-${color}"]').getBoundingClientRect().width`) > 30, `${part} swatches are big enough to click`);
        await run(`document.getElementById('creator-${part}-${color}').click()`);
    }
    await until(`${figure}.dataset.ready === 'true' && ${figure}.getAttribute('aria-label') === 'Your Aro: Navy body, Tangerine ring, White eyes'`);
    assert.equal(await run("document.getElementById('creator-name').textContent"), 'White');
    const navy = await belly();
    // The rounder 2026-10-22 belly catches more light there; navy still sums far below powder blue (about 620).
    assert.ok(navy[0] + navy[1] + navy[2] < 240 && navy[2] > navy[0] + 30, `The body is recolored navy (${navy})`);
    assert.equal(await run("document.getElementById('creator-hint').hidden"), true, 'White eyes read well on navy');
    await run("document.getElementById('creator-tab-body').click()");
    await capture('creator-02-recolored');
    await setSmokeViewport(win, 640, 580);
    await new Promise(resolve => setTimeout(resolve, 150));
    fits(await layout(), 'compact');
    await checkTitleStrip(run, 'Creator at 640x580');
    await capture('creator-03-compact');
    await setSmokeViewport(win, 1080, 800);
    proof.checks.push('tabs-and-swatches', 'recolor-from-original', 'compact-layout');

    await run("document.getElementById('creator-save').click()");
    await until("!document.getElementById('creator-dialog').open");
    const saved = await services.getCharacter();
    assert.deepEqual({ ...saved.appearance }, LOOK, 'The choice reached the main process');
    assert.deepEqual([saved.creatorDone, saved.savedTo], [true, 'memory'], 'Smoke mode has no account: the look stays in memory');
    proof.checks.push('save-through-ipc');
    if (captureDir) await fs.writeFile(path.join(captureDir, 'creator-proof.json'), JSON.stringify({ ok: true, ...proof,
        scope: 'Real renderer, preload, IPC and services in smoke mode with a temp userData. No account service: the server round trip is covered by products/server/test/desktop-account-integration.test.js.' }, null, 2));
    return { reopen: () => reopenFromSettings(win, run, until, services, capture) };
}

// Save in view (owner 2026-11-24: Save sat under the colours and both texts, below the fold): on the Customize page the
// save row stays at the bottom of the page's visible area while the page scrolls behind it, in My Aro and Rival, at a
// short and the smallest window. The My Aro / Rival switch can be pressed while a game
// runs, and then one line says the choice applies the next time Aro joins; the sidebar figure keeps the running game's.
async function checkPinnedSave(win, run, until, services, pageCapture, type) {
    const saveRow = () => run(`(() => {
        const scroller = document.querySelector('#aro-page .aro-page-scroll'), footer = document.querySelector('#aro-page .creator-footer');
        const save = document.getElementById('creator-save'), view = scroller.getBoundingClientRect(), row = footer.getBoundingClientRect(), button = save.getBoundingClientRect();
        const hit = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
        const saved = document.getElementById('creator-saved');
        return { inView: button.top >= view.top && button.bottom <= view.bottom, pinned: Math.abs(row.bottom - view.bottom) <= 1.5,
            clickable: save.contains(hit), scrolls: scroller.scrollHeight > scroller.clientHeight + 1, savedInRow: footer.contains(saved) };
    })()`);
    const scroll = (where) => run(`(() => { const s = document.querySelector('#aro-page .aro-page-scroll'); s.scrollTop = ${where === 'top' ? 0 : where === 'middle' ? 's.scrollHeight / 3' : 's.scrollHeight'}; return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))); })()`);
    try {
        await type('creator-play-style', 'Builds first, asks later.');
        await until("!document.getElementById('creator-save').disabled");
        for (const [width, height] of [[1080, 580], [900, 640], [640, 580]]) {
            await setSmokeViewport(win, width, height);
            for (const where of ['top', 'middle', 'bottom']) {
                await scroll(where);
                const row = await saveRow();
                assert.ok(row.scrolls, `${width}x${height}: the page scrolls in a short window`);
                assert.deepEqual([row.inView, row.pinned, row.clickable, row.savedInRow], [true, true, true, true], `${width}x${height}, scrolled to the ${where}: Save stays in view at the bottom ${JSON.stringify(row)}`);
            }
            await scroll('middle');
            await checkTitleStrip(run, `Customize scrolled with Save pinned at ${width}x${height}`);
            await pageCapture(`creator-13-page-save-${width}x${height}-mine`);
        }
        // Rival while a game of the player's own Aro starts: the switch still works, says it waits, and the figure keeps
        // the game's Aro. A starting game, not one in the world, so the chat gets no joined or left line here.
        await setSmokeViewport(win, 1080, 580);
        services.emit('status-changed', { state: 'starting' });
        await until("document.getElementById('play-label').textContent === 'View progress'");
        assert.deepEqual(await run("[document.getElementById('aro-mode-mine').disabled, document.getElementById('aro-mode-nemesis').disabled]"), [false, false], 'The switch can be pressed while a game runs');
        await run("document.getElementById('aro-mode-nemesis').click()");
        await until("document.getElementById('nemesis-mode').checked && !document.getElementById('aro-mode-next').hidden");
        assert.deepEqual(await run("[document.getElementById('aro-mode-next').textContent, document.getElementById('companion-avatar').dataset.nemesis]"),
            ['Applies the next time Aro joins.', 'false'], 'The choice waits for the next game; the figure keeps the running game');
        // Another status from the running game does not turn the switch back.
        services.emit('status-changed', { state: 'starting' });
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(await run("document.getElementById('nemesis-mode').checked"), true, 'A status update keeps the player’s choice');
        await scroll('top');
        await checkTitleStrip(run, 'Customize: Rival chosen while Aro plays');
        await pageCapture('creator-14-page-save-1080x580-rival-next');
        await scroll('middle');
        assert.deepEqual(Object.values(await saveRow()).slice(0, 4), [true, true, true, true], 'Rival: Save stays in view');
        await pageCapture('creator-15-page-save-1080x580-rival-scrolled');
        services.emit('status-changed', { state: 'stopped' });
        await until("document.getElementById('aro-mode-next').hidden && document.getElementById('companion-avatar').dataset.nemesis === 'true'");
        await run("document.getElementById('aro-mode-mine').click()");
        await until("!document.getElementById('nemesis-mode').checked");
        await type('creator-play-style', 'Plays as a rival and ambushes anyone in the world.');
        await until("document.getElementById('creator-save').disabled");
    } finally {
        services.emit('status-changed', { state: 'stopped' });
        await setSmokeViewport(win, 1080, 800);
    }
}

// The Customize page (#530): the sidebar's Customize button opens the controls in the main area. Smoke has no account, so this stands in a signed-in account whose Aro has played and records
// what it is asked to save.
async function reopenFromSettings(win, run, until, services, capture) {
    const realGet = services.getCharacter, realName = services.saveAroName, realTexts = services.saveAroTexts, names = [], texts = [];
    services.getCharacter = async () => ({ ...(await realGet()), name: null, nameEditable: true, played: true, inGame: false, playStyle: null, about: null });
    services.saveAroName = (name) => { names.push(name); return Promise.resolve({ ok: true, name }); };
    services.saveAroTexts = (value) => { texts.push(value); return Promise.resolve({ ok: true, ...value }); };
    const type = (id, value) => run(`(() => { const input = document.getElementById(${JSON.stringify(id)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input')); return true; })()`);
    const pageCapture = async (name) => { await capture(name); };

    // The sidebar's Customize tab opens the page (Settings has no Character row).
    assert.equal(await run("document.getElementById('creator-open')"), null, 'No Character row in Settings');
    await run("document.getElementById('nav-aro').click()");
    await until("!document.getElementById('aro-page').hidden && document.getElementById('creator-body-navy').checked");
    assert.equal(await run("document.getElementById('nav-aro').getAttribute('aria-current')"), 'page', 'The sidebar shows Customize as the open section');
    assert.equal(await run("document.getElementById('creator-dialog').open"), false, 'No window: the page holds the controls');
    assert.deepEqual(await run("[document.getElementById('creator-save').textContent, document.getElementById('creator-save').disabled]"), ['Save', true], 'Nothing to save yet');
    assert.deepEqual(await run("[document.getElementById('creator-aro-name-row').hidden, document.getElementById('creator-aro-name').value, document.getElementById('creator-texts').hidden]"),
        [false, 'Aro', false], 'Signed in, the name and the two texts show');
    await pageCapture('creator-08-page');

    // The name under the figure.
    await type('creator-aro-name', 'Bo');
    await until("!document.getElementById('creator-aro-name-error').hidden && document.getElementById('creator-save').disabled");
    assert.equal(await run("document.getElementById('creator-aro-name-error').textContent"), 'At least 3 characters');
    await pageCapture('creator-06-name-problem');
    await type('creator-aro-name', 'Bolt');
    await until("document.getElementById('creator-aro-name-error').hidden && !document.getElementById('creator-save').disabled");
    await run("document.getElementById('creator-save').click()");
    await until("document.getElementById('rename-confirm').open");
    assert.deepEqual(await run("[document.getElementById('rename-confirm-text').textContent, document.getElementById('rename-confirm-detail').textContent, document.getElementById('rename-confirm-next').hidden]"),
        ['Rename Aro to Bolt?', 'Bolt keeps Aro’s items in your worlds.', true]);
    await pageCapture('creator-07-rename-confirm');
    await run("document.getElementById('rename-confirm-cancel').click()");
    await until("!document.getElementById('rename-confirm').open");
    assert.deepEqual(names, [], 'Cancel saves no name');
    await type('creator-aro-name', 'Aro');

    // The two texts: written, saved, and the page stays with Saved.
    await type('creator-play-style', 'Plays as a rival and ambushes anyone in the world.');
    await type('creator-about', '- Personality: grumpy but loyal\n- Interests: redstone');
    await until("!document.getElementById('creator-save').disabled");
    await pageCapture('creator-09-page-texts');
    await run("document.getElementById('creator-save').click()");
    await until("!document.getElementById('creator-saved').hidden && document.getElementById('creator-save').disabled");
    assert.deepEqual(texts, [{ playStyle: 'Plays as a rival and ambushes anyone in the world.', about: '- Personality: grumpy but loyal\n- Interests: redstone' }]);
    assert.equal((await services.getCharacter()).appearance.body, 'navy', 'Only the texts changed');
    // Nemesis takes the place of the player's name and texts: they stay, dimmed and out of reach, with one line.
    await run("document.getElementById('aro-mode-nemesis').click()");
    await until("document.getElementById('nemesis-mode').checked && !document.getElementById('aro-mode-note').hidden && document.getElementById('creator-texts').inert");
    await pageCapture('creator-11-page-nemesis');
    await run("document.getElementById('aro-mode-mine').click()");
    await until("!document.getElementById('nemesis-mode').checked && document.getElementById('aro-mode-note').hidden");
    await checkPinnedSave(win, run, until, services, pageCapture, type);
    await setSmokeViewport(win, 640, 580);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(await run('document.documentElement.scrollWidth > innerWidth'), false, 'Compact: no sideways scrolling');
    await pageCapture('creator-10-page-compact');
    await setSmokeViewport(win, 1080, 800);

    // The pencil beside Aro's name (owner 2026-11-16): signed in only, so smoke shows it as an account would; it opens
    // the Customize page with the name field selected, ready to type.
    await run("document.getElementById('nav-chat').click()");
    await until("document.getElementById('aro-page').hidden");
    assert.equal(await run("document.getElementById('aro-rename').hidden"), true, 'Signed out, no rename pencil');
    await run("document.getElementById('aro-rename').hidden = false");
    await pageCapture('creator-12-rename-pencil');
    await run("document.getElementById('aro-rename').click()");
    await until("!document.getElementById('aro-page').hidden && document.activeElement?.id === 'creator-aro-name'");
    assert.equal(await run("document.getElementById('creator-aro-name-row').hidden"), false, 'the name field is selected');
    await run("document.getElementById('aro-rename').hidden = true");

    services.getCharacter = realGet; services.saveAroName = realName; services.saveAroTexts = realTexts;
    await run("document.getElementById('nav-chat').click()");
    await until("document.getElementById('aro-page').hidden");
}
