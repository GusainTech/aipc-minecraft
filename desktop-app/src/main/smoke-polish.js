import { setSmokeViewport } from './smoke-viewport.js';
// Exercise the optional account presentation contract in the real renderer.
// This fixture never calls account IPC, opens a browser or touches billing.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { emulateFocus, endFocusEmulation, focusState } from './smoke-focus.js';

export async function checkAccountPolish(win, captureDir, nativeTheme) {
    const run = code => win.webContents.executeJavaScript(code);
    const source = await fs.readFile(new URL('../renderer/account-ui.js', import.meta.url), 'utf8');
    const original = { size: win.getSize(), visible: win.isVisible(), theme: nativeTheme.themeSource, throttled: win.webContents.getBackgroundThrottling() };
    const reload = () => new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    const until = async (code, tries = 100) => {
        for (let i = 0; i < tries; i++) { if (await run(code)) return; await new Promise(resolve => setTimeout(resolve, 20)); }
        throw new Error(`Account presentation did not settle: ${code} (${await focusState(win)})`);
    };
    const key = keyCode => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode }); };
    const capture = async name => {
        if (!captureDir) return;
        await run('document.fonts.ready.then(() => true)');
        await new Promise(resolve => setTimeout(resolve, 260));
        await until("[...document.querySelectorAll('.account-actions button')].every(button => button.getAnimations().every(animation => animation.playState !== 'running'))");
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    };
    const activate = async id => {
        await run(`document.getElementById('${id}').focus()`);
        assert.equal(await run('document.activeElement.id'), id, 'Keyboard action is visible and focused');
        key('Space');
        await until("document.getElementById('account-panel').getAttribute('aria-busy') === 'true'");
    };
    const finish = async result => {
        await run(`window.accountPolishFixture.finish(${JSON.stringify(result)})`);
        await until("document.getElementById('account-panel').getAttribute('aria-busy') === 'false'");
    };
    try {
        // Show before reloading, like the other smoke checks. Reloading the hidden window after the
        // sidebar Aro had drawn its art stalled about one run in three past the watchdog (seen
        // 2026-10-19, renderer idle, cause not identified); the shown window reloads normally.
        // Focus by emulation, not by the OS foreground (smoke-focus.js).
        win.showInactive(); await reload(); await emulateFocus(win); await setSmokeViewport(win, 1080, 800); nativeTheme.themeSource = 'dark';
        // Keep drawing while the page counts as hidden. A shown smoke window turns hidden when
        // another window covers it, and under load the 160 ms transitions checked below then
        // stayed at their first frame (2026-10-20). Captures need the same.
        win.webContents.setBackgroundThrottling(false);
        // Wait for the conversation load to finish: its last control update also refreshes the real
        // account panel, which would otherwise race the fixture below (the first-run step delays it).
        await until("document.hasFocus() && !document.getElementById('message-input').disabled && (!document.getElementById('welcome').hidden || Boolean(document.querySelector('.message')))");
        await run(`(() => {
            // Replace only account action nodes, so the fixture owns their listeners.
            for (const button of document.querySelectorAll('.account-actions button, #account-close')) button.replaceWith(button.cloneNode(true));
            const fixture = globalThis.accountPolishFixture = { finish: null, actions: [] };
            const window = { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: id => globalThis.clearTimeout(id), companion: {
                getAccount: () => ({ ok: true, account: { enabled: true, signedIn: false }, pending: false }),
                accountAction: action => new Promise(resolve => { fixture.actions.push(action); fixture.finish = resolve; })
            } };
            ${source}
            window.CompanionAccount.setContext({ adult: true, gameBusy: false });
        })()`);
        await until("document.getElementById('account-panel').getAttribute('aria-busy') === 'false'");
        await run("document.getElementById('account-open').focus(); document.getElementById('account-dialog').showModal()");
        await capture('polish-account-signin-dark');
        await activate('account-signin');
        await finish({ ok: true, pending: true });
        assert.equal(await run('document.activeElement.id'), 'account-signin', 'Browser pairing keeps focus on Start again; there is no Finish sign-in step');
        await capture('polish-account-pairing-dark');
        // The smoke window sits on the real desktop, so a resting pointer can hover Start again and
        // give it the hover background. Park the pointer on the modal's backdrop, wait for the
        // button's own transitions (160 ms, at most 2 s), then read its resting look once.
        win.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
        await until("!document.getElementById('account-signin').matches(':hover')");
        await run(`Promise.race([
            Promise.all(document.getElementById('account-signin').getAnimations().map(a => a.finished.catch(() => {}))),
            new Promise(resolve => setTimeout(resolve, 2000))
        ])`);
        const signin = await run(`(() => { const button = document.getElementById('account-signin');
            return { background: getComputedStyle(button).backgroundColor, hover: button.matches(':hover'), visibility: document.visibilityState,
                running: button.getAnimations().map(a => a.transitionProperty ?? a.animationName) }; })()`);
        assert.equal(signin.background, 'rgba(0, 0, 0, 0)', `Start again stays a quiet secondary action after the pairing transition: ${JSON.stringify(signin)}`);
        // Desktop asks on its own (every 3 s) whether the browser approved the pairing.
        await until("window.accountPolishFixture.actions.at(-1) === 'finish'", 250);
        await run(`window.accountPolishFixture.finish(${JSON.stringify({ ok: true, pending: false, account: { enabled: true, signedIn: true, email: 'player@example.test', plan: 'Aro Monthly', status: 'active', usage: { usedSeconds: 14400, includedSeconds: 36000 } } })})`);
        await until("!document.getElementById('account-website').hidden");
        assert.equal(await run('document.activeElement.id'), 'account-website', 'Finished sign-in moves focus to the visible plan action');
        await setSmokeViewport(win, 640, 580); nativeTheme.themeSource = 'light'; await capture('polish-account-member-light-compact');
        assert.equal(await run("(() => { const dialog = document.getElementById('account-dialog'), rect = dialog.getBoundingClientRect(); return rect.width <= 380 && rect.top >= 0 && rect.bottom <= innerHeight && dialog.scrollWidth <= dialog.clientWidth; })()"), true);
        await activate('account-refresh');
        await finish({ ok: false, error: 'Could not refresh usage. Try again.' });
        assert.equal(await run('document.activeElement.id'), 'account-refresh', 'Failed refresh restores its keyboard action');
        await activate('account-refresh');
        await run("document.getElementById('account-close').focus()");
        await finish({ ok: true });
        assert.equal(await run('document.activeElement.id'), 'account-close', 'Refresh preserves a deliberate focus move');
        await activate('account-refresh'); key('Escape');
        await until("!document.getElementById('account-dialog').open");
        await finish({ ok: true });
        assert.equal(await run('document.activeElement.id'), 'account-open', 'Late refresh never steals focus after Escape');
        await run("document.getElementById('account-dialog').showModal()");
        await activate('account-logout');
        await finish({ ok: true, pending: false, account: { enabled: true, signedIn: false } });
        assert.equal(await run('document.activeElement.id'), 'account-signin', 'Sign-out returns focus to Sign in');
        // Daily play (owner 2026-11-16): a free beta account with today's share, as the ring, its popover and, used up, Play
        // together waiting for the reset. The same account-ui.js runs again with an in-memory account; the page's own
        // renderer follows it through window.aroAccountChanged.
        await run("document.getElementById('account-dialog').close()");
        const daily = async (percent) => {
            const account = { enabled: true, signedIn: true, email: 'player@example.test', plan: 'Free beta', status: 'free_trial', allowed: true,
                usage: { usedSeconds: 0, includedSeconds: 0 }, unlimitedTrial: true, daily: { percent, resetsAt: new Date(Date.now() + 3 * 3600000).toISOString() } };
            await run(`(() => {
                for (const button of document.querySelectorAll('#usage-open, .account-actions button, #account-close, #account-open')) button.replaceWith(button.cloneNode(true));
                const window = { setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms), clearTimeout: id => globalThis.clearTimeout(id),
                    aroAccountChanged: () => globalThis.aroAccountChanged?.(),
                    companion: { getAccount: () => ({ ok: true, account: ${JSON.stringify(account)}, pending: false }), accountAction: () => new Promise(() => {}) } };
                ${source}
                globalThis.CompanionAccount = window.CompanionAccount;
                window.CompanionAccount.setContext({ adult: true, gameBusy: false });
            })()`);
            await until(`document.getElementById('usage-percent').textContent === '${percent}%'`);
        };
        for (const theme of ['dark', 'light']) {
            nativeTheme.themeSource = theme;
            // Wide: the ring beside Your account and its one-line popover.
            await setSmokeViewport(win, 1180, 760);
            await daily(40);
            assert.equal(await run("getComputedStyle(document.getElementById('usage-open')).display !== 'none'"), true, 'The Daily play ring shows in a wide window');
            assert.equal(await run("(() => { const plan = document.getElementById('account-plan'); return plan.textContent === 'Free beta' && plan.scrollWidth <= plan.clientWidth; })()"), true,
                'Beside the ring the plan still reads in full');
            await capture(`daily-ring-${theme}`);
            await run("document.getElementById('usage-open').click()");
            await until("!document.getElementById('usage-pop').hidden");
            await capture(`daily-popover-${theme}`);
            await run("document.body.click()");
            await until("document.getElementById('usage-pop').hidden");
            // Narrow: a ring around the account avatar, the line in the account window, and no Aro over the chat.
            await setSmokeViewport(win, 760, 640);
            await daily(40);
            assert.equal(await run("getComputedStyle(document.getElementById('usage-open')).display"), 'none', 'No ring button in a narrow window');
            assert.equal(await run("getComputedStyle(document.querySelector('.app-header')).display"), 'none', 'No Aro over the chat in a narrow window');
            assert.equal(await run("document.querySelector('.account-avatar').hasAttribute('data-daily')"), true, 'The avatar carries the ring');
            await capture(`daily-narrow-${theme}`);
            await run("document.getElementById('account-dialog').showModal()");
            await until("!document.getElementById('account-daily').hidden");
            await capture(`daily-account-${theme}`);
            await run("document.getElementById('account-dialog').close()");
            await daily(100);
            await until("document.getElementById('invite').disabled && document.getElementById('play-label').textContent.startsWith('Back at')");
            assert.equal(await run("document.getElementById('daily-notice').hidden"), false, 'Used up, the chat says so in one line');
            await capture(`daily-used-${theme}`);
        }
        nativeTheme.themeSource = 'dark';
        if (captureDir) await fs.writeFile(path.join(captureDir, 'polish-account-proof.json'), JSON.stringify({ ok: true,
            scope: 'Actual account-ui.js and native keyboard/DOM with an injected in-memory API. No account backend or billing integration.',
            checks: ['pairing-primary-focus', 'visual-and-tab-order', 'signed-in-next-action', 'failed-refresh-focus', 'preserve-deliberate-focus', 'escape-and-late-completion', 'logout-next-action', 'compact-membership-layout'] }, null, 2));
    } finally {
        endFocusEmulation(win);
        nativeTheme.themeSource = original.theme; await setSmokeViewport(win, ...original.size);
        await reload(); if (!original.visible) win.hide(); win.webContents.setBackgroundThrottling(original.throttled);
    }
}
