import { setSmokeViewport } from './smoke-viewport.js';
// Bounded offline character proof. Uses the real renderer and synthetic services;
// no production bridge, microphone, game, provider or chat history is touched.
// The sidebar shows the Aro look from the creator (companion-avatar.js) with one expression per state.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Expression per state, or per gesture where a gesture changes the pose (companion-avatar.js).
const EXPRESSIONS = { greeting: 'happy', idle: 'neutral', listening: 'neutral', thinking: 'thinking', reply: 'happy', 'soft-smile': 'wink',
    error: 'sorry', connecting: 'focused', celebrating: 'excited', playing: 'gaming', leaving: 'wink' };

export async function checkAvatarUi(win, services, captureDir) {
    const run = source => win.webContents.executeJavaScript(source);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function until(source) {
        for (let i = 0; i < 150; i++) { if (await run(source)) return; await pause(20); }
        throw new Error(`Avatar proof timed out: ${source}`);
    }
    const messages = [], states = [];
    const page = () => ({ ok: true, name: 'Aro', before: null, messages: [...messages] });
    let settle, pending, frameIndex = 0;
    services.getConversation = () => Promise.resolve(page());
    services.sendMessage = input => { pending = input; return new Promise(resolve => { settle = resolve; }); };
    function reply(ok = true) {
        if (!ok) { settle({ ok: false, error: 'Connection interrupted. Try again.' }); return; }
        const at = '2026-10-16T09:00:00Z';
        messages.push({ id: `${pending.request_id}:user`, request_id: pending.request_id, role: 'user', text: pending.text, state: 'complete', at },
            { id: `${pending.request_id}:assistant`, request_id: pending.request_id, role: 'assistant', text: 'A quiet little cabin? I’m in. Let’s find a spot by the water.', state: 'complete', at });
        settle(page());
    }
    async function send(text) {
        settle = null;
        await run(`document.getElementById('message-input').value = ${JSON.stringify(text)}; document.getElementById('composer').requestSubmit()`);
        for (let i = 0; i < 100 && !settle; i++) await pause(10);
        assert.equal(typeof settle, 'function', `Synthetic reply handler was reached for: ${text}`);
    }
    async function capture(state, duration = 900, name = state, record = true) {
        await until(`document.getElementById('companion-avatar').dataset.state === '${state}'`);
        const gesture = await run("document.getElementById('companion-avatar').dataset.gesture");
        await until(`document.querySelector('#companion-avatar .aro-figure').dataset.expression === '${EXPRESSIONS[gesture] ?? EXPRESSIONS[state]}'`);
        const geometry = await run(`(() => {
            const root = document.getElementById('companion-avatar');
            const { x, y, width, height } = root.getBoundingClientRect();
            return { x, y, width, height, state: root.dataset.state, gesture: root.dataset.gesture, expression: root.querySelector('.aro-figure').dataset.expression,
                animations: root.getAnimations({ subtree: true }).map(a => ({ name: a.animationName, state: a.playState })),
                overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight };
        })()`);
        assert.equal(geometry.overflow, false);
        assert.ok(geometry.width > 0 && geometry.height > 0);
        states.push({ ...geometry, name, firstFrame: frameIndex, frames: captureDir && record ? Math.ceil(duration / 50) : 0 });
        if (!captureDir) { await pause(100); return; }
        if (!record) await pause(duration);
        const frames = record ? Math.ceil(duration / 50) : 1, started = Date.now();
        for (let i = 0; i < frames; i++) {
            await pause(Math.max(0, started + i * 50 - Date.now()));
            const pixels = await win.webContents.capturePage(undefined, { stayAwake: true });
            if (record) await fs.writeFile(path.join(captureDir, 'avatar-frames', `${String(frameIndex++).padStart(4, '0')}.png`), pixels.toPNG());
            if (i === Math.min(state === 'celebrating' ? 14 : 8, frames - 1)) {
                await fs.writeFile(path.join(captureDir, `${name}.png`), pixels.toPNG());
                const portrait = await win.webContents.capturePage({ x: Math.round(geometry.x), y: Math.round(geometry.y), width: Math.round(geometry.width), height: Math.round(geometry.height) }, { stayAwake: true });
                await fs.writeFile(path.join(captureDir, `${name}-portrait.png`), portrait.toPNG());
            }
        }
    }
    const visible = win.isVisible();
    win.showInactive();
    if (captureDir) await fs.mkdir(path.join(captureDir, 'avatar-frames'), { recursive: true });
    // Keep this bounded proof painting if another window covers it.
    win.webContents.setBackgroundThrottling(false);
    win.webContents.debugger.attach('1.3');
    const media = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    try {
        await media('no-preference');
        await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        await run('document.fonts.ready.then(() => true)');
        await until("document.getElementById('age-confirm').open");
        await services.setTheme('dark');
        await pause(350);
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        // The birthday wheels start on today's date: 18 steps up the Year wheel is an 18th birthday today.
        await run("document.getElementById('first-run-start').click(); for (let i = 0; i < 18; i++) document.getElementById('birthday-year').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); document.getElementById('age-confirm-form').requestSubmit()");
        // The first-run Aro creator has its own proof (smoke-creator.js); keep the default look here.
        await until("document.getElementById('creator-dialog').open");
        await run("document.getElementById('creator-skip').click()");
        await until("!document.getElementById('creator-dialog').open");
        // How to play follows the first-run creator in the conversation (smoke-conversation.js checks
        // it); Hide keeps these captures on the figure.
        await until("!document.getElementById('start-guide').hidden");
        await run("document.getElementById('start-hide').click()");
        await capture('greeting', 1000);
        await capture('idle', 1000);
        // Confirm the sidebar figure draws the Aro art before accepting DOM-only success.
        await until("document.querySelector('#companion-avatar .aro-figure')?.dataset.ready === 'true'");
        assert.equal(await run("(() => { const canvas = document.querySelector('#companion-avatar .aro-figure .aro-canvas'); return canvas.width === 640 && canvas.height === 672 && canvas.getContext('2d').getImageData(320, 430, 1, 1).data[3] === 255; })()"), true, 'The Aro art must draw in home');
        await run("document.getElementById('message-input').focus(); document.getElementById('message-input').value = 'Want to build a cabin?'; document.getElementById('message-input').dispatchEvent(new Event('input'))");
        await capture('listening');
        await send('Want to build a cabin?'); await capture('thinking', 1200);
        reply(); await capture('reply', 1500);
        for (const [thinking, answering] of [['side-eye', 'tilt'], ['buffering', 'soft-smile']]) {
            await send('Tell me another idea.');
            await until(`document.getElementById('companion-avatar').dataset.gesture === '${thinking}'`);
            await capture('thinking', 1500, thinking);
            // The brief joke settles into the attentive thinking tilt during a long wait.
            await until("Math.abs(new DOMMatrixReadOnly(getComputedStyle(document.querySelector('#companion-avatar .avatar-body')).transform).b + Math.sin(3 * Math.PI / 180)) < .005");
            reply(); await until(`document.getElementById('companion-avatar').dataset.gesture === '${answering}'`);
            await capture('reply', answering === 'soft-smile' ? 1200 : 900, answering);
        }
        await send('Ready?'); reply(false); await capture('error');
        settle = null;
        await run("document.getElementById('chat-retry').click()");
        for (let i = 0; i < 100 && !settle; i++) await pause(10);
        assert.equal(typeof settle, 'function'); reply();
        await until("document.getElementById('companion-avatar').dataset.state === 'reply'");
        services.emit('status-changed', { state: 'starting' }); await capture('connecting', 1100);
        services.emit('status-changed', { state: 'in-game' });
        await until("document.getElementById('companion-avatar').dataset.state === 'celebrating'");
        await run("window.celebrationAnimation = document.querySelector('#companion-avatar .avatar-body').getAnimations()[0]");
        services.emit('status-changed', { state: 'in-game' });
        assert.equal(await run("window.celebrationAnimation === document.querySelector('#companion-avatar .avatar-body').getAnimations()[0]"), true, 'Repeated success snapshots cannot restart celebration');
        await capture('celebrating', 1600); await capture('playing', 1500);
        await run("window.avatarAnimation = document.querySelector('#companion-avatar .avatar-body').getAnimations()[0]");
        services.emit('status-changed', { state: 'in-game' });
        assert.equal(await run("window.avatarAnimation && window.avatarAnimation === document.querySelector('#companion-avatar .avatar-body').getAnimations()[0]"), true, 'Repeated snapshots must not restart motion');
        services.emit('status-changed', { state: 'stopping' }); await capture('leaving', 1000);
        services.emit('status-changed', { state: 'stopped' });
        await until("document.getElementById('companion-avatar').dataset.state === 'idle'");
        if (captureDir) {
            await setSmokeViewport(win, 640, 580);
            for (let i = 0; i < 3; i++) {
                await send('A compact-window thought.');
                const thinking = await run("document.getElementById('companion-avatar').dataset.gesture");
                await capture('thinking', 450, `compact-${thinking}`, false);
                reply(); await until("document.getElementById('companion-avatar').dataset.state === 'reply'");
            }
            services.emit('status-changed', { state: 'starting' }); services.emit('status-changed', { state: 'in-game' });
            await capture('celebrating', 650, 'compact-celebrating', false);
            services.emit('status-changed', { state: 'stopped' });
            await setSmokeViewport(win, 1080, 800);
        }
        await run("document.getElementById('message-input').focus(); document.getElementById('message-input').value = 'One more thought'; document.getElementById('message-input').dispatchEvent(new Event('input'))");
        await until("document.getElementById('companion-avatar').dataset.state === 'listening'");
        await run("document.getElementById('settings-open').click()");
        await pause(30);
        assert.equal(await run("document.getElementById('companion-avatar').getAnimations({ subtree: true }).every(a => a.playState === 'paused')"), true, 'Modal pauses the companion and cancels focus-loss transitions behind it');
        services.emit('status-changed', { state: 'starting' }); services.emit('status-changed', { state: 'in-game' });
        await until("document.getElementById('status').textContent === 'In Minecraft'");
        assert.notEqual(await run("document.getElementById('companion-avatar').dataset.state"), 'celebrating');
        await run("document.getElementById('settings-close').click()");
        assert.notEqual(await run("document.getElementById('companion-avatar').dataset.state"), 'celebrating', 'Success while a dialog is open is discarded');
        await run("document.getElementById('message-input').focus()");
        services.emit('status-changed', { state: 'starting' }); services.emit('status-changed', { state: 'in-game' });
        await until("document.getElementById('companion-avatar').dataset.state === 'listening'");
        services.emit('status-changed', { state: 'stopped' });
        await run("document.getElementById('message-input').value = ''; document.getElementById('message-input').dispatchEvent(new Event('input'))");
        await media('reduce');
        await pause(250);
        assert.equal(await run("document.getAnimations().filter(a => a.playState === 'running').length"), 0);
        services.emit('status-changed', { state: 'starting' });
        await until("document.getElementById('companion-avatar').dataset.state === 'connecting'");
        assert.equal(await run("document.getElementById('companion-avatar').getAnimations({ subtree: true }).length"), 0, 'Reduced motion keeps the pose without animation');
        await media('no-preference');
        services.emit('status-changed', { state: 'stopped' });
        // Electron keeps visibilityState visible when capture throttling is off.
        // Restore normal production visibility behavior for the hidden-window check.
        win.webContents.setBackgroundThrottling(true);
        win.hide();
        await until("document.documentElement.dataset.motionPaused === 'true'");
        assert.equal(await run("document.getElementById('companion-avatar').getAnimations({ subtree: true }).every(a => a.playState === 'paused')"), true, 'Hidden window pauses ambient motion');
        win.showInactive();
        // A covered Windows window may remain occluded after showInactive().
        // Bring only this owned proof window above other windows, without focus.
        win.moveTop();
        await until("document.documentElement.dataset.motionPaused === 'false'");
        win.webContents.setBackgroundThrottling(false);
        assert.equal(await run("document.getElementById('companion-avatar').getAnimations({ subtree: true }).some(a => a.playState === 'running')"), true);
        if (captureDir) await fs.writeFile(path.join(captureDir, 'avatar-proof.json'), JSON.stringify({ fixture: 'synthetic', captureFrames: frameIndex, captureFps: 20, states,
            checks: ['aro-draws-in-home-and-consent', 'expression-per-state', 'greeting', 'idle', 'text-input-attention', 'three-thinking-gestures', 'brief-joke-settles-during-long-wait', 'three-reply-gestures', 'new-reply-only', 'error-recovery', 'one-celebration-per-connection', 'no-celebration-behind-dialog-or-draft', 'compact-face-legibility', 'connect-play-leave', 'stable-animation-instance', 'modal-pause', 'reduced-motion', 'hidden-resume'] }, null, 2));
        return true;
    } finally {
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
        win.webContents.debugger.detach();
        if (!visible) win.hide();
    }
}
