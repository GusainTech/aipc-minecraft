// Play with friends through e4mc (F-discovery-friend-share) in the real window, preload and IPC with synthetic
// helper states only: no Helper, sessions folder, game or clipboard is touched. With --capture-dir it saves each state.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setSmokeViewport } from './smoke-viewport.js';
import { SUPPORTED_VERSIONS_TEXT, worldPlaySupport } from '../core/play-support.js';

const STARTED_AT = '2026-11-11T09:33:10.123Z';
const ADDRESS = 'small-pep.jp.e4mc.link';

export async function checkFriendShareUi(win, services, captureDir, nativeTheme) {
    const run = code => win.webContents.executeJavaScript(code);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const original = Object.fromEntries(['getHelperState', 'getStatus', 'listWorlds', 'getPlaySupport', 'startFriendShare', 'stopFriendShare'].map(key => [key, services[key]]));
    const size = win.getSize(), minimum = win.getMinimumSize(), theme = nativeTheme.themeSource, visible = win.isVisible(), throttled = win.webContents.getBackgroundThrottling();
    const calls = [];
    let helper = { state: 'ready', detail: 'Synthetic Helper is ready.' }, worlds = [];
    const world = { id: '127.0.0.1:54223', host: '127.0.0.1', port: 54223, motd: 'Friends world', source: 'session', versionStatus: 'ok', version: { name: '1.21.6', protocol: 771 } };
    world.playSupport = worldPlaySupport(world);
    const refusal = (extra = {}) => ({ reason: 'tunnel-mod', mods: ['e4mc'], world: 'Friends world', pid: 4100, startedAt: STARTED_AT, mcVersion: '1.21.6', shareRequested: false, ...extra });
    const share = (extra = {}) => ({ pid: 4100, startedAt: STARTED_AT, world: 'Friends world', mcVersion: '1.21.6', via: 'e4mc', state: 'live', address: ADDRESS, ...extra });
    const setHelper = (value) => {
        helper = { state: 'ready', detail: 'Synthetic Helper is ready.', friendShare: true, ...value };
        services.emit('worlds-changed', worlds);
        services.emit('helper-state', helper);
    };
    async function until(code, label = code) {
        for (let i = 0; i < 150; i++) { if (await run(code)) return; await pause(20); }
        const seen = await run(`['play-guide-title', 'play-guide-action', 'play-guide-alt', 'play-share-title', 'play-share-address'].map(id => {
            const e = document.getElementById(id); return id + '=' + JSON.stringify(e.textContent) + (e.hidden ? ' hidden' : ''); }).join('; ')`);
        throw new Error(`Friend share UI did not settle: ${label} (seen: ${seen})`);
    }
    async function capture(name) {
        const layout = await run(`(() => {
            for (const animation of document.getAnimations()) if (animation instanceof CSSTransition) animation.finish();
            const ids = ['game-dialog', 'play-guide', 'play-share', 'play-share-link', 'play-share-copy', 'play-share-stop', 'play-share-again', 'play-guide-action', 'play-guide-alt', 'play-relay'];
            const boxes = Object.fromEntries(ids.map(id => { const e = document.getElementById(id), r = e.getBoundingClientRect(); return [id, { hidden: e.hidden || r.width === 0, x: r.x, y: r.y, width: r.width, height: r.height }]; }));
            return { boxes, viewport: { width: innerWidth, height: innerHeight }, overflow: document.documentElement.scrollWidth > innerWidth };
        })()`);
        assert.equal(layout.overflow, false, `${name}: no sideways scroll`);
        for (const [id, box] of Object.entries(layout.boxes)) {
            if (box.hidden) continue;
            assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= layout.viewport.width + 1 && box.y + box.height <= layout.viewport.height + 1, `${name}: ${id} fits the viewport`);
        }
        if (!captureDir) return;
        assert.ok(path.isAbsolute(captureDir));
        await run('document.fonts.ready.then(() => true)'); await pause(230);
        await run('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
        await fs.mkdir(captureDir, { recursive: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
        await fs.writeFile(path.join(captureDir, `${name}.json`), JSON.stringify(layout, null, 2));
    }
    const text = id => run(`document.getElementById(${JSON.stringify(id)}).hidden ? null : document.getElementById(${JSON.stringify(id)}).textContent`);
    try {
        // Native minimum bounds at 125% DPI can clamp a requested 640px CSS viewport to 642px. Relax only this
        // synthetic window's minimum while calibrating the exact intended viewport; restore it in finally.
        win.setMinimumSize(600, 540);
        win.webContents.setBackgroundThrottling(false); win.showInactive();
        services.getHelperState = () => helper;
        services.getStatus = () => ({ state: 'idle', logs: [] });
        services.getPlaySupport = () => ({ mode: 'cloud', serviceConfigured: true, versions: SUPPORTED_VERSIONS_TEXT });
        services.listWorlds = () => worlds;
        services.startFriendShare = (target) => { calls.push(['start', target]); return Promise.resolve({ ok: true }); };
        services.stopFriendShare = (target) => { calls.push(['stop', target]); return Promise.resolve({ ok: true }); };
        await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        await until("!document.getElementById('invite').disabled", 'the window is ready');
        nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 960, 720);
        await run("document.getElementById('invite').click()");
        await until("document.getElementById('game-dialog').open");

        // Off: the e4mc refusal keeps today's guide.
        services.emit('helper-state', { state: 'ready', detail: 'Synthetic Helper is ready.', refusal: refusal() });
        await until("document.getElementById('play-guide-title').textContent === 'Turn off e4mc sharing first'");
        assert.equal(await text('play-share'), null, 'no share card while friend share is off');

        // On: the choice, then Just me shows the same guide.
        setHelper({ refusal: refusal() });
        await until("document.getElementById('play-guide-title').textContent === 'Play with friends?'");
        assert.deepEqual([await text('play-guide-detail'), await text('play-guide-action'), await text('play-guide-alt')], [null, 'Play with friends', 'Just me']);
        await capture('friend-share-01-choice-light');
        nativeTheme.themeSource = 'dark';
        await pause(50);
        await capture('friend-share-02-choice-dark');
        await run("document.getElementById('play-guide-alt').click()");
        await until("document.getElementById('play-guide-title').textContent === 'Turn off e4mc sharing first'");
        await capture('friend-share-03-just-me-dark');

        // The next world asks again; Play with friends sends its pid and startedAt.
        setHelper({ refusal: refusal({ startedAt: '2026-11-11T09:40:00Z' }) });
        await until("document.getElementById('play-guide-title').textContent === 'Play with friends?'");
        await run("document.getElementById('play-guide-action').click()");
        await until("document.getElementById('play-guide-action').disabled === false");
        assert.deepEqual(calls.splice(0), [['start', { pid: 4100, startedAt: '2026-11-11T09:40:00Z' }]]);
        nativeTheme.themeSource = 'light';
        setHelper({ refusal: refusal({ startedAt: '2026-11-11T09:40:00Z', shareRequested: true }) });
        await until("document.getElementById('play-share-title').textContent === 'Opening to friends…' && !document.getElementById('play-share').hidden");
        await capture('friend-share-04-opening-light');

        // The Helper opened the world to friends: the world is listed and the card shows the address.
        worlds = [world]; services.emit('worlds-changed', worlds);
        setHelper({ share: share() });
        await until(`document.getElementById('play-share-title').textContent === 'Friends can join' && document.getElementById('play-share-address').textContent === ${JSON.stringify(ADDRESS)}`);
        assert.equal(await text('play-guide-title'), 'Your world is ready');
        await capture('friend-share-05-live-light');
        // A stand-in copy: smoke never writes the real clipboard.
        await run("document.execCommand = () => { window.copiedShare = document.getElementById('play-share-text').value; return true; }; document.getElementById('play-share-copy').click()");
        await until("document.getElementById('play-share-copy').textContent === 'Copied'");
        assert.equal(await run('window.copiedShare'), `Join my Minecraft 1.21.6 world: Multiplayer > Direct Connection > ${ADDRESS}`);
        await capture('friend-share-06-copied-light');
        nativeTheme.themeSource = 'dark';
        await pause(50);
        await capture('friend-share-07-copied-dark');
        setHelper({ share: share({ state: 'unhealthy' }) });
        await until("document.getElementById('play-share-title').textContent === 'Friend connection is unstable'");
        await capture('friend-share-08-unstable-dark');
        await run("document.getElementById('play-share-stop').click()");
        await until("!document.getElementById('play-share-stop').disabled");
        assert.deepEqual(calls.splice(0), [['stop', { pid: 4100, startedAt: STARTED_AT }]]);
        setHelper({ share: share({ state: 'stopped', address: null }) });
        await until("document.getElementById('play-share-title').textContent === 'Sharing stopped' && !document.getElementById('play-share-again').hidden");
        await capture('friend-share-09-stopped-dark');
        nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 640, 580);
        await capture('friend-share-10-stopped-light-compact');
        await run("document.getElementById('play-share-again').click()");
        await until("!document.getElementById('play-share-again').disabled");
        assert.deepEqual(calls.splice(0), [['start', { pid: 4100, startedAt: STARTED_AT }]]);
        setHelper({ share: share() });
        await until("document.getElementById('play-share-title').textContent === 'Friends can join'");
        await capture('friend-share-11-live-light-compact');

        // The mod-free relay uses the same card and sends its explicit route through the real preload/IPC.
        const relayWorlds = [{ id: world.id, pid: 4100, startedAt: STARTED_AT }];
        setHelper({ relayWorlds });
        await until("!document.getElementById('play-relay').hidden && document.getElementById('play-share').hidden");
        await capture('friend-relay-01-ready-light');
        await run("document.getElementById('play-relay').click()");
        await until("!document.getElementById('play-relay').disabled");
        assert.deepEqual(calls.splice(0), [['start', { pid: 4100, startedAt: STARTED_AT, via: 'relay' }]]);
        setHelper({ relayWorlds, share: share({ via: 'relay', state: 'starting', address: null }) });
        await until("document.getElementById('play-share-title').textContent === 'Opening to friends…'");
        setHelper({ relayWorlds, share: share({ via: 'relay', address: 'k3m9qa.play.example' }) });
        await until("document.getElementById('play-share-address').textContent === 'k3m9qa.play.example'");
        await capture('friend-relay-02-live-light');
        nativeTheme.themeSource = 'dark'; await pause(50);
        await capture('friend-relay-03-live-dark');
        await run("document.getElementById('play-share-stop').click()");
        await until("!document.getElementById('play-share-stop').disabled");
        assert.deepEqual(calls.splice(0), [['stop', { pid: 4100, startedAt: STARTED_AT, via: 'relay' }]]);
        setHelper({ relayWorlds, share: share({ via: 'relay', state: 'stopped', address: null }) });
        await until("document.getElementById('play-share-title').textContent === 'Sharing stopped'");
        await capture('friend-relay-04-stopped-dark');
        await run("document.getElementById('play-share-again').click()");
        await until("!document.getElementById('play-share-again').disabled");
        assert.deepEqual(calls.splice(0), [['start', { pid: 4100, startedAt: STARTED_AT, via: 'relay' }]]);
        if (captureDir) await fs.writeFile(path.join(captureDir, 'friend-share-proof.json'), JSON.stringify({ ok: true, synthetic: true,
            checks: ['off-keeps-guide', 'choice', 'just-me', 'next-world-asks-again', 'start-sends-pid-and-startedAt', 'opening', 'live-address', 'copy-line', 'unstable', 'stop', 'stopped-share-again', 'compact', 'relay-start-via-ipc', 'relay-live-light-dark', 'relay-stop-and-restart'] }, null, 2));
        return true;
    } finally {
        await run("document.getElementById('game-dialog').close()").catch(() => {});
        Object.assign(services, original);
        services.emit('helper-state', original.getHelperState());
        services.emit('worlds-changed', original.listWorlds());
        nativeTheme.themeSource = theme; await setSmokeViewport(win, ...size); win.setMinimumSize(...minimum);
        if (!visible) win.hide(); win.webContents.setBackgroundThrottling(throttled);
    }
}
