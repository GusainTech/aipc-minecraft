import { setSmokeViewport } from './smoke-viewport.js';
// Native Electron proof with synthetic pixels and in-memory replies only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export async function checkPhotoUi(win, services, captureDir, nativeTheme) {
    const run = code => win.webContents.executeJavaScript(code, true);
    const until = async code => {
        for (let i = 0; i < 150; i++) { if (await run(code)) return; await new Promise(resolve => setTimeout(resolve, 20)); }
        throw new Error(`Photo UI timed out: ${code}`);
    };
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-photo-smoke-'));
    const original = { history: services.getConversation, send: services.sendMessage, theme: nativeTheme.themeSource,
        visible: win.isVisible(), throttled: win.webContents.getBackgroundThrottling() };
    const messages = [], requests = [];
    let failNext = false, rejectNext = false;
    const page = () => ({ ok: true, name: 'Aro', before: null, messages: [...messages] });
    const reload = () => new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    services.getConversation = page;
    services.sendMessage = input => {
        requests.push(input);
        if (rejectNext) { rejectNext = false; return { ok: false, rejected: true, error: 'Try fewer photos.' }; }
        if (failNext) { failNext = false; return { ok: false, error: 'Connection interrupted. Try again.' }; }
        messages.push({ id: `${input.request_id}:user`, ...input, role: 'user', state: 'complete', at: '2026-10-16T00:00:00Z' },
            { id: `${input.request_id}:assistant`, request_id: input.request_id, role: 'assistant', text: 'This would make a cozy little place to hang out.', state: 'complete', at: '2026-10-16T00:00:01Z' });
        return page();
    };
    const capture = async name => {
        if (!captureDir) return;
        win.showInactive();
        await run('document.fonts.ready.then(() => true)');
        await new Promise(resolve => setTimeout(resolve, 260));
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    };
    const styles = () => run(`(() => { const style = getComputedStyle(document.getElementById('composer')); return [style.borderColor, style.backgroundColor, style.boxShadow, style.outlineStyle]; })()`);
    try {
        // File-chooser events and image preparation need an active renderer even
        // in ordinary smoke, whose main window starts hidden.
        win.showInactive(); win.webContents.setBackgroundThrottling(false);
        await setSmokeViewport(win, 1080, 800); await reload();
        await until("!document.getElementById('attach-image').disabled");
        const fixture = await run(`(() => {
            const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 400;
            const ctx = canvas.getContext('2d'); ctx.fillStyle = '#c8dbda'; ctx.fillRect(0, 0, 640, 400);
            ctx.fillStyle = '#839b86'; ctx.fillRect(0, 260, 640, 140); ctx.fillStyle = '#8c6952'; ctx.fillRect(220, 140, 200, 170);
            ctx.fillStyle = '#454a44'; ctx.beginPath(); ctx.moveTo(190, 145); ctx.lineTo(320, 50); ctx.lineTo(450, 145); ctx.fill();
            ctx.fillStyle = '#edd9a7'; ctx.fillRect(250, 180, 40, 45); ctx.fillRect(350, 180, 40, 45);
            return canvas.toDataURL('image/png');
        })()`);
        const file = path.join(temp, 'Cabin.png'); await fs.writeFile(file, Buffer.from(fixture.split(',')[1], 'base64'));
        for (const theme of ['light', 'dark']) {
            nativeTheme.themeSource = theme;
            await until(`matchMedia('(prefers-color-scheme: dark)').matches === ${theme === 'dark'}`);
            await run("document.getElementById('message-input').blur()");
            const before = await styles();
            await run("document.getElementById('message-input').focus()");
            assert.deepEqual(await styles(), before, 'Focus must not highlight the composer');
            const hover = await run("(() => { const rect = document.getElementById('message-input').getBoundingClientRect(); return { x: Math.round(rect.x + 12), y: Math.round(rect.y + 12) }; })()");
            win.webContents.sendInputEvent({ type: 'mouseMove', ...hover });
            assert.deepEqual(await styles(), before, 'Hover must not highlight the composer');
            assert.equal(before[3], 'none'); await capture(`17-${theme}-quiet-composer`);
        }
        win.webContents.debugger.attach('1.3');
        try {
            await win.webContents.debugger.sendCommand('Page.enable');
            await win.webContents.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
            const chooser = new Promise((resolve, reject) => {
                const timer = setTimeout(() => { win.webContents.debugger.off('message', listener); reject(new Error('Photo chooser did not open')); }, 3000);
                const listener = (_event, method, params) => { if (method === 'Page.fileChooserOpened') { clearTimeout(timer); win.webContents.debugger.off('message', listener); resolve(params); } };
                win.webContents.debugger.on('message', listener);
            });
            await run("document.getElementById('attach-image').click()");
            const opened = await chooser;
            await win.webContents.debugger.sendCommand('DOM.setFileInputFiles', { backendNodeId: opened.backendNodeId, files: [file] });
        } finally { win.webContents.debugger.detach(); }
        await until("document.querySelectorAll('.attachment-card').length === 1 && document.getElementById('attachment-progress').hidden");
        assert.equal(await run("document.getElementById('send-message').disabled"), false, 'Photo-only send is enabled');
        const paste = (type = 'image/png', name = 'Pasted image.png') => run(`(async () => {
            const data = ${JSON.stringify(fixture)}; const bytes = Uint8Array.from(atob(data.split(',')[1]), c => c.charCodeAt(0));
            const clipboardData = new DataTransfer(); clipboardData.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
            document.getElementById('message-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
        })()`);
        await paste();
        await until("document.querySelectorAll('.attachment-card').length === 2 && document.getElementById('attachment-progress').hidden");
        for (const theme of ['light', 'dark']) {
            nativeTheme.themeSource = theme;
            await until(`matchMedia('(prefers-color-scheme: dark)').matches === ${theme === 'dark'}`);
            await capture(`18-${theme}-photo-draft`);
        }
        await paste('image/gif', 'Unsupported.gif');
        await until("!document.getElementById('attachment-error').hidden && document.getElementById('attachment-progress').hidden");
        assert.equal(await run("document.querySelectorAll('.attachment-card').length"), 2);
        await run("document.querySelector('.attachment-remove').click()");
        await until("document.querySelectorAll('.attachment-card').length === 1");
        assert.equal(await run("document.getElementById('attachment-error').hidden"), true);
        for (let i = 0; i < 4; i++) await paste();
        await until("document.getElementById('attachment-progress').hidden");
        assert.equal(await run("document.querySelectorAll('.attachment-card').length"), 4);
        assert.equal(await run("document.getElementById('attach-image').disabled"), true);
        await setSmokeViewport(win, 640, 580); await capture('19-compact-four-photos');
        assert.equal(await run('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight'), true);
        while (await run("document.querySelectorAll('.attachment-card').length > 1")) await run("document.querySelector('.attachment-remove').click()");
        rejectNext = true;
        await run("document.getElementById('send-message').click()");
        await until("!document.getElementById('attachment-error').hidden && !document.getElementById('send-message').disabled");
        assert.equal(await run("document.querySelectorAll('.attachment-card').length"), 1);
        assert.equal(await run("document.querySelectorAll('.message.user').length"), 0);
        failNext = true;
        await run("document.getElementById('send-message').click()");
        await until("!document.getElementById('chat-error').hidden");
        await run("document.getElementById('chat-retry').click()");
        await until("document.getElementById('chat-error').hidden && document.querySelectorAll('.message').length === 2");
        assert.deepEqual(requests.at(-1), requests.at(-2), 'Retry preserves image bytes and identity');
        assert.equal(requests.at(-1).text, '');
        assert.ok(requests.at(-1).attachments[0].dataUrl.startsWith('data:image/jpeg;base64,'));
        assert.ok(Buffer.byteLength(requests.at(-1).attachments[0].dataUrl) < 175000);
        await reload(); await until("document.querySelectorAll('.message-images img').length === 1");
        assert.equal(await run("document.querySelector('.message.user .bubble').hidden"), true);
        // Aro's face is painted again after a reload, once the saved look is read.
        await until("document.getElementById('chat-title-face').src.startsWith('data:image/png') && document.querySelector('.message.assistant .chat-face').src === document.getElementById('chat-title-face').src");
        await setSmokeViewport(win, 1080, 800); await capture('20-photo-conversation');
        await run(`(() => {
            const node = document.querySelector('.assistant .bubble'), announcement = document.getElementById('chat-announcement');
            const proof = window.photoRejectionProof = { node, text: node.textContent, announcement: announcement.textContent, mutations: 0 };
            proof.observer = new MutationObserver(records => { proof.mutations += records.length; });
            proof.observer.observe(node, { childList: true, characterData: true, subtree: true, attributes: true });
            proof.observer.observe(announcement, { childList: true, characterData: true, subtree: true });
        })()`);
        await paste(); rejectNext = true;
        await until("!document.getElementById('send-message').disabled && document.getElementById('attachment-progress').hidden");
        await run("document.getElementById('send-message').click()");
        await until("!document.getElementById('attachment-error').hidden && !document.getElementById('send-message').disabled");
        assert.equal(await run(`(() => {
            const proof = window.photoRejectionProof; proof.observer.disconnect(); delete window.photoRejectionProof;
            return proof.node === document.querySelector('.assistant .bubble') && proof.text === proof.node.textContent
                && proof.announcement === document.getElementById('chat-announcement').textContent && proof.mutations === 0;
        })()`), true, 'Rejected photos never replay or reannounce the previous reply');
        if (captureDir) await fs.writeFile(path.join(captureDir, 'photo-proof.json'), JSON.stringify({
            filePicker: true, clipboardEvent: true, systemClipboardModified: false, photoOnlySend: true, normalization: 'JPEG',
            maxPhotos: 4, quietFocus: ['light', 'dark'], compactNoOverflow: true, editableRejection: true, rejectionPreservesPreviousReply: true, identicalRetry: true, reload: true,
            provider: 'in-memory synthetic replies; no real model call'
        }, null, 2));
    } finally {
        services.getConversation = original.history; services.sendMessage = original.send; nativeTheme.themeSource = original.theme;
        await fs.rm(temp, { recursive: true, force: true });
        await reload();
        win.webContents.setBackgroundThrottling(original.throttled);
        if (!original.visible) win.hide();
    }
}
