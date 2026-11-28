// Staging's account reset (owner request 2026-11-18) in the real window, preload and IPC. A source smoke run has the button
// (app-mode.js accountResetEnabled) and no account service, so only this run's choices are reset: no server is called.
// With --capture-dir it saves the account window with the button, the confirmation and the first-run screen after it.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setSmokeViewport } from './smoke-viewport.js';

export async function checkAccountResetUi(win, services, captureDir, nativeTheme) {
    const run = code => win.webContents.executeJavaScript(code);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function until(code, label = code, tries = 200) {
        for (let i = 0; i < tries; i++) { if (await run(code)) return; await pause(20); }
        throw new Error(`Account reset did not settle: ${label}`);
    }
    async function capture(name) {
        const overflow = await run('document.documentElement.scrollWidth > innerWidth');
        assert.equal(overflow, false, `${name}: no sideways scroll`);
        if (!captureDir) return;
        assert.ok(path.isAbsolute(captureDir));
        win.showInactive();
        await run('document.fonts.ready.then(() => true)'); await pause(500);
        await run('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
        await fs.mkdir(captureDir, { recursive: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    }
    const theme = nativeTheme.themeSource;
    try {
        win.webContents.setBackgroundThrottling(false);
        // A fresh page with this run's settings: the age is answered, so the first run is closed.
        await services.confirmAdult(18);
        await services.setCallName('Smoke');
        await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        await until("!document.getElementById('age-confirm').open", 'the first run closes for an answered age');
        assert.equal(await run("typeof window.companion.resetAccount === 'function' && typeof window.companion.invoke === 'undefined'"), true);
        nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 1080, 760);

        await run("document.getElementById('account-open').click()");
        await until("document.getElementById('account-dialog').open && !document.getElementById('account-reset').hidden", 'Reset to a new player shows');
        assert.equal(await run("document.getElementById('account-reset').textContent"), 'Reset to a new player (Staging)');
        assert.equal(await run("document.getElementById('account-panel').lastElementChild.id"), 'account-reset', 'the button is the last row');
        await capture('account-reset-button');

        await run("document.getElementById('account-reset').click()");
        await until("document.getElementById('reset-confirm').open", 'the confirmation opens');
        assert.equal(await run("document.activeElement.id"), 'reset-confirm-cancel', 'Cancel has the focus');
        await capture('account-reset-confirm');
        // Cancel leaves everything as it was.
        await run("document.getElementById('reset-confirm-cancel').click()");
        await until("!document.getElementById('reset-confirm').open", 'Cancel closes it');
        assert.equal(services.getSettings().callName, 'Smoke');

        await run("document.getElementById('account-reset').click()");
        await until("document.getElementById('reset-confirm').open", 'the confirmation opens again');
        await run("document.getElementById('reset-confirm-go').click()");
        await until("document.getElementById('age-confirm').open && document.getElementById('age-confirm').dataset.screen === 'welcome' && !document.getElementById('account-dialog').open",
            'the welcome screen after the reset');
        // The account's age still arrives with every settings change; the welcome screen stays until the player goes on.
        services.emit('settings-changed', services.getSettings());
        await pause(300);
        assert.equal(await run("document.getElementById('age-confirm').open && document.getElementById('age-confirm').dataset.screen"), 'welcome');
        assert.equal(services.getSettings().callName, null);
        await capture('account-reset-first-run');
        return true;
    } finally {
        nativeTheme.themeSource = theme;
    }
}
