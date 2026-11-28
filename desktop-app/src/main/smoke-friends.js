// The Friends tab (F-friends-tab) in the real window, preload and IPC with a made-up tab state only: no server, save
// folder, game or clipboard is touched. With --capture-dir it saves each state (light and dark) for the owner's review.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { setSmokeViewport } from './smoke-viewport.js';
import { GUEST_REFUSALS } from './friends-service.js';

// A small block-like PNG for a made-up world icon (8 x 8, two colors in a checker of 2 x 2 cells).
function blockPng([r1, g1, b1], [r2, g2, b2]) {
    const size = 8;
    const rows = [];
    for (let y = 0; y < size; y++) {
        const row = [0];
        for (let x = 0; x < size; x++) row.push(...((Math.floor(x / 2) + Math.floor(y / 2)) % 2 ? [r1, g1, b1] : [r2, g2, b2]));
        rows.push(Buffer.from(row));
    }
    const chunk = (type, data) => {
        const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
    return `data:image/png;base64,${png.toString('base64')}`;
}

const ref = (n) => `fr_${String(n).repeat(24).slice(0, 24)}`;
const LOOK = (body, ring, eyes, headset) => ({ body, ring, eyes, headset });

export async function checkFriendsTabUi(win, services, captureDir, nativeTheme) {
    const run = code => win.webContents.executeJavaScript(code);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const original = Object.fromEntries(['getFriendsTab', 'openWorldToFriends', 'friendsAction', 'bringAro', 'stopFriendShare', 'joinFriendWorld'].map(key => [key, services[key]]));
    const size = win.getSize(), minimum = win.getMinimumSize(), theme = nativeTheme.themeSource, visible = win.isVisible(), throttled = win.webContents.getBackgroundThrottling();
    const calls = [];
    const worlds = [
        { id: `sw_${'a'.repeat(24)}`, name: 'Sky Island', version: '1.21.11', lastPlayed: 5, icon: blockPng([92, 140, 199], [214, 228, 240]), open: true },
        { id: `sw_${'b'.repeat(24)}`, name: 'Homestead', version: '1.21.11', lastPlayed: 4, icon: blockPng([106, 154, 75], [63, 107, 46]), open: false },
        { id: `sw_${'c'.repeat(24)}`, name: 'Creative build test with a very long world name', version: '1.21.1', lastPlayed: 3, icon: blockPng([176, 122, 90], [122, 76, 52]), open: false },
        { id: `sw_${'d'.repeat(24)}`, name: 'Hardcore', version: '1.20.1', lastPlayed: 2, icon: null, open: false },
        { id: `sw_${'e'.repeat(24)}`, name: 'Mining', version: '26.1.2', lastPlayed: 1, icon: blockPng([120, 120, 120], [80, 80, 80]), open: false },
        { id: `sw_${'f'.repeat(24)}`, name: 'Old map', version: '1.20.4', lastPlayed: 0, icon: null, open: false },
        { id: `sw_${'0'.repeat(24)}`, name: 'Flat', version: '1.21.11', lastPlayed: 0, icon: null, open: false }
    ];
    const friends = [
        { ref: ref(2), nickname: 'Serious', appearance: LOOK('pink', 'red', 'black', 'red'), status: 'sharing',
            sharing: { address: 'k7m2qx.play.heyaro.app', version: '1.21.11', protocol: 774 } },
        { ref: ref(3), nickname: 'mephisto', appearance: LOOK('mint', 'blue', 'black', 'blue'), status: 'online', sharing: null },
        { ref: ref(4), nickname: 'inyoung', appearance: null, status: 'invited', sharing: null },
        { ref: ref(5), nickname: 'xX_DiamondSlayer_Xx', appearance: LOOK('purple', 'yellow', 'black', 'yellow'), status: 'offline', sharing: null }
    ];
    const view = (extra = {}) => ({
        me: { ref: ref(1), nickname: 'jsfood' },
        friends,
        requests: { incoming: [{ ref: ref(6), nickname: 'CreeperHugger2009', appearance: null, at: 1 }], outgoing: [] },
        invites: {
            incoming: [{ id: '0123456789abcdef', ref: ref(2), nickname: 'Serious', appearance: friends[0].appearance, world: 'Mesa Base', version: '1.21.11',
                address: 'k7m2qx.play.heyaro.app', at: 1, expires: 2 }],
            outgoing: [{ id: 'fedcba9876543210', ref: ref(4), nickname: 'inyoung', appearance: null, world: 'Sky Island', version: '1.21.11',
                address: 'p4bq9z.play.heyaro.app', at: 1, expires: 2 }]
        },
        ...extra
    });
    const open = { worldId: worlds[0].id, pid: 4100, startedAt: '2026-11-14T09:00:00.000Z', name: 'Sky Island', version: '1.21.11',
        share: { state: 'live', address: 'p4bq9z.play.heyaro.app', page: 'https://heyaro.app/p/p4bq9z' } };
    let tab = { enabled: true, signedIn: true, reachable: true, view: view(), worlds, open, friendLink: 'https://heyaro.app/i/7XK3Q9' };
    const setTab = (next) => { tab = next; services.emit('friends-tab', tab); };
    async function until(code, label = code, tries = 150) {
        for (let i = 0; i < tries; i++) { if (await run(code)) return; await pause(20); }
        throw new Error(`Friends tab did not settle: ${label}`);
    }
    async function capture(name) {
        const layout = await run(`(() => {
            for (const animation of document.getAnimations()) if (animation instanceof CSSTransition || animation instanceof CSSAnimation && animation.effect?.getTiming?.().iterations !== Infinity) { try { animation.finish(); } catch { /* still running */ } }
            return { viewport: { width: innerWidth, height: innerHeight }, overflow: document.documentElement.scrollWidth > innerWidth };
        })()`);
        assert.equal(layout.overflow, false, `${name}: no sideways scroll`);
        if (!captureDir) return;
        assert.ok(path.isAbsolute(captureDir));
        await run('document.fonts.ready.then(() => true)'); await pause(400);
        await run('new Promise(resolve => requestAnimationFrame(() => resolve(true)))');
        await fs.mkdir(captureDir, { recursive: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    }
    try {
        win.setMinimumSize(600, 540);
        win.webContents.setBackgroundThrottling(false); win.showInactive();
        services.getFriendsTab = () => Promise.resolve(tab);
        // Another saved world while Sky Island is open: the app asks before the game leaves it (decision 18).
        services.openWorldToFriends = (id, { confirm = false } = {}) => {
            calls.push(['open', id, Boolean(confirm)]);
            if (id !== worlds[0].id && !confirm) return Promise.resolve({ ok: false, code: 'confirm', error: `Leave Sky Island and open ${worlds.find((world) => world.id === id).name}?`, detail: 'Friends in it leave too.' });
            return Promise.resolve({ ok: true });
        };
        services.friendsAction = (route, body) => {
            calls.push([route, body]);
            if (route === 'search') return Promise.resolve({ ok: true, results: [
                { ref: ref(7), nickname: 'Serious', appearance: friends[0].appearance, state: 'friend', email: 's***@gmail.com' },
                { ref: ref(8), nickname: 'Serious', appearance: null, state: 'none', email: 's***@naver.com' },
                { ref: ref(9), nickname: 'SeriousBuilder', appearance: LOOK('mint', 'blue', 'black', 'blue'), state: 'requested' }] });
            return Promise.resolve({ ok: true, state: { view: tab.view, reachable: true } });
        };
        services.bringAro = (friendRef) => { calls.push(['bring', friendRef]); return Promise.resolve({ ok: true }); };
        services.stopFriendShare = (target) => { calls.push(['stop', target]); return Promise.resolve({ ok: true }); };
        await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
        await until("!document.getElementById('nav-friends').hidden", 'the Friends button shows');
        nativeTheme.themeSource = 'light'; await setSmokeViewport(win, 1080, 760);
        await run("document.getElementById('nav-friends').click()");
        await until("document.querySelectorAll('#fr-worlds .fr-world, #fr-worlds .fr-open').length === 6", 'worlds listed (no row for a friend world)');
        await until("[...document.querySelectorAll('#fr-list .fr-face')].every(face => face.src)", 'faces drawn', 750);
        assert.equal(await run("document.getElementById('fr-more-worlds').textContent"), 'Show all 6');
        // The first visit's spotlight tour (F-friends-tour): the sidebar button, Invite friends, +, an invite's Join,
        // then a closing line with no light. It shows once.
        await until("!document.getElementById('tour').hidden && window.AroTour.running()", 'the Friends tour');
        const lit = ['nav-friends', 'fr-now-primary', 'fr-add', 'fr-card-join', null];
        for (let step = 1; step <= 5; step++) {
            await until(`document.getElementById('tour-count').textContent === '${step}/5'`, `Friends tour step ${step}`);
            assert.equal(await run("document.getElementById('tour-hole').dataset.empty"), lit[step - 1] ? 'false' : 'true', `step ${step} light`);
            if (captureDir) await pause(450);
            await capture(`friends-00-tour-${step}-light`);
            await run("document.getElementById('tour-next').click(), true");
        }
        await until("document.getElementById('tour').hidden && !window.AroTour.running()", 'the Friends tour closed');
        await run("document.getElementById('nav-chat').click(), document.getElementById('nav-friends').click(), true");
        await until("document.querySelector('.app-main').dataset.view === 'friends'", 'back on Friends');
        assert.equal(await run("document.getElementById('tour').hidden"), true, 'the Friends tour shows once');
        await capture('friends-01-tab-light');
        // A narrow window: the sidebar folds to icons and Aro's compact header stays off the Friends tab (owner 2026-11-15).
        await setSmokeViewport(win, 800, 760);
        await until("getComputedStyle(document.querySelector('.app-header')).display === 'none'", 'no floating Aro header on Friends');
        await capture('friends-01c-narrow-light');
        await setSmokeViewport(win, 1080, 760);
        nativeTheme.themeSource = 'dark'; await pause(80);
        await capture('friends-02-tab-dark');
        nativeTheme.themeSource = 'light'; await pause(80);
        assert.equal(await run("document.getElementById('fr-panel-toggle')"), null, 'no panel toggle (owner 2026-11-15)');

        // Invite friends on the open world: opens it to friends, then the sheet with online friends and Copy link.
        await run("document.querySelector('#fr-worlds .fr-open .fr-button').click()");
        await until("document.getElementById('fr-invite-dialog').open", 'the invite sheet');
        assert.deepEqual(calls.splice(0), [['open', worlds[0].id, false]]);
        assert.equal(await run("document.getElementById('fr-invite-link').textContent"), 'heyaro.app/p/p4bq9z');
        assert.equal(await run("document.getElementById('fr-invite-address').textContent"), 'p4bq9z.play.heyaro.app');
        await capture('friends-03-invite-light');
        await run("document.getElementById('fr-invite-dialog').close()");

        // Invite friends on another saved world: confirm leaving the open one, then it opens.
        await run("document.querySelector('#fr-worlds .fr-world:not(.fr-open):not(.fr-friend-world) .fr-row-action').click()");
        await until("document.getElementById('fr-confirm-dialog').open", 'the leave-world question');
        assert.match(await run("document.getElementById('fr-confirm-text').textContent"), /^Leave Sky Island and open .+\?$/);
        await capture('friends-03b-confirm-light');
        await run("document.getElementById('fr-confirm-go').click()");
        await until("document.getElementById('fr-invite-dialog').open", 'the invite sheet after confirming');
        assert.deepEqual(calls.splice(0), [['open', worlds[1].id, false], ['open', worlds[1].id, true]]);
        await run("document.getElementById('fr-invite-dialog').close()");

        // Add friend: nickname search with masked emails where nicknames repeat, and the friend link.
        await run("document.getElementById('fr-add').click()");
        await run("(() => { const input = document.getElementById('fr-search'); input.value = 'Seri'; input.dispatchEvent(new Event('input')); })()");
        await until("document.querySelectorAll('#fr-results .fr-sheet-row').length === 3", 'search results');
        await until("[...document.querySelectorAll('#fr-results .fr-face')].every(face => face.src)", 'result faces', 750);
        assert.deepEqual(calls.splice(0), [['search', { query: 'Seri' }]]);
        await capture('friends-04-add-light');
        await run("document.getElementById('fr-add-dialog').close()");

        // Join on a sharing friend (the friends panel) brings this player's Aro along unless Settings turned that off.
        assert.equal(await run("document.getElementById('bring-aro-toggle').checked"), true, 'Bring Aro when I join is on by default');
        assert.equal(await run("document.querySelector('#fr-worlds .fr-friend-world')"), null, 'no world row for a friend world');
        services.joinFriendWorld = (address) => { calls.push(['join', address]); return Promise.resolve({ ok: true }); };
        const serious = "[...document.querySelectorAll('#fr-list .fr-friend')].find(r => r.textContent.includes('Serious'))";
        await run(`[...${serious}.querySelectorAll('.fr-live-actions button')].find(b => b.textContent === 'Join').click()`);
        await until("document.getElementById('fr-toast').textContent.startsWith('Aro is joining')", 'Join brings Aro');
        // Joining the world Serious invited to ends that invite once (owner 2026-11-17), whichever Join was used.
        assert.deepEqual(calls.splice(0), [['join', 'k7m2qx.play.heyaro.app'], ['invite/end', { id: '0123456789abcdef' }], ['bring', ref(2)]]);
        await run("document.getElementById('fr-toast').hidden = true");
        assert.equal(await run(`${serious}.querySelectorAll('.fr-live-actions button').length`), 1, 'only Join on the row');
        // In a friend's world from Minecraft itself (Helper joined-<pid>.json, owner 2026-11-16): the top line says so,
        // and Aro follows at once unless Join brought it in the last minutes (it just did: no second bring). On the
        // Friends tab the large card says it, so the line shows on the other tabs (here Chat).
        await run("document.getElementById('nav-chat').click()");
        await until("document.getElementById('friends').hidden", 'Chat shown');
        setTab({ ...tab, joined: { ref: ref(2), nickname: 'Serious', address: 'k7m2qx.play.heyaro.app' } });
        await until("!document.getElementById('fr-joined').hidden", 'the joined line');
        assert.equal(await run("document.getElementById('fr-joined-text').textContent"), 'You’re in Serious’s world. Aro is coming too.');
        assert.deepEqual(calls.splice(0), [], 'Join already brought Aro');
        setTab({ ...tab, joined: null });
        await until("document.getElementById('fr-joined').hidden", 'the joined line goes');
        // Another friend's world, entered with Direct Connection: Aro follows with no press.
        setTab({ ...tab, joined: { ref: ref(3), nickname: 'mephisto', address: 'zz99.play.heyaro.app' } });
        await until("document.getElementById('fr-joined-text').textContent === 'You’re in mephisto’s world. Aro is coming too.'", 'Aro follows');
        assert.deepEqual(calls.splice(0), [['bring', ref(3)]]);
        assert.equal(await run("document.getElementById('fr-joined-bring').hidden"), true);
        await capture('friends-15-joined-auto-light');
        // The line is a notice: a few seconds after Aro is on its way it goes (owner 2026-11-16).
        await until("document.getElementById('fr-joined').hidden", 'the notice goes after a few seconds', 500);
        setTab({ ...tab, joined: null });
        await until("document.getElementById('fr-joined').hidden");
        // With "Bring Aro when I join" off, the line offers Bring Aro instead.
        await run("(() => { const t = document.getElementById('bring-aro-toggle'); t.checked = false; t.dispatchEvent(new Event('change')); return true; })()");
        setTab({ ...tab, joined: { ref: ref(4), nickname: 'inyoung', address: 'yy88.play.heyaro.app' } });
        await until("!document.getElementById('fr-joined').hidden && !document.getElementById('fr-joined-bring').hidden", 'the offer');
        assert.equal(await run("document.getElementById('fr-joined-text').textContent"), 'You’re in inyoung’s world.');
        assert.deepEqual(calls.splice(0), [], 'nothing brought before the press');
        await capture('friends-16-joined-offer-light');
        await run("document.getElementById('fr-joined-bring').click()");
        await until("document.getElementById('fr-joined-text').textContent === 'You’re in inyoung’s world. Aro is coming too.'", 'brought on press');
        assert.deepEqual(calls.splice(0), [['bring', ref(4)]]);
        setTab({ ...tab, joined: null });
        await until("document.getElementById('fr-joined').hidden");
        await run("(() => { const t = document.getElementById('bring-aro-toggle'); t.checked = true; t.dispatchEvent(new Event('change')); return true; })()");
        await run("document.getElementById('nav-friends').click()");
        await until("!document.getElementById('friends').hidden", 'Friends shown again');
        // Aro in a friend's world as a guest: the sidebar's pill says where, and the button under the Watch card sends Aro
        // home (the player stays).
        services.emit('status-changed', { state: 'in-game' });
        setTab({ ...tab, guest: { address: 'k7m2qx.play.heyaro.app', nickname: 'Serious' } });
        await until("document.getElementById('leave-game-label').textContent === 'Send Aro home' && !document.getElementById('leave-game').hidden", 'Send Aro home under the Watch card');
        assert.deepEqual(await run("[document.getElementById('play-state-label').textContent, document.getElementById('status').textContent]"), ['In Serious’s world', '']);
        assert.equal(await run("document.querySelectorAll('#fr-worlds .fr-now').length"), 1, 'Aro alone in a friend world: only my world large');
        // The game in that friend's world too: that world is the one large card, with Send Aro home.
        setTab({ ...tab, joined: { ref: ref(2), nickname: 'Serious', address: 'k7m2qx.play.heyaro.app' } });
        await until("document.querySelector('#fr-worlds .fr-now-friend .fr-now-primary')?.textContent === 'Send Aro home'", 'the friend world card');
        assert.equal(await run("document.querySelectorAll('#fr-worlds .fr-now').length"), 1, 'one large card');
        assert.equal(await run("document.getElementById('fr-joined').hidden"), true, 'no top line on the Friends tab');
        assert.equal(await run(`${serious}.querySelectorAll('.fr-live-actions button').length`), 0, 'no Join on the friend whose world the game is in');
        assert.equal(await run("[...document.querySelectorAll('#fr-cards .fr-card')].some((c) => c.textContent.includes('Serious'))"), false, 'no invite card for the world the game is in');
        await capture('friends-17-guest-sidebar-light');
        setTab({ ...tab, joined: null });
        setTab({ ...tab, guest: null });
        await until("document.getElementById('leave-game-label').textContent === 'Leave game' && document.getElementById('play-state-label').textContent === 'In Minecraft'", 'Leave game again in your own world');
        services.emit('status-changed', { state: 'idle' });
        await until("document.getElementById('play-label').textContent === 'Play together'", 'back to Play together');
        // The switch lives in Settings, under Friends.
        await run("document.getElementById('settings-open').click()");
        await until("document.getElementById('settings-dialog').open && !document.getElementById('friends-settings').hidden", 'Settings shows Friends');
        await run("document.getElementById('friends-settings').scrollIntoView({ block: 'center' })");
        await capture('friends-14-settings-light');
        await run("document.getElementById('settings-dialog').close()");
        // The Join messages below are the game's alone: Settings' switch off.
        await run("(() => { const t = document.getElementById('bring-aro-toggle'); t.checked = false; t.dispatchEvent(new Event('change')); return true; })()");

        // What Join on the friend's world says for each answer of joinFriendWorld, four messages in all: the game joins;
        // with no game the player starts it, launcher opened or not, and it joins by itself; an open world joins from the
        // title screen; a world before 1.20.5 waits at the top of Multiplayer. An answer whose message is already
        // captured (name null) is checked without a second picture.
        const listed = { ok: true, code: 'listed', name: 'Serious’s world' };
        const OLD = 'Serious’s world is at the top of Multiplayer.';
        const joins = [
            ['friends-09-join-running-light', { ok: true }, 'Joining…'],
            ['friends-10-join-start-light', { ...listed, launcher: true, waiting: true }, 'Start Minecraft to join.'],
            [null, { ...listed, waiting: true }, 'Start Minecraft to join.'],
            ['friends-11-join-in-world-light', { ...listed, inWorld: true, waiting: true }, 'Quit to the title screen to join.'],
            ['friends-12-join-old-light', { ...listed, launcher: true }, OLD],
            [null, listed, OLD],
            [null, { ...listed, inWorld: true }, OLD]
        ];
        const showsToast = (text) => `!document.getElementById('fr-toast').hidden && document.getElementById('fr-toast').textContent === ${JSON.stringify(text)}`;
        for (const [name, answer, text] of joins) {
            services.joinFriendWorld = (address) => { calls.push(['join', address]); return Promise.resolve(answer); };
            await run("[...[...document.querySelectorAll('#fr-list .fr-friend')].find(r => r.textContent.includes('Serious')).querySelectorAll('.fr-live-actions button')].find(b => b.textContent === 'Join').click()");
            await until(showsToast(text), name ?? `join: ${text}`);
            if (name) await capture(name);
            await run("document.getElementById('fr-toast').hidden = true");
        }
        assert.deepEqual(calls.splice(0), joins.map(() => ['join', 'k7m2qx.play.heyaro.app']));
        // Join with Aro when the friend's relay turns Aro away: the reason (GUEST_REFUSALS, through guestJoinAnswer).
        await run("(() => { const t = document.getElementById('bring-aro-toggle'); t.checked = true; t.dispatchEvent(new Event('change')); return true; })()");
        services.joinFriendWorld = (address) => { calls.push(['join', address]); return Promise.resolve({ ok: true }); };
        for (const [code, text] of Object.entries(GUEST_REFUSALS)) {
            services.bringAro = (friendRef) => { calls.push(['bring', friendRef]); return Promise.resolve({ ok: false, error: text }); };
            await run("[...[...document.querySelectorAll('#fr-list .fr-friend')].find(r => r.textContent.includes('Serious')).querySelectorAll('.fr-live-actions button')].find(b => b.textContent === 'Join').click()");
            await until(showsToast(text), `refusal ${code}`);
            await capture(`friends-13-aro-refused-${code}-light`);
            await run("document.getElementById('fr-toast').hidden = true");
        }
        assert.deepEqual(calls.splice(0), Object.keys(GUEST_REFUSALS).flatMap(() => [['join', 'k7m2qx.play.heyaro.app'], ['bring', ref(2)]]));
        // A friend page's Open in Aro (heyaro://join?token=<code>, main.js): the tab joins that friend's world, with Aro.
        services.bringAro = (friendRef) => { calls.push(['bring', friendRef]); return Promise.resolve({ ok: true }); };
        services.emit('friend-link', { code: 'k7m2qx' });
        await until("document.getElementById('fr-toast').textContent.startsWith('Aro is joining')", 'Open in Aro joins');
        assert.deepEqual(calls.splice(0), [['join', 'k7m2qx.play.heyaro.app'], ['bring', ref(2)]]);
        services.emit('friend-link', { code: 'zzzzzz' });
        await until(showsToast('That world isn’t open to you here. Paste its address in Minecraft instead.'), 'an unknown code');
        assert.deepEqual(calls.splice(0), []);
        await run("document.getElementById('fr-toast').hidden = true");

        // Nickname first, signed out, no friends and the server out of reach.
        setTab({ ...tab, view: view({ me: { ref: ref(1), nickname: null } }) });
        await until("!document.getElementById('fr-nickname').hidden", 'the nickname step');
        await capture('friends-05-nickname-light');
        setTab({ ...tab, signedIn: false });
        await until("!document.getElementById('fr-signed-out').hidden", 'signed out');
        await capture('friends-06-signed-out-light');
        setTab({ ...tab, signedIn: true, open: null, view: view({ friends: [], requests: { incoming: [], outgoing: [] }, invites: { incoming: [], outgoing: [] } }),
            worlds: worlds.map((world) => ({ ...world, open: false })) });
        await until("document.getElementById('fr-panel-blank-title').textContent === 'No friends yet'", 'no friends');
        await capture('friends-07-no-friends-light');
        setTab({ ...tab, reachable: false, view: null });
        await until("document.getElementById('fr-panel-blank-title').textContent === 'Can’t reach Aro'", 'out of reach');
        nativeTheme.themeSource = 'dark'; await pause(80);
        await capture('friends-08-unreachable-dark');
        if (captureDir) await fs.writeFile(path.join(captureDir, 'friends-proof.json'), JSON.stringify({ ok: true, synthetic: true,
            checks: ['nav', 'worlds-open-first', 'show-all', 'faces', 'no-panel-toggle', 'invite-sheet', 'confirm-leave-world', 'search-masked-email', 'bring-my-aro', 'join-messages', 'aro-refusals', 'open-in-aro', 'nickname', 'signed-out', 'no-friends', 'unreachable'] }, null, 2));
        return true;
    } finally {
        await run("document.getElementById('fr-invite-dialog').close(); document.getElementById('fr-add-dialog').close(); document.getElementById('nav-chat').click()").catch(() => {});
        Object.assign(services, original);
        nativeTheme.themeSource = theme; await setSmokeViewport(win, ...size); win.setMinimumSize(...minimum);
        if (!visible) win.hide(); win.webContents.setBackgroundThrottling(throttled);
    }
}
