import { setSmokeViewport } from './smoke-viewport.js';
// The invite-only free beta in the real renderer (owner decisions 2026-10-22 and 2026-11-02): an account on the
// waitlist waits on the first-run window's waitlist screen with Join us on Discord, an approval found while the app
// runs lets it in, and once in, Invite under Play together and its window. Synthetic account results only;
// nothing reaches the account service, Discord is not opened and no world is joined.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describeLimit } from '../core/limit-guidance.js';
import { worldPlaySupport } from '../core/play-support.js';
import { checkTitleStrip } from './smoke-titlebar.js';

export async function checkInviteCodeUi(win, services, captureDir, nativeTheme) {
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (code, tries = 150) => {
        for (let i = 0; i < tries; i++) { if (await run(code)) return; await new Promise((resolve) => setTimeout(resolve, 20)); }
        throw new Error(`Waitlist UI did not settle: ${code}`);
    };
    const capture = async (name) => {
        if (!captureDir) return;
        await run('document.fonts.ready.then(() => true)');
        await new Promise((resolve) => setTimeout(resolve, 400));
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    };
    const original = { invite: services.invite, getAccount: services.getAccount, listWorlds: services.listWorlds, openDiscord: services.openDiscord,
        theme: nativeTheme.themeSource, size: win.getSize() };
    const world = { id: '127.0.0.1:25565', host: '127.0.0.1', motd: 'Our little world', versionStatus: 'ok', version: { name: '1.21.6', protocol: 771 } };
    world.playSupport = worldPlaySupport(world);
    let invited = false, discordOpened = 0, invite = { url: 'https://heyaro.app/i/ABCD-EFGH-JKMN', code: 'ABCD-EFGH-JKMN', seats: 3, used: 0, left: 3, paused: false };
    const account = () => ({ enabled: true, signedIn: true, email: 'player@example.test', plan: invited ? 'Free beta' : 'No plan',
        status: invited ? 'free_trial' : 'none', allowed: invited, usage: { usedSeconds: 0, includedSeconds: 0 }, testMode: true, unlimitedTrial: invited,
        periodEnd: null, billingAvailable: false, inviteRequired: !invited, queued: false, settings: null,
        invite: invited ? invite : null });
    const limit = describeLimit({ code: 'subscription_required' }, { account: account() });
    services.invite = () => Promise.resolve({ ok: false, error: limit.detail, limit });
    services.listWorlds = () => [world];
    services.getAccount = () => Promise.resolve({ ok: true, account: account(), pending: false, confirmation: null });
    services.openDiscord = () => { discordOpened++; return Promise.resolve({ ok: true }); };
    try {
        win.showInactive(); await setSmokeViewport(win, 1080, 800); nativeTheme.themeSource = 'light';
        // Smoke has no account service, so the window remembered "unavailable" from its first read;
        // reload it so it reads the synthetic account.
        await new Promise((resolve) => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        // An account on the waitlist waits on the first-run window's waitlist screen (owner 2026-11-02), over the app.
        await until("document.getElementById('age-confirm').open && !document.getElementById('first-run-waitlist').hidden && document.getElementById('account-summary').textContent === 'player@example.test'");
        assert.deepEqual(await run("[document.getElementById('first-run-waitlist-heading').textContent, document.getElementById('first-run-waitlist-text').textContent]"),
            ['You’re on the list', 'We’ll email you when it’s your turn.']);
        await capture('25-waitlist-screen');
        await run("document.getElementById('first-run-waitlist-discord').click()");
        for (let i = 0; i < 150 && !discordOpened; i++) await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(discordOpened, 1, 'Join us on Discord opens the community');
        // An admin approves the account while the app runs: the next read lets it in and the screen goes.
        invited = true;
        await run('window.CompanionAccount.refresh()');
        await until("!document.getElementById('age-confirm').open && !document.getElementById('message-input').disabled");
        await run("document.getElementById('account-open').click()");
        await until("document.getElementById('account-dialog').open && document.getElementById('account-invite').hidden && !document.getElementById('account-invite-done').hidden");
        assert.deepEqual(await run("[document.getElementById('account-plan-name').textContent, document.getElementById('account-plan-status').textContent]"), ['Free beta', '']);
        assert.equal(await run("document.getElementById('invite-friends-open').hidden"), false, 'once in, the account has its own link');
        assert.equal(await run("document.querySelector('#account-dialog #friends-url')"), null, 'Invite is not inside the account window');
        await capture('25b-account-invite-done');
        await run("document.getElementById('account-close').click()");
        await until("!document.getElementById('account-dialog').open");
        services.emit('worlds-changed', [world]);
        // The game dialog (Play together opens it) offers the invite.
        await run("document.getElementById('game-dialog').showModal(); true");
        await until("document.getElementById('game-dialog').open");
        assert.notEqual(await run("document.getElementById('play-guide-title').textContent"), 'You’re on the list');
        await run("document.getElementById('game-close').click()");
        await until("!document.getElementById('game-dialog').open");
        // Refer a friend under Play together opens its own window (owner 2026-11-24: one phrase for the sign-up link).
        assert.equal(await run("document.getElementById('invite-friends-open').textContent.trim()"), 'Refer a friend');
        await checkTitleStrip(run, 'Refer a friend under Play together');
        await capture('25c-invite-friends-button');
        const sidebar = "['aro-view-open', 'aro-view-preview', 'invite-friends-open'].map(id => document.getElementById(id).getClientRects().length > 0)";
        assert.deepEqual(await run(sidebar), [true, true, true], 'The Watch card, preview and referral are visible before How to play');
        await run("document.getElementById('settings-open').click(); document.getElementById('onboarding-open').click()");
        await until("!document.getElementById('start-guide').hidden && !document.getElementById('settings-dialog').open");
        assert.deepEqual(await run(sidebar), [true, true, true], 'How to play keeps the Watch card, preview and referral visible');
        await capture('25c2-how-to-play-sidebar');
        await run("document.getElementById('start-hide').click()");
        await run("document.getElementById('invite-friends-open').click()");
        await until("document.getElementById('friends-dialog').open && document.activeElement === document.getElementById('friends-copy')");
        assert.deepEqual(await run("[document.getElementById('friends-heading').textContent, document.querySelectorAll('#friends-bar span').length, document.querySelectorAll('#friends-bar .taken').length, document.getElementById('friends-seats').textContent]"),
            ['Refer a friend', 3, 0, '3 left']);
        // Finish the opening transition before comparing the dialog's shape across copying.
        await checkTitleStrip(run, 'Refer a friend');
        // Copied shows on the button and the window keeps its shape. A stand-in copy: smoke never writes the real clipboard.
        const before = await run("document.getElementById('friends-dialog').getBoundingClientRect().height");
        assert.equal(await run("document.getElementById('friends-url').value"), 'heyaro.app/i/ABCD-EFGH-JKMN');
        await run("document.execCommand = () => { window.copiedLink = document.getElementById('friends-url').value; return true; }; document.getElementById('friends-copy').click()");
        await until("document.getElementById('friends-copy').textContent === 'Copied' && document.getElementById('friends-status').hidden");
        assert.equal(await run('window.copiedLink'), invite.url, 'Copy takes the whole address');
        assert.equal(await run("document.getElementById('friends-url').value"), 'heyaro.app/i/ABCD-EFGH-JKMN');
        assert.equal(await run("document.getElementById('friends-dialog').getBoundingClientRect().height"), before, 'copying does not move the window');
        await capture('25d-invite-friends');
        await until("document.getElementById('friends-copy').textContent === 'Copy'", 200);
        // One seat taken, then none open: the link goes, because it would lead nowhere.
        invite = { ...invite, used: 1, left: 2 };
        await run('window.CompanionAccount.refresh()');
        await until("document.querySelectorAll('#friends-bar .taken').length === 1 && document.getElementById('friends-seats').textContent === '2 left'");
        await capture('25e-invite-friends-one-taken');
        invite = { ...invite, used: 3, left: 0 };
        await run('window.CompanionAccount.refresh()');
        await until("document.getElementById('friends-seats').textContent === 'All seats are taken.' && document.getElementById('friends-link').hidden");
        await capture('25f-invite-friends-full');
        await run("document.getElementById('friends-close').click()");
        await until("!document.getElementById('friends-dialog').open");
    } finally {
        Object.assign(services, { invite: original.invite, getAccount: original.getAccount, listWorlds: original.listWorlds, openDiscord: original.openDiscord });
        nativeTheme.themeSource = original.theme; await setSmokeViewport(win, ...original.size);
    }
}
