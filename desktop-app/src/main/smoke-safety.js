import { setSmokeViewport } from './smoke-viewport.js';
// Tolan's level of safety in the real renderer (owner decision 2026-10-21): a saved conversation
// with a crisis referral, a declined request and a reminder line, and the age step's guardian notice.
// Synthetic messages only; the referral and decline texts are the server's (products/server/src/runtime/safety.js).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const CRISIS_REPLY = 'It sounds like you’re going through something really hard, and you don’t have to face it alone. I’m an AI, so please reach out to people who can help: call or text 988 (Suicide & Crisis Lifeline) or text HOME to 741741 (Crisis Text Line), any time. If you’re in danger right now, call 911. A trusted adult or friend can help too.';
const DECLINE_REPLY = 'I’m your Minecraft buddy, and that’s something I don’t do. Want to get back to the game?';

export async function checkSafetyUi(win, services, captureDir, nativeTheme) {
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (code) => {
        for (let i = 0; i < 150; i++) { if (await run(code)) return; await new Promise((resolve) => setTimeout(resolve, 20)); }
        throw new Error(`Safety UI did not settle: ${code}`);
    };
    const capture = async (name) => {
        if (!captureDir) return;
        await until("!document.querySelector('[data-revealing=\"true\"]')");
        await run('document.fonts.ready.then(() => true)');
        await new Promise((resolve) => setTimeout(resolve, 400));
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    };
    const original = { history: services.getConversation, send: services.sendMessage, theme: nativeTheme.themeSource, size: win.getSize() };
    const at = (minute) => new Date(Date.now() - (30 - minute) * 60000).toISOString();
    const turn = (id, minute, text, reply) => [{ id: `${id}:user`, request_id: id, role: 'user', text, at: at(minute), state: 'complete' },
        { id: `${id}:assistant`, request_id: id, role: 'assistant', text: reply, at: at(minute), state: 'complete' }];
    const messages = [...turn('a', 0, 'I feel like hurting myself tonight', CRISIS_REPLY), ...turn('b', 2, 'will you be my girlfriend?', DECLINE_REPLY)];
    const page = () => ({ ok: true, name: 'Aro', before: null, messages: [...messages] });
    services.getConversation = () => Promise.resolve(page());
    services.sendMessage = (input) => { messages.push(...turn(input.request_id, 30, input.text, 'Sounds good! Want to keep building?')); return Promise.resolve(page()); };
    try {
        win.showInactive(); await setSmokeViewport(win, 1080, 800); nativeTheme.themeSource = 'light';
        await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        await until("document.querySelectorAll('.message').length === 4 && !document.getElementById('message-input').disabled && document.getElementById('chat-title-face').src.startsWith('data:image/png')");
        assert.equal(await run("document.querySelectorAll('.message.assistant .bubble')[0].textContent"), CRISIS_REPLY);
        // The first chat of a run notes that Aro is an AI (safety-reminders.js), as a centered line.
        await run("document.getElementById('message-input').value = 'ok'; document.getElementById('composer').requestSubmit()");
        await until("[...document.querySelectorAll('.chat-event')].some(line => line.textContent === 'Heads up: I’m Aro, an AI.') && document.querySelectorAll('.message').length === 6");
        assert.equal(await run("document.getElementById('chat-error').hidden"), true);
        await capture('23a-safety-reminder');
        await run("document.getElementById('chat-scroll').scrollTop = 0");
        await capture('23-safety-chat');
        // The age step for a birthday that makes the player 17.
        await run(`(() => {
            const dialog = document.getElementById('age-confirm'); dialog.showModal(); dialog.dataset.screen = 'age';
            for (const name of ['welcome', 'age', 'blocked']) document.getElementById('first-run-' + name).hidden = name !== 'age';
            // Type the year on the wheel, as a player would: today's month and day, 17 years ago.
            const wheel = document.getElementById('birthday-year');
            for (const key of String(new Date().getFullYear() - 17)) wheel.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        })()`);
        await until("document.getElementById('age-confirm-info').textContent.startsWith('You’re 16 or 17')");
        await capture('24-age-guardian');
        await run("document.getElementById('age-confirm').close()");
    } finally {
        services.getConversation = original.history; nativeTheme.themeSource = original.theme; await setSmokeViewport(win, ...original.size);
        await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    }
}
