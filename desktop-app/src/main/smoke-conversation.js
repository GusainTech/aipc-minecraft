import { setSmokeViewport } from './smoke-viewport.js';
// Offline UI proof, called only by the existing bounded smoke runner. Every message,
// world and reply below is a synthetic fixture. No game, provider or launcher is touched.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { checkMotionUi } from './smoke-motion.js';
import { checkPhotoUi } from './smoke-photos.js';
import { checkInviteUi } from './smoke-invite.js';
import { checkFriendShareUi } from './smoke-friend-share.js';
import { checkAccountPolish } from './smoke-polish.js';
import { checkCreatorUi } from './smoke-creator.js';
import { checkInviteCodeUi } from './smoke-invite-code.js';
import { checkSafetyUi } from './smoke-safety.js';
import { smokeStep } from './smoke-steps.js';
import { checkTitleStrip } from './smoke-titlebar.js';
import { emulateFocus, endFocusEmulation, focusState } from './smoke-focus.js';
import { SUPPORTED_VERSIONS_TEXT, worldPlaySupport } from '../core/play-support.js';

// The first-run screens (Replika's welcome and sign-up layout): the whole window at the default and
// the compact size, the welcome video behind everything, nothing scrolling.
function firstRunLayout(run, screen) {
    return run(`(() => {
        const rect = node => { const { x, y, width, height, bottom, right } = node.getBoundingClientRect(); return { x, y, width, height, bottom, right }; };
        const dialog = document.getElementById('age-confirm'), section = document.getElementById('first-run-${screen}');
        const shown = [...section.querySelectorAll('button, input, h2, p, .birthday-picker')].filter(node => node.getClientRects().length);
        return { viewport: { width: innerWidth, height: innerHeight }, dialog: rect(dialog), scroll: dialog.scrollHeight - dialog.clientHeight,
            hidden: section.hidden, controls: shown.map(node => ({ id: node.id || node.className, ...rect(node) })),
            title: section.querySelector('h2').textContent, focus: document.activeElement.id,
            video: rect(document.getElementById('first-run-video')) };
    })()`);
}

