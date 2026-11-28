// Actual renderer motion proof. Only the bounded smoke runner calls this module.
// Replies, game states and saved conversation below are synthetic fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function checkMotionUi(win, services, captureDir) {
    const run = (source) => win.webContents.executeJavaScript(source);
    const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const frame = () => run('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
    let frameIndex = 0;
    const framesDir = captureDir ? path.join(captureDir, 'motion-frames') : null;
    async function frames(ms) {
        if (!framesDir) { await pause(ms); return; }
        const started = Date.now();
        for (let i = 0; i < Math.ceil(ms / 50); i++) {
            await pause(Math.max(0, started + i * 50 - Date.now()));
            const pixels = await win.webContents.capturePage(undefined, { stayAwake: true });
            await fs.writeFile(path.join(framesDir, `${String(frameIndex++).padStart(4, '0')}.png`), pixels.toPNG());
        }
    }
    const messages = [];
    const page = () => ({ ok: true, name: 'Aro', before: null, messages: [...messages] });
    let reply;
    services.getConversation = () => Promise.resolve(page());
    services.sendMessage = input => new Promise(resolve => {
        reply = () => {
            const at = new Date().toISOString();
            messages.push({ id: `${input.request_id}:user`, request_id: input.request_id, role: 'user', text: input.text, at, state: 'complete' },
                { id: `${input.request_id}:assistant`, request_id: input.request_id, role: 'assistant', text: 'A little company, a little adventure. I’m ready when you are.', at, state: 'complete' });
            resolve(page());
        };
    });
    async function send(text) {
        reply = null;
        await run(`document.getElementById('message-input').value = ${JSON.stringify(text)}; document.getElementById('composer').requestSubmit()`);
        for (let i = 0; i < 100 && !reply; i++) await pause(10);
        assert.equal(typeof reply, 'function');
        await frame();
    }
    const visible = win.isVisible(), throttled = win.webContents.getBackgroundThrottling();
    win.showInactive();
    // Keep drawing when another window covers this one (another session's smoke window opens at
    // the same size and place): a covered page counts as hidden, its animation frames stop and
    // frame() below waits until it is uncovered. The photo, invite and account checks do the same.
    win.webContents.setBackgroundThrottling(false);
    win.webContents.debugger.attach('1.3');
    const media = value => win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    try {
        if (framesDir) await fs.mkdir(framesDir, { recursive: true });
        await media('no-preference');
        await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        for (let i = 0; i < 100 && !await run("!document.getElementById('welcome').hidden"); i++) await pause(10);
        await frames(700);
        assert.equal(await run("document.getElementById('nemesis-mode').checked"), false);
        // Nemesis is chosen on the Customize page (#530): the sidebar Aro takes its look, and My Aro brings it back.
        await run("document.getElementById('aro-mode-nemesis').click()"); await frame();
        assert.equal(await run("document.querySelector('#companion-avatar [data-expression]').dataset.expression"), 'nemesis');
        assert.deepEqual(await run("[document.getElementById('nemesis-mode').checked, document.getElementById('aro-mode-nemesis').getAttribute('aria-checked'), document.getElementById('aro-mode-note').hidden, document.getElementById('creator-texts').inert]"), [true, 'true', false, true]);
        await run("document.getElementById('aro-mode-mine').click()"); await frame();
        assert.notEqual(await run("document.querySelector('#companion-avatar [data-expression]').dataset.expression"), 'nemesis');
        await send('Want to build something together?');
        assert.equal(await run("getComputedStyle(document.querySelector('.message-state:not([hidden])')).color === getComputedStyle(document.getElementById('status')).color"), true, 'A normal pending send uses neutral status ink, not an error tone');
        assert.equal(await run("getComputedStyle(document.querySelector('.message.user')).animationName"), 'message-arrive');
        await run("window.motionFirstRow = document.querySelector('.message'); window.motionFirstText = window.motionFirstRow.querySelector('p').firstChild");
        await frames(500);
        await run("const range = document.createRange(); range.selectNodeContents(window.motionFirstText); getSelection().removeAllRanges(); getSelection().addRange(range)");
        reply(); await pause(20); await frame();
        const revealedFirst = await run("document.querySelector('.message.assistant .bubble').textContent.length");
        assert.ok(revealedFirst > 0 && revealedFirst < messages.at(-1).text.length, 'New assistant reply starts partially revealed');
        assert.equal(await run("window.motionFirstRow === document.querySelector('.message') && window.motionFirstText === document.querySelector('.message p').firstChild"), true, 'Existing message and text nodes must survive a reply');
        assert.equal(await run('getSelection().toString()'), 'Want to build something together?');
        assert.equal(await run("getComputedStyle(document.querySelector('.message.assistant')).animationName"), 'message-arrive');
        await run('getSelection().removeAllRanges()');
        await frames(1000);
        assert.equal(await run("document.querySelector('.message.assistant .bubble').textContent"), messages.at(-1).text, 'Reply completes without truncation');
        await send('Can I copy that?'); reply(); await pause(100); await frame();
        await run(`(() => {
            const bubble = [...document.querySelectorAll('.message.assistant .bubble')].at(-1);
            window.revealSelectedNode = bubble.firstChild;
            window.revealSelectedText = bubble.textContent.slice(0, 3);
            const range = document.createRange(); range.setStart(bubble.firstChild, 0); range.setEnd(bubble.firstChild, 3);
            getSelection().removeAllRanges(); getSelection().addRange(range);
        })()`);
        await pause(50);
        assert.equal(await run("getSelection().toString() === window.revealSelectedText && [...document.querySelectorAll('.message.assistant .bubble')].at(-1).firstChild === window.revealSelectedNode"), true, 'Selecting a revealing assistant reply preserves its text node and copyable range');
        assert.equal(await run("[...document.querySelectorAll('.message.assistant .bubble')].at(-1).textContent"), messages.at(-1).text, 'Selection finishes the reply without replacing the selected prefix');
        await run('getSelection().removeAllRanges()');
        services.emit('status-changed', { state: 'starting' }); await frame();
        assert.equal(await run("getComputedStyle(document.querySelector('#invite svg')).animationName"), 'connection-pulse');
        await frames(800);
        services.emit('status-changed', { state: 'in-game' }); await frame();
        assert.equal(await run("getComputedStyle(document.querySelector('#invite svg')).animationName"), 'none');
        await frames(600);
        await run("document.getElementById('settings-open').focus(); document.getElementById('settings-open').click()"); await frame();
        assert.equal(await run("document.getElementById('settings-dialog').open"), true);
        await frames(350);
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await pause(20);
        assert.equal(await run("!document.getElementById('settings-dialog').open && document.activeElement.id === 'settings-open'"), true, 'Escape closes immediately and restores focus');
        // Reopen during exit. No stale timeout may close the new modal.
        await run("document.getElementById('settings-open').click()");
        await frames(300);
        assert.equal(await run("document.getElementById('settings-dialog').open && getComputedStyle(document.getElementById('settings-dialog')).opacity === '1'"), true, 'Reopened dialog must settle fully visible');
        await run("document.getElementById('settings-close').click()");
        await frames(300);
        services.emit('status-changed', { state: 'stopped' }); services.emit('worlds-changed', []);
        await run("document.getElementById('invite').click()"); await frame();
        await run("document.getElementById('game-setup').click()"); await frames(300);
        assert.equal(await run("!document.getElementById('game-dialog').open && document.getElementById('settings-dialog').open && document.getElementById('settings-dialog').contains(document.activeElement)"), true, 'Game-to-settings handoff keeps focus in the new modal');
        await run("document.getElementById('settings-close').click()"); await pause(300);
        // A closed dialog fades out with its backdrop for up to 220 ms (styles.css), but on a
        // loaded machine frames come late and those transitions can outlast the pause. Wait at
        // most 2 s for transitions in closed dialogs only; a transition always ends, and no
        // animation is waited for. Whatever still runs outside the companion fails the check.
        await run(`Promise.race([
            Promise.all(document.getAnimations()
                .filter(a => a instanceof CSSTransition && a.effect.target.closest('dialog:not([open])'))
                .map(a => a.finished.catch(() => {}))),
            new Promise(resolve => setTimeout(resolve, 2000))
        ])`);
        const moving = await run(`document.getAnimations()
            .filter(a => a.playState === 'running' && !a.effect.target.closest('#companion-avatar'))
            .map(a => (a.transitionProperty ?? a.animationName ?? 'script animation') + ' on '
                + (a.effect.target.id || a.effect.target.localName) + (a.effect.pseudoElement ?? ''))`);
        assert.deepEqual(moving, [], `Only the companion has ambient idle motion; still running: ${moving.join(', ')}`);
        await media('reduce'); await frame();
        assert.equal(await run("matchMedia('(prefers-reduced-motion: reduce)').matches"), true);
        await send('And take it slow.');
        assert.equal(await run("document.getAnimations().filter(a => a.playState === 'running').length"), 0);
        reply(); await pause(20); await frame();
        await run("document.getElementById('settings-open').click()");
        assert.equal(await run("getComputedStyle(document.getElementById('settings-dialog')).opacity === '1' && document.getAnimations().length === 0"), true, 'Reduced-motion dialog and backdrop appear instantly');
        await run("document.getElementById('settings-close').click()");
        assert.equal(await run("getComputedStyle(document.getElementById('settings-dialog')).display"), 'none');
        if (captureDir) await fs.writeFile(path.join(captureDir, 'motion-proof.json'), JSON.stringify({
            fixture: 'synthetic', captureFrames: frameIndex, captureFps: 20,
            checks: ['new-arrivals-only', 'progressive-reply', 'node-and-selection-preserved', 'revealing-reply-selection-preserved', 'connecting-to-playing', 'escape-focus', 'reopen-during-exit', 'dialog-handoff', 'idle-only-companion-motion', 'reduced-motion']
        }, null, 2));
        return true;
    } finally {
        await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
        win.webContents.debugger.detach();
        win.webContents.setBackgroundThrottling(throttled);
        if (!visible) win.hide();
    }
}
