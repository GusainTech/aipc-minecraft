// The sidebar at the window sizes players use (2026-11-24): at 1095x742 with Play with friends, Customize, the rename
// pencil, the Watch card and Refer a friend all showing, the stack was taller than its space, so the line under the
// section buttons ran across Aro and the line above the account row through the referral button. Nothing may overlap at
// any size the window allows: Aro's figure shrinks, then gives way (styles.css .companion-space, companion-avatar.css).
// Every sidebar item shows here at once, light and dark, with Aro out of the world and in it (a real status from the
// services: the In Minecraft pill in Play together's place, the Watch card, Leave game under it), in it with the live
// preview off (the card is a pill), and in a friend's world. Smoke has no game: the in-game status is the services' event.
// Refer a friend shows only with Aro out of the world: in it, Leave game holds that row alone (styles.css).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setSmokeViewport } from './smoke-viewport.js';
import { checkTitleStrip } from './smoke-titlebar.js';

// The sizes item 7 names, then the window's minimum (src/main/window.js: 640x580, the icon-only sidebar).
const SIZES = [[1095, 742], [1000, 680], [900, 640], [640, 580]];

const MEASURE = `(() => {
    const box = (node) => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; };
    const q = (selector) => document.querySelector(selector);
    const shown = (node) => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
    const nav = box(q('.app-nav')), footer = box(q('.sidebar-footer')), sidebar = box(q('.sidebar'));
    const figure = q('#companion-avatar > *');
    const items = [['name', '#companion-name'], ['status', '#status'], ['play', '#invite'], ['pill', '#play-state'], ['watch', '#aro-view-card'],
        ['leave', '#leave-game'], ['refer', '#invite-friends-open']]
        .filter(([, selector]) => shown(q(selector))).map(([name, selector]) => [name, box(q(selector))]).filter(([, rect]) => rect.height > 0);
    const portrait = box(q('#companion-avatar'));
    const figureShown = Boolean(figure) && getComputedStyle(figure).display !== 'none' && portrait.height > 0;
    if (figureShown) items.unshift(['figure', { ...portrait, bottom: portrait.bottom - 8 }]);
    const problems = [];
    for (const [name, rect] of items) {
        if (rect.top < nav.bottom - .5) problems.push(name + ' crosses the line under the sections');
        if (rect.bottom > footer.top + .5) problems.push(name + ' crosses the line above the account');
        if (rect.right > sidebar.right + .5 || rect.left < sidebar.left - .5) problems.push(name + ' sticks out of the sidebar');
    }
    for (let i = 1; i < items.length; i++) if (items[i][1].top < items[i - 1][1].bottom - .5) problems.push(items[i][0] + ' overlaps ' + items[i - 1][0]);
    // Every label fits on one line in its button: the section names (Play with friends), the pill, Leave game, Refer a friend.
    for (const node of document.querySelectorAll('.sidebar .nav-label, #play-state-label, #leave-game-label, .invite-friends-label, #play-label, #aro-view-label')) {
        if (!shown(node)) continue;
        if (node.scrollWidth > node.clientWidth + 1) problems.push((node.id || node.className) + ' is cut off');
        if (node.getClientRects().length > 1 || node.getBoundingClientRect().height > 24) problems.push((node.id || node.className) + ' wraps');
    }
    const leave = q('#leave-game');
    return { problems, figure: figureShown ? Math.round(portrait.height) : 0, narrow: innerWidth <= 850,
        pill: shown(q('#play-state')) ? q('#play-state-label').textContent : '', play: shown(q('#invite')),
        leave: shown(leave) ? { label: leave.title, disabled: leave.disabled, focusable: leave.tabIndex >= 0 } : null,
        status: q('#status').textContent, card: q('#aro-view-card').dataset.preview, refer: shown(q('#invite-friends-open')),
        navFriends: q('#nav-friends .nav-label').textContent, pillFocusable: q('#play-state').tabIndex >= 0 || q('#play-state').matches('button, [tabindex]') };
})()`;