export async function checkConversationUi(win, services, captureDir, nativeTheme) {
    const run = (code) => win.webContents.executeJavaScript(code);
    // Hidden smoke windows must process resize/paint work too, even without optional captures.
    win.webContents.setBackgroundThrottling(false);
    async function until(code) {
        for (let i = 0; i < 150; i++) {
            if (await run(code)) return;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const viewport = await run('({ width: innerWidth, height: innerHeight, scale: devicePixelRatio, outerWidth, outerHeight })');
        throw new Error(`Conversation UI did not settle: ${code} (${await focusState(win)}; viewport ${JSON.stringify(viewport)}; content ${JSON.stringify(win.getContentBounds())}; window ${JSON.stringify(win.getBounds())})`);
    }
    async function capture(name) {
        if (!captureDir) return;
        await until("!document.querySelector('[data-revealing=\"true\"]')");
        assert.ok(path.isAbsolute(captureDir));
        win.showInactive();
        await run('document.fonts.ready.then(() => true)');
        await new Promise((resolve) => setTimeout(resolve, 700));
        await run('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
        await fs.mkdir(captureDir, { recursive: true });
        const image = await win.webContents.capturePage(undefined, { stayAwake: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), image.toPNG());
        const layout = await run(`(() => {
            const rect = selector => { const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect(); return { x, y, width, height }; };
            return { viewport: { width: innerWidth, height: innerHeight }, identity: rect('#companion-identity'), portrait: rect('#companion-avatar'),
                name: rect('#companion-name'), status: rect('#status'), settings: rect('#settings-open'),
                surface: rect('.app-main'), invite: rect('#invite'), pill: rect('#play-state'), leave: rect('#leave-game'),
                composer: rect('#composer'), history: rect('#chat-scroll'), welcome: rect('#welcome'),
                focus: document.activeElement.id, overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight };
        })()`);
        assert.equal(layout.overflow, false, `${name}: no outer overflow`);
        assert.ok(layout.composer.y + layout.composer.height <= layout.viewport.height, `${name}: composer fits`);
        layout.reading = await run(`(() => {
            const composer = document.getElementById('composer').getBoundingClientRect();
            const controls = ['attach-image', 'message-input', 'send-message'].map(id => document.getElementById(id).getBoundingClientRect());
            const replies = [...document.querySelectorAll('.message.assistant .bubble')];
            return {
                repliesBoxed: replies.every(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)'),
                replyWidths: replies.map(node => node.getBoundingClientRect().width),
                textFits: [...document.querySelectorAll('.bubble')].every(node => node.scrollWidth <= node.clientWidth + 1),
                controlsFit: controls.every(rect => rect.left >= composer.left && rect.right <= composer.right && rect.top >= composer.top && rect.bottom <= composer.bottom),
                composerHeight: composer.height, inputRows: document.getElementById('message-input').rows,
                userSurface: document.querySelector('.user .bubble') ? getComputedStyle(document.querySelector('.user .bubble')).backgroundColor : null
            };
        })()`);
        assert.ok(layout.reading.repliesBoxed && layout.reading.textFits, `${name}: Aro's replies sit in bubbles and text stays within its column`);
        // 548px, or 608px in a wide window's 720px column (styles.css).
        assert.ok(layout.reading.replyWidths.every(width => width <= (layout.viewport.width >= 1400 ? 608 : 548)), `${name}: replies keep the reference's bubble measure`);
        assert.ok(layout.reading.controlsFit, `${name}: all composer controls remain inside their surface`);
        if (layout.reading.inputRows === 1) assert.ok(layout.reading.composerHeight >= 66 && layout.reading.composerHeight <= 70, `${name}: single-line composer keeps the reference's 68px pill`);
        if (layout.reading.userSurface) assert.notEqual(layout.reading.userSurface, 'rgba(0, 0, 0, 0)', `${name}: the user's turn retains its own surface`);
        if (name === '04a-short-playing') {
            // In the world the pill takes Play together's place and Leave game sits under the Watch card (owner 2026-11-24).
            assert.ok(layout.pill.height > 0 && layout.invite.height === 0, 'the In Minecraft pill shows in the place of Play together');
            assert.ok(layout.leave.height > 0 && layout.leave.y + layout.leave.height + 12 <= layout.settings.y, 'Leave game shows and stays clear of Settings');
        }
        if (name === '04b-compact-playing') {
            // No Aro over the chat in a narrow window (owner 2026-11-15 and 2026-11-16); the game strip above the composer says Aro is playing.
            assert.equal(layout.identity.height, 0, 'Compact window shows no Aro header');
            assert.equal(layout.name.height, 0, 'A narrow window shows no name or portrait over the chat');
            assert.ok(await run("!document.getElementById('game-strip').hidden && document.getElementById('game-strip').getClientRects().length > 0"), 'Compact game state is the game strip');
        }
        if (name === '03-conversation') {
            // The first row: the AI reminder line (safety-reminders.js) or the first message.
            const firstMessage = await run("document.querySelector('#messages > *').getBoundingClientRect().top");
            assert.ok(firstMessage - layout.history.y >= 40 && firstMessage - layout.history.y <= 48, 'Short conversation starts with a compact top inset');
            assert.ok(layout.invite.y >= layout.name.y + layout.name.height, 'Play stays with the companion, below the name');
            assert.equal(await run("document.getElementById('companion-name').textContent"), 'Aro', 'The service name "aro" is shown as Aro');
            // The chat reference: the pill title, no name over Aro's groups and its face beside the last
            // bubble, stacked paragraph bubbles, a time over the first message, 44px composer buttons.
            layout.chat = await run(`(() => {
                const rect = node => node.getBoundingClientRect(), shown = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
                const replies = [...document.querySelectorAll('.message.assistant')], title = document.getElementById('chat-title');
                return { title: shown(title) ? rect(title).height : 0, titleName: document.getElementById('chat-title-name').textContent,
                    faces: replies.map(row => shown(row.querySelector('.chat-face')) && row.querySelector('.chat-face').src.startsWith('data:image/png')),
                    names: replies.map(row => row.querySelector('.sender') ? 'shown' : ''),
                    bubbles: replies.map(row => row.querySelectorAll('.bubble').length),
                    times: [...document.querySelectorAll('.message')].map(row => shown(row.querySelector('.chat-time'))),
                    buttons: ['attach-image', 'send-message'].map(id => rect(document.getElementById(id)).width),
                    column: rect(document.getElementById('composer')).width };
            })()`);
            assert.equal(layout.chat.title, 84, 'The pill title sits in an 84px row');
            assert.equal(layout.chat.titleName, 'Aro');
            assert.deepEqual(layout.chat.faces, [true, true], 'Each reply group shows Aro’s painted face');
            assert.deepEqual(layout.chat.names, ['', ''], 'With one companion, no name sits over its groups');
            assert.deepEqual(layout.chat.bubbles, [1, 2], 'A reply’s paragraphs become stacked bubbles');
            assert.deepEqual(layout.chat.times, [true, false, false, false], 'A time opens the conversation');
            assert.deepEqual(layout.chat.buttons, [44, 44]);
            assert.equal(layout.chat.column, 640, 'The composer spans the 640px chat column');
            win.webContents.debugger.attach('1.3');
            try {
                await win.webContents.debugger.sendCommand('DOM.enable');
                await win.webContents.debugger.sendCommand('CSS.enable');
                const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument');
                layout.fonts = {};
                for (const selector of ['.assistant .bubble', '#message-input', '.wordmark']) {
                    const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
                    layout.fonts[selector] = (await win.webContents.debugger.sendCommand('CSS.getPlatformFontsForNode', { nodeId })).fonts;
                }
            } finally { win.webContents.debugger.detach(); }
        }
        await fs.writeFile(path.join(captureDir, `${name}.json`), JSON.stringify(layout, null, 2));
    }
    // The default viewport is always checked; capture runs also cover the compact layouts.
    async function checkFirstScreen(screen, name) {
        for (const [width, height, suffix] of captureDir ? [[1080, 800, ''], [640, 580, 'compact']] : [[1080, 800, '']]) {
            await setSmokeViewport(win, width, height);
            await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
            const layout = await firstRunLayout(run, screen);
            const label = `${name}${suffix ? ` (${suffix})` : ''}`;
            assert.equal(layout.hidden, false, `${label}: the screen is shown`);
            assert.deepEqual([layout.dialog.x, layout.dialog.y, layout.dialog.width, layout.dialog.height], [0, 0, layout.viewport.width, layout.viewport.height], `${label}: it covers the window`);
            assert.ok(layout.scroll <= 0, `${label}: nothing scrolls (${layout.scroll}px)`);
            assert.ok(layout.controls.every(item => item.x >= 0 && item.right <= layout.viewport.width && item.y >= 0 && item.bottom <= layout.viewport.height), `${label}: every control fits`);
            assert.ok(layout.video.x <= 0 && layout.video.y <= 0 && layout.video.right >= layout.viewport.width && layout.video.bottom >= layout.viewport.height, `${label}: the video fills the window`);
            if (screen === 'welcome') assert.equal(layout.title, 'Meet Aro,\nyour AI buddy', `${label}: the title names Aro`);
            await checkTitleStrip(run, label);
            if (captureDir) await capture(suffix ? `01${{ welcome: 'a', age: 'c', blocked: 'e', name: 'j', signin: name.includes('failed') ? 'm' : 'k' }[screen]}-compact-${name.replace(/^01[a-z]?-/, '')}` : name);
        }
        await setSmokeViewport(win, 1080, 800);
    }
    // The sign-in waiting screen (owner 2026-11-24). Smoke has no account services, so the account window's signIn is
    // held open here: the screen shows one line on what to do in the browser, a spinner and Open the browser again as a
    // quiet link without the focus; that link asks to reopen the waiting sign-in; a failure shows Try again as the accent.
    async function checkSignInScreen() {
        await run(`(() => { const account = window.CompanionAccount; window.smokeSignIn = { original: account.signIn, calls: [] };
            account.signIn = (options) => { window.smokeSignIn.calls.push(options?.reopen === true ? 'reopen' : 'signin');
                return new Promise((resolve) => { window.smokeSignIn.answer = resolve; }); }; return true; })()`);
        try {
            await run("document.getElementById('first-run-start').click()");
            await until("!document.getElementById('first-run-signin').hidden");
            assert.deepEqual(await run(`[document.getElementById('first-run-signin-wait').textContent, document.getElementById('first-run-signin-wait').hidden,
                document.getElementById('first-run-signin-spinner').hidden, document.getElementById('first-run-reopen').className, document.activeElement.id]`),
            ['Sign in on the page that opened, then press Continue to Aro. This screen moves on by itself.', false, false, 'first-run-switch-link', 'first-run-signin-heading'],
            'Waiting: the line, the spinner, a quiet Open the browser again without the focus');
            await checkFirstScreen('signin', '01k-signin-waiting');
            await run("document.getElementById('first-run-reopen').click()");
            assert.deepEqual(await run('window.smokeSignIn.calls'), ['signin', 'reopen'], 'Open the browser again reopens the waiting sign-in');
            await run("window.smokeSignIn.answer({ state: 'failed', error: 'Couldn’t reach Aro. Check your internet connection.' }); true");
            await until("document.getElementById('first-run-signin-heading').textContent === 'Couldn’t sign in'");
            assert.deepEqual(await run("[document.getElementById('first-run-reopen').textContent, document.getElementById('first-run-reopen').className, document.getElementById('first-run-signin-spinner').hidden]"),
                ['Try again', 'first-run-accent first-run-submit', true], 'Failed: Try again is the accent button');
            await checkFirstScreen('signin', '01m-signin-failed');
        } finally {
            await run("window.CompanionAccount.signIn = window.smokeSignIn.original; window.smokeSignIn.answer?.({ state: 'replaced' }); true");
        }
        await run("document.getElementById('first-run-signin-back').click()");
        await until("!document.getElementById('first-run-welcome').hidden");
    }
    async function checkFirstRun() {
        // The welcome video loads (the 10 s loop decodes here) and plays on the welcome screen only.
        await until("document.getElementById('first-run-video').readyState >= 2");
        assert.ok(Math.abs(await run("document.getElementById('first-run-video').duration") - 10) < .1, 'the welcome video is the 10 s loop');
        await until("!document.getElementById('first-run-video').paused");
        await checkFirstScreen('welcome', '01-welcome');
        await checkSignInScreen();
        await run("document.getElementById('first-run-start').click()");
        await until("!document.getElementById('first-run-age').hidden && document.activeElement.id === 'birthday-month'");
        assert.equal(await run("document.getElementById('first-run-video').paused"), true, 'the video waits behind the birthday step');
        // The wheels list days and years; the copy around them does not hint at the minimum age.
        const ageCopy = await run("(() => { const copy = document.getElementById('first-run-age').cloneNode(true); copy.querySelector('#birthday-picker').remove(); return copy.textContent; })()");
        assert.doesNotMatch(ageCopy, /16|18|older/, 'The age question does not hint at the minimum age');
        const today = new Date();
        assert.equal(await run("document.getElementById('birthday-value').value"), `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
            'the wheels start on today, so no birthday is filled in');
        await checkFirstScreen('age', '01b-age');
        // Under 16 (with captures; renderer-route tests cover the logic): the blocked screen. A
        // stand-in answer here keeps this run's real confirmation open.
        if (!captureDir) return;
        const confirm = services.confirmAdult;
        services.confirmAdult = (age) => (age < 16 ? Promise.resolve({ ok: false, code: 'under-age', error: 'Aro is only for people 16 and older.' }) : confirm(age));
        try {
            await run("for (let i = 0; i < 12; i++) document.getElementById('birthday-year').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); document.getElementById('age-confirm-form').requestSubmit()");
            await until("!document.getElementById('first-run-blocked').hidden");
            await checkFirstScreen('blocked', '01d-under-age');
        } finally { services.confirmAdult = confirm; }
        await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        await until("document.getElementById('age-confirm').open && !document.getElementById('first-run-welcome').hidden");
    }
    // How to play (onboarding.js) is a checklist at the top of the conversation. Each check: it sits in
    // the conversation column with no sideways scroll, the empty-conversation welcome steps aside, and
    // the steps show the expected states. The runner's LAN advert can change the world list at any
    // time, so the fixture list is sent again before each look. Captures also try the compact size.
    const guide = () => run(`(() => {
        const box = document.getElementById('start-guide'), r = box.getBoundingClientRect(), column = document.querySelector('.chat-column').getBoundingClientRect();
        const play = document.getElementById('start-play');
        return { shown: !box.hidden && r.height > 0, inColumn: r.left >= column.left - 1 && r.right <= column.right + 1,
            overflow: document.documentElement.scrollWidth > innerWidth, welcome: getComputedStyle(document.getElementById('welcome')).display,
            steps: [1, 2, 3, 4].map(step => document.getElementById('start-step-' + step).dataset.state).join(' '),
            world: document.getElementById('start-world').hidden ? '' : document.getElementById('start-world').textContent,
            versions: [...document.querySelectorAll('#start-versions span')].map(chip => chip.textContent),
            shots: [...document.querySelectorAll('.start-shot img')].every(img => img.complete && img.naturalWidth > 0),
            play: { hidden: play.hidden, disabled: play.disabled } };
    })()`);
    async function checkGuide(label, name, worlds, steps) {
        for (const [width, height, compact] of captureDir ? [[1080, 800, false], [640, 580, true]] : [[1080, 800, false]]) {
            if (captureDir) {
                await setSmokeViewport(win, width, height);
            }
            if (worlds) services.emit('worlds-changed', worlds);
            await until(`[1, 2, 3, 4].map(step => document.getElementById('start-step-' + step).dataset.state).join(' ') === '${steps}'`);
            const value = await guide(), where = `${label}${compact ? ' (compact)' : ''}`;
            assert.ok(value.shown && value.inColumn && !value.overflow, `${where}: the checklist shows inside the conversation column`);
            assert.equal(value.welcome, 'none', `${where}: the empty-conversation welcome steps aside`);
            if (captureDir && name) await capture(compact ? `${name.slice(0, 3)}-compact-${name.slice(4)}` : name);
        }
        if (captureDir) {
            await setSmokeViewport(win, 1080, 800);
        }
        if (worlds) services.emit('worlds-changed', worlds);
        await until(`[1, 2, 3, 4].map(step => document.getElementById('start-step-' + step).dataset.state).join(' ') === '${steps}'`);
        return guide();
    }
    // After the first-run creator: no world yet (the versions, the game screens, Play together waiting),
    // then the fixture world (found, Play together ready), a game screen opened larger, and Hide.
    async function checkHowToPlay() {
        await until("!document.getElementById('start-guide').hidden");
        const waiting = await checkGuide('How to play: waiting for a world', '01f-how-to-play', [], 'now now later later');
        assert.equal(waiting.world, 'Waiting for your world… Aro finds it by itself.');
        assert.deepEqual(waiting.versions, SUPPORTED_VERSIONS_TEXT.split(', '), 'One chip per supported version');
        assert.ok(waiting.shots, 'The game screens load');
        assert.equal(waiting.play.hidden, true, 'the checklist shows no Play together until a world is found');
        // World not showing? (onboarding.js) after the step has waited 45 s for a world. Waiting that long only for
        // captures: the unit test runs its timer, and here it is seen on screen and opens the game dialog.
        if (captureDir) {
            for (let waited = 0; await run("document.getElementById('start-world-help').hidden"); waited += 500) {
                assert.ok(waited < 60000, 'World not showing? after 45 s of waiting');
                services.emit('worlds-changed', []);
                await new Promise((resolve) => setTimeout(resolve, 500));
            }
            await run("document.getElementById('start-world-help').scrollIntoView({ block: 'nearest' }); true");
            await checkTitleStrip(run, 'How to play: World not showing?');
            await capture('01f2-how-to-play-world-help');
            await run("document.getElementById('start-world-help').click()");
            await until("document.getElementById('game-dialog').open && !document.getElementById('play-missing').hidden");
            await checkTitleStrip(run, 'World not showing? from How to play');
            await capture('01f3-how-to-play-world-help-dialog');
            await run("document.getElementById('game-close').click()");
            await until("!document.getElementById('game-dialog').open");
        }
        const found = await checkGuide('How to play: world found', '01g-how-to-play-found', [world], 'done done now later');
        assert.equal(found.world, 'Found your world: Our little world');
        assert.deepEqual([found.play.hidden, found.play.disabled], [false, false]);
        await run("document.getElementById('start-shot-world').click()");
        await until("document.getElementById('shot-dialog').open && document.getElementById('shot-image').complete && document.getElementById('shot-image').naturalWidth > 0");
        await checkTitleStrip(run, 'A game screen opened larger');
        await capture('01h-how-to-play-shot');
        await run("document.getElementById('shot-close').click()");
        await until("!document.getElementById('shot-dialog').open");
        // The conversation checks below need the plain column.
        await run("document.getElementById('start-hide').click()");
        await until("document.getElementById('start-guide').hidden");
    }
    // The one-time data notice (F-settings-improve-aro) as an account that has not answered it sees it,
    // clear of the title strip and the caption buttons at every width and height (#208), then Got it.
    async function checkDataNotice() {
        services.emit('settings-changed', { ...services.getSettings(), dataNoticeSeen: false });
        await until("!document.getElementById('data-notice').hidden");
        for (const [width, height] of [[1080, 800], [1080, 580], [640, 580]]) {
            await setSmokeViewport(win, width, height);
            await checkTitleStrip(run, `The data notice at ${width}x${height}`);
            if (width === 1080 && height === 800) await capture('02b-data-notice');
        }
        await setSmokeViewport(win, 1080, 800);
        await run("document.getElementById('data-notice-ok').click()");
        await until("document.getElementById('data-notice').hidden");
    }
    const messages = [];
    const world = { id: '127.0.0.1:25565', host: '127.0.0.1', motd: 'Our little world', versionStatus: 'ok', version: { name: '1.21.6', protocol: 771 } };
    world.playSupport = worldPlaySupport(world);
    const history = () => Promise.resolve({ ok: true, name: 'Aro', before: null, messages: [...messages] });
    let invites = 0, failNext = false, previousRequest = null;
    services.getConversation = history;
    services.sendMessage = (input) => {
        if (failNext) { failNext = false; previousRequest = input.request_id; return Promise.resolve({ ok: false, error: 'Connection interrupted. Try again.' }); }
        if (previousRequest) assert.equal(input.request_id, previousRequest);
        const at = '2026-10-15T10:00:00Z';
        messages.push({ id: `${input.request_id}:user`, request_id: input.request_id, role: 'user', text: input.text, at, state: 'complete' },
            { id: `${input.request_id}:assistant`, request_id: input.request_id, role: 'assistant',
                text: messages.length ? 'A tiny cabin by the water. Big windows, too many plants.\n\nI’m in. You pick the spot, I’ll bring the enthusiasm.' : 'I’m here. Want to tell me about it, or should we go build something completely unnecessary?', at, state: 'complete' });
        return history();
    };
    services.invite = () => { invites++; services.emit('status-changed', { state: 'in-game' }); return Promise.resolve({ ok: true }); };
    services.stop = () => { services.emit('status-changed', { state: 'stopped' }); return Promise.resolve({ ok: true }); };
    services.listWorlds = () => [world];
    // The released app's play support: the companion service is configured there, and How to play shows
    // The companion's versions line. The invite checks below keep it; the account check gets the smoke run's own.
    const playSupport = services.getPlaySupport;
    services.getPlaySupport = () => ({ mode: 'cloud', serviceConfigured: true, versions: SUPPORTED_VERSIONS_TEXT });
    smokeStep('first run');
    await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await until("document.getElementById('age-confirm').open");
    assert.equal(services.getSettings().theme, 'system', 'A fresh installation follows the system theme');
    assert.equal(nativeTheme.themeSource, 'system', 'Native chrome follows the same system preference');
    assert.equal(await run("matchMedia('(prefers-color-scheme: dark)').matches"), nativeTheme.shouldUseDarkColors, 'Renderer matches the native system scheme');
    await checkFirstRun();
    // Sign in, then the birthday step: 17 steps up the Year wheel is a 17th birthday today, served as 16_17. Smoke has no
    // account services, so the sign-in step passes straight on to the name step.
    await run("document.getElementById('first-run-start').click(); for (let i = 0; i < 17; i++) document.getElementById('birthday-year').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); document.getElementById('age-confirm-form').requestSubmit()");
    smokeStep('call name');
    // Then what Aro should call the player (owner request 2026-10-21): the whole window like the
    // other steps, a name typed in, and the creator after it.
    await until("!document.getElementById('first-run-name').hidden && document.activeElement.id === 'call-name-input'");
    assert.equal(await run("document.getElementById('call-name-heading').textContent"), 'What should Aro call you?');
    await checkFirstScreen('name', '01i-name');
    await run("document.getElementById('call-name-input').value = 'Jongseo'; document.getElementById('call-name-form').requestSubmit()");
    smokeStep('creator');
    const creator = await checkCreatorUi(win, services, captureDir);
    assert.equal(services.getSettings().callName, 'Jongseo', 'The name step keeps the name (signed out, for this run)');
    smokeStep('how to play');
    await checkHowToPlay();
    assert.equal(services.getSettings().ageBand, '16_17', 'A 17-year-old is kept apart from 18+');
    await until("!document.getElementById('age-confirm').open && !document.getElementById('message-input').disabled");
    assert.equal(await run("document.getElementById('theme-system').checked"), true, 'System is the initial selected preference');
    await creator.reopen();
    // The sidebar Aro shows the look saved in the creator, painted from the art (companion-avatar.js).
    await until(`(() => {
        const figure = document.querySelector('#companion-avatar .aro-figure');
        if (figure?.getAttribute('aria-label') !== 'Your Aro: Navy body, Tangerine ring, White eyes') return false;
        const [red, green, blue, alpha] = figure.querySelector('.aro-canvas').getContext('2d').getImageData(320, 430, 1, 1).data;
        return alpha === 255 && red + green + blue < 240 && blue > red;
    })()`);
    // The art worker draws exactly what the window computes itself, on every opaque pixel.
    assert.equal(await run(`(async () => {
        const look = { body: 'navy', ring: 'tangerine', eyes: 'white', headset: 'silver' };
        const figure = AroRig.create(document.createElement('div'), { appearance: look, expression: 'neutral' });
        await figure.ready;
        const drawn = figure.element.querySelector('.aro-canvas').getContext('2d').getImageData(0, 0, 640, 672).data;
        const image = new Image(); image.src = 'assets/aro/neutral.png'; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(image, 0, 0);
        const expected = AroRig.compose(AroRig.analyze(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height), look);
        let different = 0;
        for (let i = 0; i < expected.length; i += 4) if (expected[i + 3] === 255 && [0, 1, 2, 3].some(c => drawn[i + c] !== expected[i + c])) different++;
        figure.destroy();
        return different;
    })()`), 0, 'The worker composes the same pixels as the window');
    if (captureDir) {
        await run("document.getElementById('settings-open').click()");
        await capture('02-system-settings');
        await run("document.getElementById('settings-close').click()");
    }
    smokeStep('data notice');
    await checkDataNotice();
    services.emit('worlds-changed', [world]);
    await capture('02-home');
    if (captureDir) {
        await setSmokeViewport(win, 640, 580);
        await capture('02a-compact-home');
        await setSmokeViewport(win, 1080, 800);
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // The title bar shows the running version and a downloaded update as an icon (#182); after Restart now
    // the whole window says Aro is updating (#185). Smoke has no updater: the states are sent as the main
    // process sends them, and nothing installs.
    smokeStep('update');
    const current = services.getUpdateState().current;
    assert.equal(await run("document.getElementById('app-version').textContent"), `v${current}`);
    services.emit('update-state', { state: 'ready', version: '9.9.9', urgent: false, current });
    await until("!document.getElementById('update-icon').hidden && !document.getElementById('update-banner').hidden");
    // The longer staging name and the downloaded update must fit together, including without captures.
    const originalWordmark = await run("document.querySelector('.wordmark').textContent");
    await run("document.querySelector('.wordmark').textContent = 'Aro Staging'; true");
    const titleBar = () => run(`(() => {
        const box = id => document.getElementById(id).getBoundingClientRect(), brand = box('chat-home'), version = box('app-version'), icon = box('update-icon');
        const strip = document.querySelector('.window-titlebar').getBoundingClientRect(), sidebar = document.querySelector('.sidebar').getBoundingClientRect();
        const hit = (id, rect) => document.getElementById(id).contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        return { inTitleBar: version.bottom <= 56 && icon.bottom <= 56,
            inOrder: brand.right + 4 <= version.left && version.right + 4 <= icon.left && icon.left - version.right <= 8,
            spacing: icon.right + 12 <= strip.right && (innerWidth <= 850 || icon.right + 8 <= sidebar.right),
            sizes: [icon.width, icon.height], clickable: hit('update-icon', icon), noMini: document.getElementById('show-mini') === null };
    })()`);
    const expectedTitleBar = { inTitleBar: true, inOrder: true, spacing: true, sizes: [32, 32], clickable: true, noMini: true };
    try {
        assert.deepEqual(await titleBar(), expectedTitleBar, 'Staging: version and update fit together within the sidebar title');
        await checkTitleStrip(run, 'A downloaded update in the staging title bar');
        await capture('02b-update-ready');
        await setSmokeViewport(win, 640, 580);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual(await titleBar(), expectedTitleBar, 'Compact staging: the update keeps its spacing and click target');
        await checkTitleStrip(run, 'A downloaded update in the staging title bar at 640x580');
        await capture('02c-compact-update-ready');
    } finally {
        await run(`document.querySelector('.wordmark').textContent = ${JSON.stringify(originalWordmark)}; true`);
        await setSmokeViewport(win, 1080, 800);
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    services.emit('update-state', { state: 'installing', version: '9.9.9', urgent: false, current });
    await until("document.getElementById('update-progress').open");
    await checkTitleStrip(run, 'Updating Aro…');
    await capture('02d-updating');
    services.emit('update-state', { state: 'disabled', version: null, urgent: false, current });
    await until("!document.getElementById('update-progress').open && document.getElementById('update-icon').hidden");
    smokeStep('conversation');
    await run("document.getElementById('message-input').value = 'Long day. I could use a little company.'; document.getElementById('message-input').dispatchEvent(new Event('input')); document.getElementById('send-message').focus(); document.getElementById('send-message').click()");
    await until("document.querySelectorAll('.message').length === 2 && document.getElementById('typing').hidden");
    assert.equal(await run("document.activeElement.id"), 'message-input');
    await run("document.getElementById('message-input').value = 'Let’s build a cabin. Somewhere quiet.'; document.getElementById('composer').dispatchEvent(new Event('submit', { cancelable: true }))");
    await until("document.querySelectorAll('.message').length === 4 && document.getElementById('typing').hidden");
    await until("document.getElementById('chat-title-face').src.startsWith('data:image/png')");
    await capture('03-conversation');
    if (captureDir) {
        // Wide windows widen the centered chat column to 720px.
        await setSmokeViewport(win, 1600, 900);
        await capture('03a-wide-conversation');
        assert.equal(await run("document.getElementById('composer').getBoundingClientRect().width"), 720, 'A wide window has a 720px chat column');
        await setSmokeViewport(win, 1080, 800);
    }
    smokeStep('play together');
    // The runner's synthetic LAN advert expires after its 6 s TTL and empties the list; keep the
    // fixture world current right before inviting, however long the earlier captures took.
    services.emit('worlds-changed', [world]);
    await run("document.getElementById('invite').click()");
    await until("document.getElementById('play-label').textContent === 'Leave game'");
    // In the world Play together gives way to a status pill, and Leave game is the small button under the Watch card.
    assert.deepEqual(await run("[document.getElementById('invite').hidden, document.getElementById('play-state').hidden, document.getElementById('play-state-label').textContent, document.getElementById('status').textContent, document.getElementById('leave-game').hidden, document.getElementById('leave-game').disabled]"),
        [true, false, 'In Minecraft', '', false, false], 'In the world: the pill, no repeated status line, Leave game');
    assert.equal(invites, 1); assert.equal(messages.length, 4);
    assert.equal(await run("[...document.querySelectorAll('.chat-event')].map(line => line.textContent).join('|')"),
        'Heads up: I’m Aro, an AI.|Aro joined your world', 'The first chat notes Aro is an AI; joining adds one world line');
    await until("!document.getElementById('game-dialog').open && !document.getElementById('game-strip').hidden");
    assert.equal(await run("document.getElementById('game-strip-text').textContent"), 'Aro is in Minecraft. Press T in the game to chat there.', 'The strip above the composer says how to talk in the game');
    await capture('04-playing');
    // How to play from Settings closes Settings onto the checklist: with Aro in the game, the first
    // three steps are done and talking is next.
    await run("document.getElementById('settings-open').click(); document.getElementById('onboarding-open').click()");
    await until("!document.getElementById('start-guide').hidden && !document.getElementById('settings-dialog').open");
    const playing = await checkGuide('How to play: Aro in the game', '04c-how-to-play-playing', null, 'done done done now');
    assert.equal(playing.play.hidden, true, 'Play together steps aside while Aro plays');
    await run("document.getElementById('start-hide').click()");
    await until("document.getElementById('start-guide').hidden");
    if (captureDir) {
        await setSmokeViewport(win, 1080, 580);
        await capture('04a-short-playing');
        await setSmokeViewport(win, 640, 580);
        await capture('04b-compact-playing');
        await setSmokeViewport(win, 1080, 800);
    }
    await run("document.getElementById('leave-game').click()");
    await until("document.getElementById('play-label').textContent === 'Play together' && !document.getElementById('invite').hidden && document.getElementById('leave-game').hidden");
    smokeStep('retry');
    await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await until("document.querySelectorAll('.message').length === 4");
    failNext = true;
    await run("document.getElementById('message-input').value = 'Ready?'; document.getElementById('composer').dispatchEvent(new Event('submit', { cancelable: true }))");
    await until("!document.getElementById('chat-error').hidden");
    assert.equal(await run("getComputedStyle(document.querySelector('.message-state:not([hidden])')).color === getComputedStyle(document.getElementById('chat-error')).color"), true, 'An interrupted reply uses the same error tone as its recovery message');
    await capture('05-retry');
    if (captureDir) {
        await run("document.getElementById('message-input').value = 'One thought\\nAnd another\\nA little longer\\nStill here\\nAlmost there\\nReady when you are'; document.getElementById('message-input').dispatchEvent(new Event('input')); document.getElementById('message-input').focus()");
        await setSmokeViewport(win, 640, 580);
        await capture('05a-compact-draft-error');
        await setSmokeViewport(win, 960, 680);
        await capture('05b-medium-draft-error');
        await run("document.getElementById('message-input').value = ''; document.getElementById('message-input').dispatchEvent(new Event('input'))");
        await setSmokeViewport(win, 1080, 800);
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await run("document.getElementById('chat-retry').click()");
    await until("document.querySelectorAll('.message').length === 6 && document.getElementById('chat-error').hidden");
    await setSmokeViewport(win, 640, 580);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await capture('06-compact');
    assert.equal(await run('document.documentElement.scrollWidth <= window.innerWidth'), true);
    assert.equal(await run('document.documentElement.scrollHeight <= window.innerHeight'), true);
    smokeStep('settings');
    services.emit('worlds-changed', []);
    await run("document.getElementById('invite').click()");
    await until("document.getElementById('game-dialog').open");
    await checkTitleStrip(run, 'Play together without a world at 640x580');
    await capture('07-no-world');
    await run("document.getElementById('game-setup').click()");
    await until("document.getElementById('settings-dialog').open");
    assert.equal(await run("!document.getElementById('game-diagnostics').open"), true, 'Idle settings show Appearance and four concise rows');
    await checkTitleStrip(run, 'Settings at 640x580');
    await setSmokeViewport(win, 1080, 800);
    await checkTitleStrip(run, 'Settings');
    await capture('08-settings');
    // Expanded settings scroll inside the dialog; the heading and Close stay put.
    await run("document.getElementById('log-heading').click(); document.getElementById('log').scrollIntoView()");
    assert.equal(await run("(() => { const button = document.getElementById('settings-close'), rect = button.getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button; })()"), true, 'Expanded settings keep their Close control visible and reachable while scrolling');
    assert.equal(await run("document.querySelector('#settings-dialog .dialog-heading').getBoundingClientRect().top <= document.getElementById('settings-dialog').getBoundingClientRect().top + 2"), true, 'The sticky heading covers scrolled content all the way to the dialog edge');
    await checkTitleStrip(run, 'Expanded settings, scrolled');
    await run("document.getElementById('log-heading').click(); document.getElementById('settings-close').click()");
    // Exercise the actual preference IPC/nativeTheme/CSS path, not a screenshot-only class.
    const contrast = (fg, bg) => {
        const luminance = color => {
            const rgb = color.startsWith('#') ? color.slice(1).match(/../g).map(v => parseInt(v, 16)) : color.match(/[\d.]+/g).slice(0, 3).map(Number);
            return rgb.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
        };
        const a = luminance(fg), b = luminance(bg);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    };
    smokeStep('appearance');
    const appearance = [];
    for (const theme of ['dark', 'light', 'system']) {
        await run("document.getElementById('settings-open').click()");
        await run("document.querySelector('input[name=theme]:checked').focus()");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
        await until(`document.getElementById('theme-picker').getAttribute('aria-busy') === 'false' && document.getElementById('theme-${theme}').checked`);
        assert.equal((await run('window.companion.getSettings()')).theme, theme);
        assert.equal(await run('document.activeElement.id'), `theme-${theme}`, 'Theme changes preserve keyboard focus');
        const colors = await run(`(() => {
            const css = getComputedStyle(document.documentElement);
            const dark = matchMedia('(prefers-color-scheme: dark)').matches;
            const token = name => css.getPropertyValue('--' + name).trim();
            return { dark, text: css.color, background: css.backgroundColor,
                placeholders: ['#message-input'].map(selector => getComputedStyle(document.querySelector(selector), '::placeholder').color),
                palette: Object.fromEntries(['text', 'canvas', 'muted', 'dialog', 'bubble', 'composer', 'placeholder', 'surface', 'error', 'primary', 'on-primary'].map(name => [name, token(name)])) };
        })()`);
        if (theme !== 'system') assert.equal(colors.dark, theme === 'dark');
        else {
            assert.equal(nativeTheme.themeSource, 'system');
            assert.equal(colors.dark, nativeTheme.shouldUseDarkColors);
        }
        assert.equal(colors.background, colors.dark ? 'rgb(25, 25, 25)' : 'rgb(255, 255, 255)');
        const ratios = {};
        for (const [foreground, background] of [['text', 'canvas'], ['text', 'bubble'], ['text', 'composer'], ['muted', 'dialog'], ['muted', 'composer'], ['placeholder', 'surface'], ['placeholder', 'composer'], ['error', 'canvas'], ['on-primary', 'primary']]) {
            const ratio = contrast(colors.palette[foreground], colors.palette[background]);
            assert.ok(ratio >= 4.5, `${theme}: ${foreground}/${background} text contrast ${ratio.toFixed(2)}`);
            ratios[`${foreground}/${background}`] = Number(ratio.toFixed(2));
        }
        for (const [index, color] of colors.placeholders.entries()) assert.ok(contrast(color, colors.palette[index === 0 ? 'composer' : 'surface']) >= 4.5, `${theme}: rendered input placeholder contrast`);
        appearance.push({ theme, ...colors, contrast: ratios });
        await run("document.getElementById('settings-close').click()");
        if (theme === 'light') {
            assert.equal(await run("Boolean(document.querySelector('dialog[open]'))"), false, 'Light conversation proof has no modal covering it');
            await capture('11-light-conversation');
            await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
            await until("document.getElementById('theme-light').checked && !document.getElementById('message-input').disabled");
            assert.equal(await run("matchMedia('(prefers-color-scheme: dark)').matches"), false, 'Saved appearance survives reload');
        }
    }
    const saveTheme = services.setTheme;
    let finishTheme;
    services.setTheme = value => new Promise(resolve => { finishTheme = async () => resolve(await saveTheme(value)); });
    await run("document.getElementById('settings-open').focus(); document.getElementById('settings-open').click(); document.getElementById('theme-light').click()");
    await until("document.getElementById('theme-picker').getAttribute('aria-busy') === 'true'");
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until("!document.getElementById('settings-dialog').open");
    await finishTheme(); services.setTheme = saveTheme;
    await until("document.getElementById('theme-picker').getAttribute('aria-busy') === 'false'");
    assert.equal(await run('document.activeElement.id'), 'settings-open', 'A completed save cannot steal focus after Escape');
    await run("document.getElementById('settings-open').click(); document.getElementById('theme-dark').click()");
    await until("document.getElementById('theme-picker').getAttribute('aria-busy') === 'false'");
    await run("document.getElementById('settings-close').click()");
    await capture('12-dark-conversation');
    if (captureDir) {
        await setSmokeViewport(win, 640, 580);
        await capture('12a-dark-compact');
        await setSmokeViewport(win, 1080, 800);
    }
    // The account window shows the first run's name and saves a change.
    await run("document.getElementById('account-open').click()");
    await until("document.getElementById('account-dialog').open");
    assert.equal(await run("document.getElementById('account-name-row').open"), false, 'the name row opens shut');
    await run("document.querySelector('#account-name-row summary').click()");
    await until("document.getElementById('account-name-row').open");
    assert.equal(await run("document.getElementById('call-name-field').value"), 'Jongseo', 'the account window shows the name from the first run');
    await run("document.getElementById('call-name-field').value = '종서'; document.getElementById('call-name-setting').requestSubmit()");
    await until("document.getElementById('call-name-status').textContent === 'Saved. Aro will call you 종서.' && !document.getElementById('call-name-status').hidden");
    assert.equal(services.getSettings().callName, '종서', 'the account window changes the name');
    await capture('13b-dark-account-name');
    await run("document.getElementById('account-close').click()");
    await until("!document.getElementById('account-dialog').open");
    await run("document.getElementById('settings-open').click()");
    await until("document.getElementById('settings-dialog').open");
    assert.equal(await run("document.querySelector('#settings-dialog #call-name-field')"), null, 'the name is not in Settings');
    await capture('13-dark-settings');
    if (captureDir) {
        await setSmokeViewport(win, 640, 580); await capture('13a-compact-settings'); await setSmokeViewport(win, 1080, 800);
    }
    await run("document.getElementById('settings-close').click()");
    smokeStep('keyboard focus');
    // An unfocused page keeps activeElement but paints no :focus-visible. The page is focused by
    // emulation (smoke-focus.js), never by taking the OS foreground from whoever holds it.
    const visibleForFocus = win.isVisible();
    if (!visibleForFocus) win.showInactive();
    try {
        const devtools = await emulateFocus(win);
        await until('document.hasFocus()');
        await run("document.getElementById('chat-home').click()");
        assert.equal(await run('document.activeElement.id'), 'message-input', 'Companion brand returns focus to the conversation');
        await run("document.getElementById('settings-open').click(); document.querySelector('#game-diagnostics > summary').focus()");
        for (const open of [true, false]) {
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
            await until(`document.getElementById('game-diagnostics').open === ${open}`);
        }
        await run("document.getElementById('log-heading').click(); document.getElementById('lan-toggle').focus()");
        const initialLan = await run("document.getElementById('lan-toggle').checked");
        for (const value of [!initialLan, initialLan]) {
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
            await until(`window.companion.getSettings().then(settings => settings.lanDiscovery === ${value})`);
            assert.equal(await run('document.activeElement.id'), 'lan-toggle', 'LAN keyboard activation retains focus');
        }
        try {
            await devtools.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
            assert.equal(await run("getComputedStyle(document.getElementById('lan-toggle')).appearance"), 'auto', 'Forced colors restores the native checkbox');
            assert.equal(await run("getComputedStyle(document.querySelector('input[name=theme]:checked')).opacity"), '1', 'Forced colors retains the selected native radio indicator');
            await capture('15-forced-colors');
        } finally {
            await devtools.sendCommand('Emulation.setEmulatedMedia', { features: [] });
        }
        await run("document.getElementById('settings-close').click()");
        await run("document.getElementById('chat-scroll').focus()");
        // The newest reply's 👍 and 👎 come before the composer.
        const rateButtons = await run("[...document.querySelectorAll('.message-rate:not([hidden]) .rate-button')].map(button => button.dataset.value)");
        for (const value of rateButtons) {
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
            await until(`document.activeElement.classList.contains('rate-button') && document.activeElement.dataset.value === '${value}'`);
        }
        // Then its Copy (the only Copy that is a Tab stop).
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
        await until("document.activeElement.classList.contains('message-copy')");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
        await until("document.activeElement.id === 'attach-image'");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
        await until("document.activeElement.id === 'message-input'");
        assert.equal(await run("getComputedStyle(document.getElementById('composer')).outlineStyle"), 'none', 'The composer remains quiet while typing');
    } finally { endFocusEmulation(win); if (!visibleForFocus) win.hide(); }
    if (captureDir) await fs.writeFile(path.join(captureDir, 'appearance-proof.json'), JSON.stringify(appearance, null, 2));
    if (captureDir) {
        const shell = await run(`(() => {
            const bar = document.querySelector('.window-titlebar'), brand = document.getElementById('chat-home');
            const bounds = bar.getBoundingClientRect();
            return { drag: getComputedStyle(bar).getPropertyValue('app-region'), button: getComputedStyle(brand).getPropertyValue('app-region'),
                barWidth: bounds.width, viewportWidth: innerWidth, nativeControlsReserved: innerWidth - bounds.width, brandTop: brand.getBoundingClientRect().top };
        })()`);
        assert.equal(shell.drag, 'drag'); assert.equal(shell.button, 'no-drag');
        assert.ok(shell.nativeControlsReserved >= 100, 'Native caption controls have their own safe area');
        assert.ok(shell.brandTop >= 0 && shell.brandTop < 15);
        assert.equal(win.isMenuBarVisible(), false);
        const previousBounds = win.getBounds();
        const waitWindow = async predicate => { for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 20)); } throw new Error('Native window operation timed out'); };
        // Windows activates a window it maximizes or restores, taking the foreground from whoever is
        // typing (2026-10-21: keys meant for another app landed in the composer). An unfocusable window
        // goes through the same states without activation (checked for all four operations).
        win.setFocusable(false);
        try {
            win.showInactive(); win.maximize(); await waitWindow(() => win.isMaximized());
            win.unmaximize(); await waitWindow(() => !win.isMaximized());
            win.minimize(); await waitWindow(() => win.isMinimized());
            win.restore(); await waitWindow(() => !win.isMinimized()); win.setBounds(previousBounds);
        } finally { win.setFocusable(true); }
        await emulateFocus(win);
        try {
            await run("document.getElementById('account-open').focus(); document.getElementById('account-open').click()");
            await until("document.getElementById('account-dialog').open"); await capture('16-account');
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
            await until("!document.getElementById('account-dialog').open && document.activeElement.id === 'account-open'");
        } finally { endFocusEmulation(win); }
        await fs.writeFile(path.join(captureDir, 'shell-proof.json'), JSON.stringify({ ...shell, nativeOperations: ['maximize', 'restore', 'minimize', 'restore'], accountDialogEscape: true,
            scope: 'Native BrowserWindow operations and renderer hit-region geometry; capturePage excludes the native caption glyphs and Windows taskbar.' }, null, 2));
    }
    smokeStep('waitlist');
    await checkInviteCodeUi(win, services, captureDir, nativeTheme);
    smokeStep('safety');
    await checkSafetyUi(win, services, captureDir, nativeTheme);
    smokeStep('photos');
    await checkPhotoUi(win, services, captureDir, nativeTheme);
    smokeStep('motion');
    const motion = await checkMotionUi(win, services, captureDir);
    smokeStep('invite states');
    await checkInviteUi(win, services, captureDir, nativeTheme);
    smokeStep('friend share');
    await checkFriendShareUi(win, services, captureDir, nativeTheme);
    smokeStep('account polish');
    services.getPlaySupport = playSupport;
    await checkAccountPolish(win, captureDir, nativeTheme);
    return motion;
}
