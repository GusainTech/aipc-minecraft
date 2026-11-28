import { setSmokeViewport } from './smoke-viewport.js';
import { checkTitleStrip } from './smoke-titlebar.js';
// Actual Electron/preload UI with synthetic worlds only; no launcher or game IO.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createAppUpdater } from './app-updater.js';
import { describeJoinFailure } from '../core/join-failure.js';
import { SUPPORTED_VERSIONS_TEXT, worldPlaySupport } from '../core/play-support.js';

export async function checkInviteUi(win, services, captureDir, nativeTheme) {
    const run = code => win.webContents.executeJavaScript(code);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const original = Object.fromEntries(['getHelperState', 'getStatus', 'listWorlds', 'invite', 'stop', 'getPlaySupport', 'updateAction', 'restartToUpdate', 'getUpdateState'].map(key => [key, services[key]]));
    const size = win.getSize(), theme = nativeTheme.themeSource, visible = win.isVisible(), throttled = win.webContents.getBackgroundThrottling();
    let phase = 'idle', worlds = [], finish, invites = 0;
    const world = { id: '127.0.0.1:25565', host: '127.0.0.1', motd: 'Our little world', source: 'session', versionStatus: 'ok', version: { name: '1.21.6', protocol: 771 } };
    world.playSupport = worldPlaySupport(world);
    const status = (value, detail) => { phase = value; services.emit('status-changed', { state: value, ...(detail ? { detail } : {}) }); };
    async function until(code) {
        for (let i = 0; i < 150; i++) { if (await run(code)) return; await pause(20); }
        const seen = await run(`[...['play-guide-title', 'play-guide-detail', 'play-error', 'game-connect', 'status'].map(id => {
            const e = document.getElementById(id); return id + '=' + JSON.stringify(e.textContent) + (e.hidden ? ' hidden' : '') + (e.disabled ? ' disabled' : ''); }),
            'dialog=' + document.getElementById('game-dialog').open].join('; ')`);
        throw new Error(`Invite UI did not settle: ${code} (seen: ${seen})`);
    }
    async function closeTarget() {
        const target = await run(`(() => {
            for (const animation of document.getAnimations()) if (animation instanceof CSSTransition) animation.finish();
            if (!document.getElementById('game-dialog').open) return null;
            const button = document.getElementById('game-close'), rect = button.getBoundingClientRect();
            const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
            return { x, y, hit: document.elementFromPoint(x, y)?.id };
        })()`);
        if (target) assert.equal(target.hit, 'game-close', 'The center of the game dialog close button receives the pointer');
        return target;
    }
    async function closeGameDialog() {
        const target = await closeTarget();
        assert.ok(target, 'The game dialog is open before its close button is pressed');
        const { x, y } = target;
        win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
        win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        await until("!document.getElementById('game-dialog').open");
    }
    async function capture(name) {
        const close = await closeTarget();
        if (!captureDir) return;
        assert.ok(path.isAbsolute(captureDir));
        if (close) win.webContents.sendInputEvent({ type: 'mouseMove', x: close.x, y: close.y });
        await run('document.fonts.ready.then(() => true)'); await pause(230);
        await run('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
        const layout = await run(`(() => {
            const ids = ['game-dialog', 'play-guide-title', 'play-guide-detail', 'game-connect', 'stop', 'play-missing', 'play-port-add', 'play-connection-help'];
            const boxes = Object.fromEntries(ids.map(id => { const e = document.getElementById(id), r = e.getBoundingClientRect(); return [id, {hidden: e.hidden, x:r.x, y:r.y, width:r.width, height:r.height}]; }));
            return {boxes, title:document.getElementById('play-guide-title').textContent, viewport:{width:innerWidth,height:innerHeight}, overflow:document.documentElement.scrollWidth > innerWidth};
        })()`);
        assert.equal(layout.overflow, false);
        if (/invite-0[2-5]-/.test(name)) assert.ok(layout.boxes['game-dialog'].height <= 240, 'Common invitation states stay compact');
        for (const [id, box] of Object.entries(layout.boxes)) {
            if (box.hidden) continue;
            assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= layout.viewport.width + 1 && box.y + box.height <= layout.viewport.height + 1, `${id} fits the viewport`);
        }
        await fs.mkdir(captureDir, { recursive: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
        await fs.writeFile(path.join(captureDir, `${name}.json`), JSON.stringify(layout, null, 2));
    }
    // Modpack stage 1 (owner, 2026-10-22): a modded world Aro cannot join says why (join-failure.js), Play
    // together does not invite it the same way again, and Try anyway stays. The answers are synthetic.
    async function checkModdedJoin() {
        const refused = (code, loader) => {
            const { title, detail, error } = describeJoinFailure({ code, loader, modded: true });
            return { ok: false, code, error, joinFailure: { code, title, detail, error } };
        };
        // As in the app, the session ends with the one-line reason as its status detail. That status and the
        // invite answer can reach the renderer in either order (seen in smoke), so both orders are run.
        let answer = refused('modded-client-required', 'neoforge'), statusFirst = true;
        services.invite = () => {
            invites++; status('starting');
            const reply = answer, first = statusFirst;
            return new Promise(resolve => setTimeout(() => {
                if (first) { status('error', reply.error); resolve(reply); } else { resolve(reply); setTimeout(() => status('error', reply.error), 30); }
            }, 40));
        };
        const shows = (failure) => `document.getElementById('play-guide-title').textContent === ${JSON.stringify(failure.title)}`
            + ` && document.getElementById('play-guide-detail').textContent === ${JSON.stringify(failure.detail)}`
            + " && document.getElementById('game-connect').textContent === 'Try anyway' && !document.getElementById('game-connect').disabled";
        nativeTheme.themeSource = 'dark'; await setSmokeViewport(win, 1080, 800);
        worlds = [world]; services.emit('worlds-changed', worlds);
        const before = invites;
        await run("document.getElementById('invite').click()");
        await until(shows(answer.joinFailure));
        assert.equal(invites, before + 1);
        assert.equal(await run("document.getElementById('play-error').hidden && document.getElementById('game-connect').className === 'secondary wide'"), true,
            'The reason is said once, and the retry is quiet');
        await capture('invite-09-modded-client-required-dark');
        await closeGameDialog();
        await run("document.getElementById('invite').click()");
        await until(`document.getElementById('game-dialog').open && ${shows(answer.joinFailure)}`);
        assert.equal(invites, before + 1, 'Play together never invites a world that failed this way again by itself');
        answer = refused('modded-data-unreadable', 'fabric'); statusFirst = false;
        nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 640, 580);
        await run("document.getElementById('game-connect').click()");
        await until(shows(answer.joinFailure));
        assert.equal(invites, before + 2, 'Try anyway invites once more');
        await pause(150);
        assert.equal(await run(`${shows(answer.joinFailure)} && document.getElementById('play-error').hidden`), true,
            'A session status that arrives after the answer keeps the reason');
        statusFirst = true;
        await capture('invite-10-modded-data-unreadable-light-compact');
        answer = refused('modded-server-refused', 'forge');
        nativeTheme.themeSource = 'dark'; await setSmokeViewport(win, 1080, 800);
        await run("document.getElementById('game-connect').click()");
        await until(shows(answer.joinFailure));
        await capture('invite-11-modded-server-refused-dark');
        worlds = [{ ...world, joinFailure: answer.joinFailure }, { ...world, id: '127.0.0.1:25566', motd: 'Vanilla world' }];
        services.emit('worlds-changed', worlds);
        await until(`document.querySelectorAll('#worlds .world-row').length === 2 && document.querySelector('#worlds .world-row small')?.textContent === ${JSON.stringify(answer.joinFailure.title)}`);
        await capture('invite-12-modded-picker-dark');
        await closeGameDialog();
        status('stopped'); worlds = []; services.emit('worlds-changed', worlds);
    }
    // #249: a server on this PC that checks Minecraft accounts or keeps a whitelist turns Aro away every
    // time. Before, the app answered with the generic text (invite-13); now it says why and what works.
    async function checkServerRefusals() {
        const server = { ...world, id: '127.0.0.1:25570', motd: 'A Minecraft Server', source: 'manual', version: { name: '26.3', protocol: 777 } };
        server.playSupport = worldPlaySupport(server);
        const refused = (code) => { const copy = describeJoinFailure({ code }); return { ok: false, code, error: copy.error, joinFailure: { ...copy } }; };
        let answer = { ok: false, error: 'Could not start Aro. Keep the world open and try again.' };
        services.invite = () => {
            invites++; status('starting');
            const reply = answer;
            return new Promise(resolve => setTimeout(() => { status('error', reply.error); resolve(reply); }, 40));
        };
        const shows = (failure) => `document.getElementById('play-guide-title').textContent === ${JSON.stringify(failure.title)}`
            + ` && document.getElementById('play-guide-detail').textContent === ${JSON.stringify(failure.detail)}`
            + " && document.getElementById('play-error').hidden && document.getElementById('game-connect').textContent === 'Try anyway'";
        nativeTheme.themeSource = 'dark'; await setSmokeViewport(win, 1080, 800);
        worlds = [server]; services.emit('worlds-changed', worlds);
        await run("document.getElementById('invite').click()");
        await until("document.getElementById('play-error').textContent.includes('Keep the world open') && !document.getElementById('game-connect').disabled");
        await capture('invite-13-server-refusal-before-dark');
        answer = refused('online-mode');
        await run("document.getElementById('game-connect').click()");
        await until(shows(answer.joinFailure));
        await capture('invite-14-online-mode-dark');
        answer = refused('not-whitelisted');
        nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 640, 580);
        await run("document.getElementById('game-connect').click()");
        await until(shows(answer.joinFailure));
        await capture('invite-15-not-whitelisted-light-compact');
        const before = invites;
        await closeGameDialog();
        await run("document.getElementById('invite').click()");
        await until(`document.getElementById('game-dialog').open && ${shows(answer.joinFailure)}`);
        assert.equal(invites, before, 'Play together never invites a world that refused Aro this way again by itself');
        await closeGameDialog();
        status('stopped'); worlds = []; services.emit('worlds-changed', worlds);
    }
    // The game refusal and download events are synthetic; the updater policy, IPC and renderer are real.
    async function checkRequiredUpdate() {
        const updater = new EventEmitter(), actions = [];
        updater.checkForUpdates = () => { updater.emit('checking-for-update'); return Promise.resolve(null); };
        updater.install = (silent, forceRun) => { actions.push(['install', silent, forceRun]); return true; };
        const updates = createAppUpdater({ updater, timers: { setTimeout: () => null, clearTimeout: () => {} } });
        const forward = value => services.emit('update-state', { ...value, current: '0.4.0' });
        updates.on('state', forward);
        services.getUpdateState = () => ({ ...updates.getState(), current: '0.4.0' });
        services.updateAction = async action => { actions.push(action); if (action === 'retry') await updates.check(); return { ok: true }; };
        services.restartToUpdate = () => updates.restartToUpdate();
        try {
            services.invite = async () => {
                invites++; status('starting');
                await updates.requireUpdate();
                updater.emit('update-available', { version: '0.4.1' });
                updater.emit('download-progress', { percent: 37 });
                status('error', 'Update Aro to keep playing.');
                return { ok: false, error: 'Update Aro to keep playing.' };
            };
            nativeTheme.themeSource = 'dark'; await setSmokeViewport(win, 1080, 800);
            worlds = [world]; services.emit('worlds-changed', worlds);
            await run("document.getElementById('invite').click()");
            await until("document.getElementById('play-guide-detail').textContent === 'Downloading the update… 37%' && document.getElementById('game-connect').hidden");
            await capture('invite-update-01-downloading-dark');
            updater.emit('error', new Error('Synthetic interrupted download'));
            await until("document.getElementById('play-guide-action').textContent === 'Try downloading again'");
            nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 640, 580);
            await capture('invite-update-02-failed-light-compact');
            await run("document.getElementById('play-guide-alt').click()");
            await until("!document.getElementById('play-guide-action').disabled");
            await run("document.getElementById('play-guide-action').click()");
            await until("document.getElementById('play-guide-detail').textContent === 'Checking for the update…'");
            updater.emit('update-downloaded', { version: '0.4.1' });
            await until("document.getElementById('play-guide-action').textContent === 'Restart now'");
            await capture('invite-update-03-ready-light-compact');
            const before = invites;
            await closeGameDialog();
            await run("document.getElementById('invite').click()");
            await until("document.getElementById('game-dialog').open && document.getElementById('play-guide-action').textContent === 'Restart now'");
            assert.equal(invites, before, 'A downloaded update opens Restart now without connecting again');
            await run("document.getElementById('play-guide-action').click()");
            await until("document.getElementById('update-progress').open");
            assert.deepEqual(actions, ['download', 'retry', ['install', false, true]], 'The guide uses the existing updater and visible installer flow');
        } finally {
            updates.dispose();
            await run("document.getElementById('game-dialog').close()");
            services.emit('update-state', { state: 'error', current: '0.4.0' });
            services.emit('update-state', original.getUpdateState());
            status('stopped'); worlds = []; services.emit('worlds-changed', worlds);
        }
    }
    try {
        win.webContents.setBackgroundThrottling(false); win.showInactive();
        services.getHelperState = () => ({ state: 'ready', detail: 'Synthetic Helper is ready.' });
        services.getStatus = () => ({ state: phase, logs: [] });
        services.getPlaySupport = () => ({ mode: 'cloud', serviceConfigured: true, versions: SUPPORTED_VERSIONS_TEXT });
        services.listWorlds = () => worlds;
        services.invite = () => { invites++; status('starting'); return new Promise(resolve => { finish = resolve; }); };
        services.stop = () => { status('stopped'); return Promise.resolve({ ok: true }); };
        await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        await until("!document.getElementById('invite').disabled");
        nativeTheme.themeSource = 'dark'; await setSmokeViewport(win, 1080, 800);
        await run("document.getElementById('invite').focus(); document.getElementById('invite').click()");
        await until("document.getElementById('play-guide-title').textContent === 'Open a Minecraft world'");
        // No world yet (owner 2026-11-24): one line says Aro finds the world, and World not showing? shows its two steps,
        // Open to LAN and the port, unfolded, with Add world in view without scrolling the dialog.
        assert.deepEqual(await run(`[document.getElementById('play-guide-detail').textContent, document.getElementById('play-missing').hidden, Boolean(document.getElementById('play-steps')),
            document.getElementById('play-lan'), document.getElementById('play-restart-note').hidden]`),
        ['Enter a world in Minecraft. Aro finds it by itself.', false, false, null, false], 'World not showing? shows its steps; no Find Open to LAN worlds button');
        const portInView = () => run(`(() => { const dialog = document.getElementById('game-dialog').getBoundingClientRect(), add = document.getElementById('play-port-add').getBoundingClientRect();
            return add.top >= dialog.top && add.bottom <= dialog.bottom; })()`);
        assert.equal(await portInView(), true, 'Add world shows without scrolling the dialog');
        assert.equal(invites, 0);
        await checkTitleStrip(run, 'No world yet: World not showing? steps');
        await capture('invite-01-open-minecraft-dark');
        worlds = [world]; services.emit('worlds-changed', worlds);
        await until("document.getElementById('play-guide-title').textContent === 'Your world is ready'");
        assert.equal(invites, 0, 'Discovering a world never invites automatically');
        // The dialog's button is Play with <name> (owner 2026-11-24), and with the friend relay Play with friends under it.
        assert.equal(await run("document.getElementById('game-connect').textContent"), 'Play with Aro');
        services.emit('helper-state', { state: 'ready', detail: 'Synthetic Helper is ready.', friendShare: true, relayWorlds: [{ id: world.id, pid: 4100, startedAt: '2026-11-24T00:00:00.000Z' }] });
        await until("!document.getElementById('play-relay').hidden && document.getElementById('play-relay').textContent === 'Play with friends'");
        await checkTitleStrip(run, 'A world ready: Play with Aro and Play with friends');
        await capture('invite-02-world-ready-dark');
        services.emit('helper-state', services.getHelperState());
        await until("document.getElementById('play-relay').hidden");
        await run("document.getElementById('game-connect').focus(); document.getElementById('game-connect').click()");
        await until("document.getElementById('play-label').textContent === 'View progress'");
        assert.equal(await run("document.activeElement.id"), 'stop', 'Invite focus moves to the visible Cancel action');
        services.emit('invite-progress', { phase: 'connecting' });
        await until("document.getElementById('status').textContent === 'Connecting Aro…'");
        assert.equal(await run("document.getElementById('play-guide-detail').hidden && document.getElementById('worlds').hidden"), true, 'Progress has no redundant explanation or picker');
        assert.equal(await run("!document.getElementById('play-progress').hidden"), true, 'The progress bar shows while Aro gets ready (F-invite-progress)');
        await capture('invite-03-preparing-dark');
        await closeGameDialog();
        await run("document.getElementById('invite').click()");
        assert.equal(invites, 1, 'Reopening progress never submits a second invitation');
        services.emit('invite-progress', { phase: 'joining' });
        await until("document.getElementById('play-guide-title').textContent === 'Aro is joining…'");
        services.emit('invite-progress', { phase: 'joining', step: 'configured' });
        await until("Number(getComputedStyle(document.getElementById('play-progress-fill')).transform.split(',')[0].replace('matrix(', '')) >= 0.72");
        await capture('invite-04-joining-dark');
        status('in-game'); finish({ ok: true });
        await until("!document.getElementById('game-dialog').open && !document.getElementById('game-strip').hidden");
        await capture('invite-05-connected-dark');
        services.emit('status-changed', { state: 'in-game', reconnecting: true });
        await until("document.getElementById('play-state-label').textContent === 'Reconnecting…'");
        assert.equal(await run("!document.getElementById('leave-game').disabled && !document.getElementById('game-strip').hidden"), true);
        await capture('invite-05-reconnecting-dark');
        status('in-game');
        await until("document.getElementById('play-state-label').textContent === 'In Minecraft'");
        // Leaving is the small button under the Watch card now; Play together's place is a status while Aro is in the world.
        await run("document.getElementById('leave-game').click()");
        await until("document.getElementById('play-label').textContent === 'Play together'");
        await run("document.getElementById('invite').click()");
        await until("document.getElementById('play-label').textContent === 'View progress'");
        status('error'); finish({ ok: false, error: 'Couldn’t reach Minecraft. Keep your world open and try again.' });
        await until("document.getElementById('play-error').textContent.includes('Couldn’t reach') && !document.getElementById('game-connect').disabled");
        nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 640, 580);
        await capture('invite-06-retry-light-compact');
        await closeGameDialog();
        await run("document.getElementById('game-dialog').showModal()");
        await run("document.getElementById('game-connect').click()");
        await until("document.getElementById('play-label').textContent === 'View progress'");
        await run("document.getElementById('stop').click()");
        finish({ ok: false, error: 'Late cancelled request' });
        await until("document.getElementById('play-guide-title').textContent === 'Invite cancelled'");
        assert.equal(await run("document.getElementById('play-error').hidden"), true);
        assert.equal(await run("document.getElementById('game-dialog').contains(document.activeElement) && !document.activeElement.hidden && !document.activeElement.disabled"), true, 'Cancellation keeps focus on a visible dialog action');
        await closeGameDialog();
        worlds = []; services.emit('worlds-changed', worlds);
        await run("document.getElementById('invite').focus(); document.getElementById('invite').click()");
        await until("!document.getElementById('play-missing').hidden");
        assert.equal(await run("document.getElementById('play-restart-note').textContent"), 'Or save your world and restart Minecraft once, then enter it again.');
        await checkTitleStrip(run, 'No world yet at 640x580: World not showing? steps');
        await capture('invite-07-open-minecraft-light-compact');
        // The port field at the bottom of the compact dialog: scrolled to, it and Connection help are reachable.
        await run("document.getElementById('play-connection-help').scrollIntoView({ block: 'nearest' }); true");
        assert.equal(await portInView(), true, 'Add world shows in the compact dialog');
        await capture('invite-08-world-not-showing-light-compact');
        await run("document.getElementById('play-connection-help').click()");
        await until("document.getElementById('settings-dialog').open && document.getElementById('game-diagnostics').open && document.activeElement.id === 'helper-state'");
        await run("document.getElementById('settings-close').click(); document.getElementById('invite').focus(); document.getElementById('invite').click()");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await until("!document.getElementById('game-dialog').open && document.activeElement.id === 'invite'");
        await checkModdedJoin();
        await checkServerRefusals();
        await checkRequiredUpdate();
        if (captureDir) await fs.writeFile(path.join(captureDir, 'invite-proof.json'), JSON.stringify({ ok: true, synthetic: true, checks: ['game-before-and-after-invite', 'discovery-never-auto-joins', 'one-click-ready-world', 'real-progress-events', 'close-and-reopen-without-duplicate', 'success-and-chat-focus', 'world-reconnect-and-leave', 'inline-error-retry', 'cancel-ignores-late-result', 'escape-restores-focus', 'dark-light-compact-layout', 'modded-join-reason-and-try-anyway', 'server-refusal-reason'] }, null, 2));
    } finally {
        Object.assign(services, original); nativeTheme.themeSource = theme; await setSmokeViewport(win, ...size);
        if (!visible) win.hide(); win.webContents.setBackgroundThrottling(throttled);
    }
}