export async function checkSidebarLayout(win, services, captureDir, nativeTheme) {
    const run = (code) => win.webContents.executeJavaScript(code);
    async function until(code, label) {
        for (let i = 0; i < 150; i++) {
            if (await run(code)) return;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(`Sidebar did not settle: ${label}`);
    }
    const size = await run('[innerWidth, innerHeight]'), theme = nativeTheme?.themeSource;
    const forced = ['nav-friends', 'nav-aro', 'aro-rename', 'invite-friends-open'];
    const shown = await run(`${JSON.stringify(forced)}.map((id) => [id, document.getElementById(id).hidden])`);
    const preview = await run("document.getElementById('aro-view-card').dataset.preview");
    const report = [];
    const status = (state) => services.emit('status-changed', { state });
    try {
        await run(`for (const id of ${JSON.stringify(forced)}) document.getElementById(id).hidden = false; true`);
        for (const scheme of captureDir && nativeTheme ? ['light', 'dark'] : [null]) {
            if (scheme) nativeTheme.themeSource = scheme;
            for (const [width, height] of SIZES) {
                await setSmokeViewport(win, width, height);
                for (const state of ['out', 'in-world', 'preview-off', 'guest']) {
                    // The guest state once per theme, at the size players reported.
                    if (state === 'guest' && width !== 1095) continue;
                    if (state === 'out') { status('stopped'); await until("!document.getElementById('invite').hidden && document.getElementById('play-state').hidden", 'out of the world'); }
                    else { status('in-game'); await until("document.getElementById('invite').hidden && !document.getElementById('play-state').hidden && !document.getElementById('leave-game').hidden", 'in the world'); }
                    await run(`(() => { window.dispatchEvent(new CustomEvent('aro-friend-guest', { detail: ${JSON.stringify(state)} === 'guest' ? { nickname: 'Mina' } : null }));
                        document.getElementById('aro-view-card').dataset.preview = ${JSON.stringify(state)} === 'preview-off' ? 'off' : 'on'; return true; })()`);
                    await run('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
                    const value = await run(MEASURE), name = `sidebar-${width}x${height}-${state}${scheme ? `-${scheme}` : ''}`;
                    report.push({ name, ...value });
                    assert.deepEqual(value.problems, [], `${name}: nothing in the sidebar overlaps or is cut off`);
                    assert.equal(value.navFriends, 'Play with friends', `${name}: the tab is named Play with friends`);
                    if (state === 'out') {
                        assert.deepEqual([value.play, value.pill, value.leave], [true, '', null], `${name}: Play together, no pill, no Leave game`);
                        assert.equal(value.refer, true, `${name}: Refer a friend shows`);
                    } else {
                        // Leave game leaves at once, so nothing else sits against it: Refer a friend steps aside.
                        assert.equal(value.refer, false, `${name}: Refer a friend steps aside for Leave game`);
                        // In the world: the pill in Play together's place, not focusable, no repeat under the name, and
                        // Leave game (Send Aro home as a guest) pressable under the Watch card in every layout.
                        assert.equal(value.play, false, `${name}: Play together gives way`);
                        // The icon sidebar has no pill: the chat's game strip says Aro is in the world there.
                        assert.equal(value.pill, value.narrow ? '' : state === 'guest' ? 'In Mina’s world' : 'In Minecraft', `${name}: the pill says where Aro is`);
                        assert.equal(value.pillFocusable, false, `${name}: the pill is not a button`);
                        assert.equal(value.status, '', `${name}: the line under the name does not repeat the pill`);
                        assert.deepEqual(value.leave, { label: state === 'guest' ? 'Send Aro home' : 'Leave game', disabled: false, focusable: true }, `${name}: Leave game is there`);
                    }
                    // At the size players reported, every item shows and Aro still shows, smaller (it gives way only below 72px).
                    if (!value.narrow && height >= 742) assert.ok(value.figure > 72, `${name}: Aro still shows (${value.figure}px)`);
                    if (width === 1095 || width === 640) await checkTitleStrip(run, `Sidebar ${state} at ${width}x${height}`);
                    if (captureDir) {
                        await fs.mkdir(captureDir, { recursive: true });
                        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
                    }
                }
            }
        }
        if (captureDir) await fs.writeFile(path.join(captureDir, 'sidebar-proof.json'), JSON.stringify(report, null, 2));
    } finally {
        status('stopped');
        await run(`window.dispatchEvent(new CustomEvent('aro-friend-guest', { detail: null }));
            for (const [id, hidden] of ${JSON.stringify(shown)}) document.getElementById(id).hidden = hidden;
            document.getElementById('aro-view-card').dataset.preview = ${JSON.stringify(preview)}; true`);
        if (nativeTheme) nativeTheme.themeSource = theme;
        await setSmokeViewport(win, size[0], size[1]);
    }
    return true;
}
