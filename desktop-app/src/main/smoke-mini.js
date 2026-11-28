import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { createAroView, fallbackModels, SWING_RESTART_MS } from '../companion/aro-view.js';
import { BAR, VIEW_INSET } from './mini-window.js';
import { checkTitleStrip } from './smoke-titlebar.js';
import { setSmokeViewport } from './smoke-viewport.js';

// A made-up 64 x 64 player texture (no Minecraft file in smoke): head, body, arms and legs each a colour
// of its own where Minecraft's player skin has them, the outer layer clear, so the limbs show apart.
function smokeSkin() {
    return smokePng(64, (x, y) => {
        if (y < 16) return x < 32 ? 0xd8a070 : null;
        if (y < 32) return x < 16 ? 0x2d3c9a : x < 40 ? 0x2fa3c4 : x < 56 ? 0xc98a5a : null;
        if (y >= 48) return x >= 16 && x < 32 ? 0x24307a : x >= 32 && x < 48 ? 0xe0b080 : null;
        return null;
    });
}

// A made-up 16 x 16 pickaxe sprite: a brown handle from the bottom left and a bright head across the top
// right, clear elsewhere, so the item's own shape shows in the hand.
function smokePickaxe(x, y) {
    if (x + y === 15 && x >= 1 && x <= 10) return 0x8a5a2a;
    if ((y === 1 && x >= 6 && x <= 12) || (y === 2 && x >= 5 && x <= 13) || (x === 13 && y >= 3 && y <= 7) || (x === 14 && y >= 3 && y <= 5)) return 0x3fe0e0;
    return null;
}
// The item model the game gives tools (models/item/handheld.json, the same in every version's jar).
const HANDHELD = {
    right: { rotation: [0, -90, 55], translation: [0, 4, .5], scale: [.85, .85, .85] },
    left: { rotation: [0, 90, -55], translation: [0, 4, .5], scale: [.85, .85, .85] },
    ground: { rotation: [0, 0, 0], translation: [0, 2, 0], scale: [.5, .5, .5] }
};

// An RGBA PNG of `size` x `size` pixels, `colour(x, y)` a 0xRRGGBB colour or null for clear.
function smokePng(size, colour) {
    const rows = Buffer.alloc(size * (size * 4 + 1));
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const value = colour(x, y), at = y * (size * 4 + 1) + 1 + x * 4;
            if (value !== null) rows.writeUInt32BE(((value << 8) | 0xff) >>> 0, at);
        }
    }
    const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (data) => { let c = 0xffffffff; for (const byte of data) c = table[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => {
        const head = Buffer.alloc(8), tail = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]);
        head.writeUInt32BE(data.length, 0); head.write(type, 4); tail.writeUInt32BE(crc(body), 0);
        return Buffer.concat([head, data, tail]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// A made-up 16 x 16 ore block texture: grey stone with a dark rim and orange flecks, so its faces and their
// edges show as a block item turns on the ground.
function smokeOre(x, y) {
    if (x === 0 || y === 0 || x === 15 || y === 15) return 0x3a3a3a;
    return (x * 7 + y * 3) % 11 < 2 ? 0xf08a24 : 0x8c8c8c;
}
// The block model's ground transform (models/block/block.json, the same in every version's jar).
const BLOCK_GROUND = { ground: { rotation: [0, 0, 0], translation: [0, 3, 0], scale: [.25, .25, .25] } };

const HALF_TURN = Math.PI / 2;
// The worker's sprite extrusion and element faces, so the made-up pickaxe and ore take the shapes a jar's would.
const { spriteQuads, elementQuads } = createRequire(import.meta.url)('../companion/aro-view-worker.cjs');

// A made-up world for Aro's view (no Minecraft file in smoke): grass below y 64, a few planks, a bed, a pickaxe and
// an ore item, with the fallback models. broken: world cells a check broke, read as air from then on.
function smokeViewWorld() {
    // A red bed facing east (state 3, laid out as minecraft-data has it), drawn as nothing in Simple view.
    const bed = { name: 'red_bed', boundingBox: 'empty', transparent: true, minStateId: 3,
        states: [{ name: 'facing', num_values: 4, values: ['north', 'south', 'west', 'east'] }, { name: 'occupied', num_values: 2 },
            { name: 'part', num_values: 2, values: ['head', 'foot'] }] };
    // Blocks broken during the check, by world cell, read as air from then on.
    const broken = new Set();
    const game = { bot: Object.assign(new EventEmitter(), {
        entity: { position: { x: .5, y: 64, z: .5 }, yaw: 0, pitch: -.17, eyeHeight: 1.62 },
        registry: { blocksByStateId: [{ name: 'air' }, { name: 'grass_block' }, { name: 'oak_planks' }, ...Array(12).fill(null), bed],
            entitiesByName: { player: { metadataKeys: Object.assign([], { 6: 'pose', 14: 'sleeping_pos' }) } } },
        // Mineflayer's protocol client, where the server's level events arrive.
        _client: new EventEmitter(),
        world: { getColumn: (x, z) => ({ getBlockStateId: (cell) => {
            if (broken.has(`${x * 16 + cell.x},${cell.y},${z * 16 + cell.z}`)) return 0;
            if (cell.y < 64) return 1;
            if (x === 0 && z === -1 && cell.x < 5 && cell.z >= 9 && cell.z < 12 && cell.y < 67) return 2;
            if (x === 0 && z === -1 && cell.x === 5 && cell.z === 13 && cell.y === 64) return 15;
            return 0;
        } }) },
        entities: {},
        game: { dimension: 'overworld' }
    }) };
    // Simple view for blocks; players get a model and the made-up skin, so their limbs are drawn, and the
    // made-up pickaxe takes the worker's shape for a sprite and the tools' hand transform.
    const fallback = fallbackModels(game.bot.registry), skin = smokeSkin();
    const pickaxe = { width: 16, height: 16, alpha: Uint8Array.from({ length: 256 }, (_, i) => smokePickaxe(i % 16, Math.floor(i / 16)) === null ? 0 : 255) };
    const pickaxeQuads = [], oreQuads = [];
    spriteQuads('item/smoke_pickaxe', pickaxe, 0xffffff, pickaxeQuads);
    elementQuads([{ from: [0, 0, 0], to: [16, 16, 16], faces: Object.fromEntries(['down', 'up', 'north', 'south', 'west', 'east'].map((face) => [face, { texture: '#all' }])) }],
        () => 'block/smoke_ore', () => 0xffffff, oreQuads);
    // The pickaxe is flat to the game (item/generated's gui_light front); the ore is a block item.
    const itemDefs = { smoke_pickaxe: { quads: pickaxeQuads, display: HANDHELD, flat: true }, smoke_ore: { quads: oreQuads, display: BLOCK_GROUND } };
    const models = { jar: false, close() {}, request(type, fields) {
        if (type === 'items') {
            return Promise.resolve({ textures: [{ key: 'item/smoke_pickaxe', png: smokePng(16, smokePickaxe) }, { key: 'block/smoke_ore', png: smokePng(16, smokeOre) }],
                defs: fields.names.map((name) => itemDefs[name] ? { name, ...itemDefs[name] } : { name, quads: null }) });
        }
        if (type !== 'entities') return fallback.request(type, fields);
        return Promise.resolve({ textures: [{ key: 'entity/smoke_player', png: skin }],
            defs: fields.names.map((name) => name === 'player' ? { name, model: 'humanoid', tex: 'entity/smoke_player' } : { name, model: null }) });
    } };
    return { game, models, broken };
}

async function until(check, label) {
    for (let tries = 0; tries < 100; tries += 1) {
        const result = await check();
        if (result) return result;
        await delay(30);
    }
    throw new Error(`Mini smoke timed out: ${label}`);
}

// The main window's Aro's view card under Play together (view-card.js): off and saying when it works while Aro is out
// of the world; in it, a live preview drawn from the made-up world, and a click opens Mini with the view already on.
// Ends with Mini closed and the main window back.
export async function checkMainViewButton(win, services, getWindows, captureDir) {
    const session = services.session;
    const run = (code) => win.webContents.executeJavaScript(code);
    const oldState = session.state;
    // request: Mini's view; preview: the card's.
    let request, preview;
    async function capture(name) {
        if (!captureDir) return;
        assert.ok(path.isAbsolute(captureDir));
        win.showInactive();
        await run('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))');
        await delay(400);
        await fs.mkdir(captureDir, { recursive: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), (await win.webContents.capturePage(undefined, { stayAwake: true })).toPNG());
    }
    // Where the button sits against Play together, the sidebar and the title strip, in CSS pixels.
    const layout = () => run(`(() => {
        // In the world the In Minecraft pill (#play-state) holds Play together's place (owner 2026-11-24); the icon sidebar
        // shows neither (the chat's game strip says Aro is in the world).
        const pill = document.getElementById('play-state'), invite = [pill, document.getElementById('invite')].find((node) => node.getClientRects().length) || pill;
        const button = document.getElementById('aro-view-card'), open = document.getElementById('aro-view-open'), leave = document.getElementById('leave-game');
        const box = (node) => { const { left, top, right, bottom, width, height } = node.getBoundingClientRect(); return { left, top, right, bottom, width, height }; };
        return { disabled: open.disabled, shown: button.checkVisibility(), preview: button.dataset.preview,
            hide: box(document.getElementById('aro-view-hide')), hideShown: document.getElementById('aro-view-hide').checkVisibility(), parent: button.parentElement.className,
            afterInvite: button.previousElementSibling === pill && pill.previousElementSibling === document.getElementById('invite'), button: box(button), invite: box(invite),
            leave: leave.hidden ? null : box(leave), leaveAfter: button.nextElementSibling === leave,
            sidebar: box(document.querySelector('.sidebar')), footer: box(document.querySelector('.sidebar-footer')),
            label: getComputedStyle(document.getElementById('aro-view-label')).display, text: document.getElementById('aro-view-label').textContent,
            state: button.dataset.state, note: document.getElementById('aro-view-note').checkVisibility(),
            noteText: document.getElementById('aro-view-note').textContent,
            screen: box(button.querySelector('.view-card-screen')), labelOpacity: Number(getComputedStyle(button.querySelector('.view-card-label')).opacity) };
    })()`);
    function assertPlaced(place, label) {
        assert.equal(place.shown, true, `${label}: the button is shown`);
        assert.equal(place.parent, 'companion-space', `${label}: it lives with Play together`);
        assert.equal(place.afterInvite, true, `${label}: it comes right after Play together`);
        if (place.invite.height > 0) {
            assert.ok(place.button.top >= place.invite.bottom && place.button.top - place.invite.bottom <= 16, `${label}: directly below Play together ${JSON.stringify(place)}`);
            assert.ok(Math.abs(place.button.width - place.invite.width) < .5 && Math.abs(place.button.left - place.invite.left) < .5, `${label}: as wide as Play together ${JSON.stringify(place)}`);
        }
        assert.ok(place.button.top >= 56, `${label}: below the title strip`);
        assert.ok(place.button.bottom <= place.footer.top && place.button.right <= place.sidebar.right, `${label}: inside the sidebar ${JSON.stringify(place)}`);
        // Leave game right under the card while Aro is in the world, inside the sidebar in every layout.
        assert.equal(place.leaveAfter, true, `${label}: Leave game comes right after the card`);
        if (place.state !== 'off') assert.ok(place.leave && place.leave.top >= place.button.bottom && place.leave.top - place.button.bottom <= 16 && place.leave.bottom <= place.footer.top, `${label}: Leave game under the card ${JSON.stringify(place)}`);
    }
    // A window another check left hidden and throttled never takes a resize (the Friends proof ends that way).
    const throttled = win.webContents.getBackgroundThrottling();
    win.showInactive(); win.webContents.setBackgroundThrottling(false);
    try {
        await until(() => run("!document.getElementById('message-input').disabled"), 'the app ready to play');
        await setSmokeViewport(win, 1080, 800);
        const idle = await layout();
        assert.equal(idle.disabled, true, 'Aro’s view is off while Aro is not in the world');
        assert.ok(idle.labelOpacity < .6, 'and looks off');
        assert.equal(idle.state, 'off');
        assert.equal(idle.note, true, 'it says when it works');
        assert.match(idle.noteText, /^Available when \w+ is in your world$/);
        assert.match(idle.text, /^Watch \w+$/);
        await capture('main-view-button-idle');
        session.setView = (id, _diagnostics, _camera, options) => { if (options?.preview) preview = id; else request = id; };
        session.state = 'in-game';
        session.emit('state', { state: 'in-game' });
        services.emit('status-changed', { state: 'in-game' });
        await until(() => run("!document.getElementById('aro-view-open').disabled"), 'Aro’s view enabled in the world');
        const playing = await layout();
        assertPlaced(playing, 'in the world');
        assert.notEqual(playing.label, 'none', 'the label shows beside the camera');
        assert.equal(playing.note, false, 'in the world the picture says what it is');
        assert.ok(Math.abs(playing.screen.width / playing.screen.height - 16 / 9) < .03, `a 16:9 screen ${JSON.stringify(playing.screen)}`);
        // The card asks for its preview; the made-up world fills it.
        await until(() => typeof preview === 'number', 'the card asked for a preview');
        assert.equal(request, undefined, 'the card never opens Mini’s view by itself');
        const { game, models } = smokeViewWorld();
        const sample = createAroView(game, { models });
        for (let index = 0; index < 400 && await run("document.getElementById('aro-view-open').dataset.state") !== 'live'; index++) {
            session.emit('aro-view', { id: preview, frame: sample() });
            await delay(5);
        }
        await until(() => run("document.getElementById('aro-view-card').dataset.state === 'live'"), 'the card shows the live preview');
        // Pointing at the card shows its hide button over the screen's corner.
        const hover = await layout();
        win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(hover.screen.left + hover.screen.width / 2), y: Math.round(hover.screen.top + hover.screen.height / 2) });
        await until(() => run("getComputedStyle(document.getElementById('aro-view-hide')).opacity === '1'"), 'the hide button shows on hover');
        assert.ok(hover.hide.right <= hover.screen.right && hover.hide.top >= hover.screen.top, `the hide button sits on the screen ${JSON.stringify(hover)}`);
        await capture('main-view-card-hover');
        // Hiding: a pill, no preview, and a line that says where it comes back.
        await run("document.getElementById('aro-view-hide').click()");
        await until(() => preview === null, 'hiding ends the preview');
        const hidden = await layout();
        assert.equal(hidden.preview, 'off');
        assert.equal(hidden.button.height, 44, 'a pill as tall as Play together');
        assert.equal(hidden.hideShown, false);
        assert.equal(await run("document.getElementById('notice').textContent"), 'Live preview hidden. Turn it back on in Settings.');
        assert.equal(await run("document.getElementById('live-preview-toggle').checked"), false, 'Settings shows it off');
        await capture('main-view-card-hidden');
        // Settings' switch brings it back.
        await run("document.getElementById('live-preview-toggle').click()");
        await until(() => typeof preview === 'number', 'the preview back from Settings');
        assert.equal((await layout()).preview, 'on');
        assert.equal(await run("document.getElementById('notice').hidden"), true, 'the line goes with it');
        // A new preview is a new sampler, which sends the terrain again.
        const again = createAroView(game, { models });
        for (let index = 0; index < 400 && await run("document.getElementById('aro-view-card').dataset.state") !== 'live'; index++) {
            session.emit('aro-view', { id: preview, frame: again() });
            await delay(5);
        }
        // The status line under Aro's name ("In Minecraft") shifts the centred group; the button keeps its place under Play together.
        if (idle.shown) assert.deepEqual([idle.button.top - idle.invite.bottom, idle.button.left, idle.button.width, idle.button.height],
            [playing.button.top - playing.invite.bottom, playing.button.left, playing.button.width, playing.button.height], 'joining does not move the button against Play together');
        await checkTitleStrip(run, 'main window with Aro in the world');
        await capture('main-view-button-playing');
        // A short window keeps it under Play together; a narrow one shows only the eye, like Play together.
        await setSmokeViewport(win, 900, 580);
        assertPlaced(await layout(), 'short window');
        await checkTitleStrip(run, 'short main window with Aro in the world');
        await setSmokeViewport(win, 640, 580);
        const narrow = await layout();
        assertPlaced(narrow, 'narrow window');
        assert.equal(narrow.label, 'none', 'narrow window: icon only');
        assert.equal(narrow.button.width, 44);
        assert.equal(narrow.button.height, 44);
        await until(() => preview === null, 'no preview without its screen');
        await checkTitleStrip(run, 'narrow main window with Aro in the world');
        await capture('main-view-button-narrow');
        await setSmokeViewport(win, 1080, 800);
        await until(() => typeof preview === 'number', 'the preview back with the screen');
        await run("document.getElementById('aro-view-open').click()");
        const mini = await until(() => getWindows().find((other) => other !== win && other.isVisible()), 'Mini opened from Aro’s view');
        mini.setAlwaysOnTop(false);
        await until(() => typeof request === 'number', 'Mini asked the session for the view');
        assert.equal(preview, null, 'Mini’s view replaces the card’s');
        await until(() => mini.webContents.executeJavaScript("document.querySelector('[data-action=view]').getAttribute('aria-pressed') === 'true'"), 'Mini shows the view as on');
        assert.equal(mini.isResizable(), true, 'Mini opened with the view, not as the bar');
        assert.equal(win.isVisible(), false, 'the main window steps aside for Mini');
        await run("window.aroMini.action('expand')");
        await until(() => mini.isDestroyed() && win.isVisible(), 'main window back after Mini');
        assert.equal(request, null, 'closing Mini ends the view');
        await until(() => typeof preview === 'number', 'the card’s preview again');
    } finally {
        if (!win.isVisible()) await run("window.aroMini.action('expand')").catch(() => {});
        session.state = oldState;
        session.emit('state', { state: oldState });
        services.emit('status-changed', { state: oldState });
        delete session.setView;
        win.webContents.setBackgroundThrottling(throttled);
    }
}

export async function checkMini(win, services, getWindows, captureDir) {
    const session = services.session;
    const run = (code) => win.webContents.executeJavaScript(code);
    const oldState = session.state;
    const oldStop = services.stop, oldRestart = services.restartToUpdate;
    let request = null;
    let stopped = false, restarted = false;
    services.stop = () => {
        stopped = true;
        session.state = 'stopped';
        session.emit('state', { state: 'stopped' });
        services.emit('status-changed', { state: 'stopped' });
        return Promise.resolve({ ok: true });
    };
    services.restartToUpdate = () => {
        restarted = true;
        return Promise.resolve({ ok: false, error: 'Smoke installer is disabled.' });
    };
    // The main window's view card asks for its own preview whenever that window shows; this check follows Mini's view.
    session.setView = (id, _diagnostics, _camera, options) => { if (!options?.preview) request = id; };
    // The cameras Mini's camera button asked the session for.
    const cameras = [];
    session.setViewCamera = (camera) => { cameras.push(camera); };
    session.state = 'in-game';
    session.emit('state', { state: 'in-game' });
    services.emit('status-changed', { state: 'in-game' });
    const { game, models, broken } = smokeViewWorld();
    let sample = createAroView(game, { models });
    async function fill() {
        for (let index = 0; index < 400; index++) {
            const frame = sample();
            session.emit('aro-view', { id: request, frame });
            await delay(0);
            // Two frames more than the last terrain: the shapes of new block states follow their sections.
            if (index > 1 && !frame.sections.length && !frame.drop.length && !frame.changes.length && !frame.defs.length) return;
        }
        throw new Error('The view sampler never finished sending the terrain.');
    }
    try {
        // The Aro's view card is the way into Mini (Show Mini went, 2026-11-24) and opens it with the view on. This check
        // instruments Mini's GL before the view starts, so for the open the main process sees Aro out of the world: Mini
        // comes up as the bar, and its own view button turns the view on below.
        await until(() => run("!document.getElementById('aro-view-open').disabled"), 'Aro’s view card enabled');
        const windowsBefore = new Set(getWindows());
        session.state = 'stopped';
        await run("document.getElementById('aro-view-open').click(); true");
        try { await until(() => getWindows().some((other) => !windowsBefore.has(other)), 'Mini window created'); } finally { session.state = 'in-game'; }
        const mini = await until(() => getWindows().find((other) => other !== win && other.isVisible()), 'mini window visible');
        console.log(`MINI_OPEN ${JSON.stringify({ id: mini.id, title: mini.getTitle(), url: mini.webContents.getURL(),
            topmost: mini.isAlwaysOnTop(), resizable: mini.isResizable(), bounds: mini.getBounds(),
            windows: getWindows().map((other) => ({ id: other.id, title: other.getTitle(), visible: other.isVisible() })) })}`);
        assert.equal(mini.isAlwaysOnTop(), true, 'Mini opens above other windows');
        // Verify the production flag, then keep the test preview behind the owner's work.
        mini.setAlwaysOnTop(false);
        assert.equal(win.isVisible(), false);
        const inMini = (code) => mini.webContents.executeJavaScript(code);
        const click = (action) => inMini(`document.querySelector('[data-action="${action}"]').click()`);
        // The narrow bar says Leave (mini.js SHORT); the button's name keeps Leave game.
        await until(() => inMini("document.querySelector('.play-label').textContent === 'Leave' && document.querySelector('[data-action=play]').getAttribute('aria-label') === 'Leave game'"), 'in-game Mini label follows the session');
        // Instrument the real renderer, not a parallel animation used only by this check.
        await inMini(`(() => {
            const stats = window.miniMotionProof = { eyes: [], callbacks: [], terrainUploads: 0, crackPasses: 0, actorPoses: 0, heldDraws: 0, dropPoses: 0,
                particlePasses: 0, particleMost: 0, gl: null };
            const canvas = document.querySelector('canvas'), getContext = canvas.getContext;
            canvas.getContext = (...args) => {
                const gl = stats.gl = getContext.call(canvas, ...args);
                const uniform = gl.uniform3fv, upload = gl.bufferData, location = gl.getUniformLocation, offset = gl.polygonOffset, bend = gl.uniformMatrix3fv;
                const create = gl.createTexture, bind = gl.bindTexture, draw = gl.drawArrays, attribute = gl.getAttribLocation;
                const enable = gl.enableVertexAttribArray, disable = gl.disableVertexAttribArray;
                // A held item is an actor's draw after its body, from the block atlas (the first texture made).
                let atlas = null, bound = null, partLocation = -2, parted = false, poseDraws = 0;
                gl.createTexture = () => { const texture = create.call(gl); atlas ??= texture; return texture; };
                gl.bindTexture = (target, texture) => { bound = texture; bind.call(gl, target, texture); };
                gl.getAttribLocation = (program, name) => { const value = attribute.call(gl, program, name); if (name === 'part') partLocation = value; return value; };
                gl.enableVertexAttribArray = (index) => { if (index === partLocation) parted = true; enable.call(gl, index); };
                gl.disableVertexAttribArray = (index) => { if (index === partLocation) parted = false; disable.call(gl, index); };
                gl.drawArrays = (...values) => { if (parted && ++poseDraws >= 2 && bound === atlas) stats.heldDraws++; draw.apply(gl, values); };
                // Only an actor's draw poses its model parts (voxel-view.js poseActor), every slot; a dropped
                // item's draw (drawDrop) poses slot 0 alone, nine floats.
                gl.uniformMatrix3fv = (...values) => { if (values[2].length === 9) stats.dropPoses++; else stats.actorPoses++; poseDraws = 0; bend.apply(gl, values); };
                // Only the crack pass sets a polygon offset (voxel-view.js drawMarks).
                gl.polygonOffset = (factor, units) => { if (factor === -1) stats.crackPasses++; offset.call(gl, factor, units); };
                let eye;
                gl.getUniformLocation = (program, name) => { const value = location.call(gl, program, name); if (name === 'eye') eye = value; return value; };
                gl.uniform3fv = (where, value) => { if (where === eye) stats.eyes.push({ at: performance.now(), x: value[0] }); uniform.call(gl, where, value); };
                gl.bufferData = (...values) => { if (values[2] === gl.STATIC_DRAW) stats.terrainUploads++; upload.call(gl, ...values); };
                // Only the particle pass rewrites part of a buffer (voxel-view.js drawParticles): six vertices of
                // 11 floats per particle.
                const rewrite = gl.bufferSubData;
                gl.bufferSubData = (...values) => {
                    stats.particlePasses++; stats.particleMost = Math.max(stats.particleMost, values[2].length / 66);
                    rewrite.apply(gl, values);
                };
                return gl;
            };
            const raf = window.requestAnimationFrame;
            window.requestAnimationFrame = (callback) => raf.call(window, (time) => {
                const started = performance.now(); callback(time); stats.callbacks.push(performance.now() - started);
            });
        })()`);
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-bar.png'), (await mini.webContents.capturePage()).toPNG());
        await click('view');
        await until(() => request !== null, 'view subscription');
        // The sampler sends the nearest sections first, a few per tick, and their shapes (here the plain
        // fallback, no jar) in a later frame. Feed frames as the 50 ms loop does until one carries no terrain.
        await fill();
        await until(() => inMini("document.querySelector('.view-status').hidden"), 'rendered preview');
        assert.equal(mini.isResizable(), true, 'Opening the view immediately enables native window resizing');
        const [minW, minH] = mini.getMinimumSize();
        const [maxW, maxH] = mini.getMaximumSize();
        assert.ok(minW < maxW && minH < maxH);
        const viewAspect = (width, height) => (width - 2 * VIEW_INSET) / (height - BAR - VIEW_INSET);
        assert.ok(Math.abs(viewAspect(mini.getBounds().width, mini.getBounds().height) - 16 / 9) < .03);
        assert.ok(maxW * maxH > mini.getBounds().width * mini.getBounds().height * 2, 'the view can grow beyond the former ten-percent limit');
        // The view is ready with its nearest blocks; the rest of the sections follow over the next frames.
        // The ground under Aro must be on screen: green below, the sky's blue above (the toBitmap bytes
        // are B, G, R, A). A sky gradient alone passed the earlier "two rows differ" check.
        const image = await until(async () => {
            const capture = await mini.webContents.capturePage();
            const { width, height } = capture.getSize();
            if (!width || !height) return false;
            const pixels = capture.toBitmap();
            const at = (y) => { const i = (width * Math.floor(height * y) + Math.floor(width / 2)) * 4; return { b: pixels[i], g: pixels[i + 1], r: pixels[i + 2] }; };
            const ground = at(.88), sky = at(.3);
            return ground.g > ground.b + 20 && ground.g > ground.r && sky.b > sky.g && capture;
        }, 'ground and sky composited');
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-pip.png'), image.toPNG());
        // A dark place stays readable. At midnight the game's own brightness curve would leave this ground at
        // under a fifth of its daylight brightness (19%); the view draws nothing darker than three tenths
        // (`lift` in voxel-view.js), still clearly darker than by day. Read from the real graphics, as the
        // shader draws it; a cave with no light at all is drawn at the same three tenths.
        const groundLight = (capture) => {
            const { width, height } = capture.getSize(), pixels = capture.toBitmap();
            const i = (width * Math.floor(height * .88) + Math.floor(width / 2)) * 4;
            return pixels[i] + pixels[i + 1] + pixels[i + 2];
        };
        const day = groundLight(image);
        game.bot.time = { timeOfDay: 18000 };
        let nightImage = null;
        const night = await until(async () => {
            session.emit('aro-view', { id: request, frame: sample() });
            await delay(50);
            nightImage = await mini.webContents.capturePage();
            const value = groundLight(nightImage);
            return value < day * .7 && value;
        }, 'the ground darkens at night');
        console.log(`MINI_DARK ${JSON.stringify({ day, night, share: Number((night / day).toFixed(3)) })}`);
        assert.ok(night > day * .25, `the ground at midnight is still readable: ${night} of ${day} by day`);
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-night.png'), nightImage.toPNG());
        delete game.bot.time;
        await until(async () => {
            session.emit('aro-view', { id: request, frame: sample() });
            await delay(50);
            return groundLight(await mini.webContents.capturePage()) > day * .95;
        }, 'the ground is back to daylight');
        // Camera-only motion must run between 20 Hz packets without rebuilding the terrain. Section meshes
        // arrive from the worker over several frames, so the count starts once no upload came for 300 ms.
        await until(async () => {
            const before = await inMini('miniMotionProof.terrainUploads');
            await delay(300);
            return before === await inMini('miniMotionProof.terrainUploads');
        }, 'section meshes uploaded');
        await inMini('miniMotionProof.eyes = []; miniMotionProof.callbacks = []; miniMotionProof.terrainUploads = 0');
        const began = performance.now();
        for (let index = 0; index < 60; index++) {
            game.bot.entity.position.x = .5 + index * .025;
            game.bot.entity.yaw = index * .003;
            session.emit('aro-view', { id: request, frame: sample() });
            await delay(Math.max(0, began + (index + 1) * 50 - performance.now()));
        }
        await delay(200);
        const proof = await inMini(`(() => {
            const { eyes, callbacks, terrainUploads } = miniMotionProof;
            const moving = eyes.filter((eye, i) => i > 0 && eye.x !== eyes[i - 1].x);
            const gaps = moving.slice(1).map((eye, i) => eye.at - moving[i].at).sort((a, b) => a - b);
            const sorted = [...callbacks].sort((a, b) => a - b);
            return { draws: eyes.length, movingDraws: moving.length,
                movingFps: (moving.length - 1) * 1000 / (moving.at(-1).at - moving[0].at),
                gapP95Ms: gaps[Math.floor(gaps.length * .95)], callbackP95Ms: sorted[Math.floor(sorted.length * .95)], terrainUploads };
        })()`);
        assert.ok(proof.movingDraws > 90, `Motion must draw between packets: ${JSON.stringify(proof)}`);
        assert.equal(proof.terrainUploads, 0, 'camera motion reuses the terrain mesh');
        console.log(`MINI_MOTION ${JSON.stringify(proof)}`);
        // Aro mines the ground in front of it: the crack pass runs in the real WebGL without an error.
        // Simple view here (no jar), so the block darkens instead of showing the crack textures. Dust comes
        // off the block Aro mines (its top, the face Aro's dig names), and another player breaks a plank of
        // the wall ahead: the server's level event 2001, then the block's change to air. Its fragments fly in
        // the block's Simple view colour; the particle pass draws them without a WebGL error.
        game.bot.digTime = () => 1000;
        game.bot.targetDigFace = 1;
        game.bot.targetDigBlock = { position: { x: 1, y: 63, z: -3 }, stateId: 1 };
        const plank = { x: 2, y: 65, z: -5 };
        for (let index = 0; index < 12; index++) {
            if (index === 2) {
                broken.add(`${plank.x},${plank.y},${plank.z}`);
                game.bot._client.emit('world_event', { effectId: 2001, location: plank, data: 2, global: false });
                game.bot.emit('blockUpdate', { position: plank, stateId: 2 }, { position: plank, stateId: 0 });
            }
            session.emit('aro-view', { id: request, frame: sample() });
            await delay(50);
        }
        const crack = await inMini('({ passes: miniMotionProof.crackPasses, particlePasses: miniMotionProof.particlePasses, particleMost: miniMotionProof.particleMost, error: miniMotionProof.gl.getError() })');
        assert.ok(crack.passes > 0, `the crack pass drew: ${JSON.stringify(crack)}`);
        assert.ok(crack.particlePasses > 0, `the particle pass drew: ${JSON.stringify(crack)}`);
        assert.ok(crack.particleMost >= 64, `a whole block's 64 fragments flew at once: ${JSON.stringify(crack)}`);
        assert.equal(crack.error, 0, 'no WebGL error from the crack or the particle pass');
        console.log(`MINI_PARTICLES ${JSON.stringify(crack)}`);
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-crack.png'), (await mini.webContents.capturePage()).toPNG());
        delete game.bot.targetDigBlock; delete game.bot.digTime; delete game.bot.targetDigFace;
        session.emit('aro-view', { id: request, frame: sample() });
        // Players in front of Aro: one walking a circle at walking speed, one crouching, one swinging its arm
        // as a miner does (a swing packet every 200 ms) and one asleep in the bed. The walker and the miner
        // hold the made-up pickaxe (the server's equipment, slot 0). They are drawn posed without a WebGL
        // error, the pickaxes in their hands, and once their model is up, posing them uploads no vertices.
        const player = (id, x, z, yaw, extra = {}) => ({ id, name: 'player', type: 'player', username: `smoke${id}`, position: { x, y: 64, z },
            yaw, headYaw: yaw, pitch: 0, height: 1.8, width: .6, metadata: [], ...extra });
        const tool = () => ({ equipment: [{ name: 'smoke_pickaxe' }] });
        const walker = player(11, -1.5, -4, 0, tool()), swinger = player(13, 3.6, -3.2, -HALF_TURN, tool());
        game.bot.entities = { 11: walker, 12: player(12, 1.4, -3.4, HALF_TURN, { metadata: Object.assign([], { 6: 5 }) }), 13: swinger,
            14: player(14, 5.5, -2.5, 0, { position: { x: 5.5, y: 64.6875, z: -2.5 }, metadata: Object.assign([], { 6: 2, 14: { x: 5, y: 64, z: -3 } }) }) };
        let uploadsSettled = null;
        for (let index = 0; index < 60; index++) {
            const angle = index * .18;
            walker.position = { x: -1.5 + Math.cos(angle) * 1.2, y: 64, z: -4 + Math.sin(angle) * 1.2 };
            walker.yaw = walker.headYaw = Math.atan2(Math.sin(angle), -Math.cos(angle));
            if (index % (SWING_RESTART_MS / 50) === 0) game.bot.emit('entitySwingArm', swinger);
            session.emit('aro-view', { id: request, frame: sample() });
            await delay(50);
            if (index === 30) uploadsSettled = await inMini('miniMotionProof.terrainUploads');
            if (captureDir && (index === 34 || index === 41)) await fs.writeFile(path.join(captureDir, `mini-actors-${index}.png`), (await mini.webContents.capturePage()).toPNG());
        }
        const actors = await inMini('({ poses: miniMotionProof.actorPoses, held: miniMotionProof.heldDraws, uploads: miniMotionProof.terrainUploads, error: miniMotionProof.gl.getError() })');
        assert.ok(actors.poses > 0, `the actors were posed: ${JSON.stringify(actors)}`);
        assert.ok(actors.held > 0, `the pickaxes were drawn in hand: ${JSON.stringify(actors)}`);
        assert.equal(actors.error, 0, 'no WebGL error from posed actors');
        assert.equal(actors.uploads, uploadsSettled, `walking, crouching, swinging and sleeping, tools in hand, upload no vertices: ${JSON.stringify(actors)}`);
        console.log(`MINI_ACTORS ${JSON.stringify(actors)}`);
        // Larger, for the capture: a player in front of Aro, its right hand towards Aro, mining, and one
        // walking past holding the pickaxe still; the window is put back as it was.
        if (captureDir) {
            const bounds = mini.getBounds();
            mini.setBounds({ ...bounds, width: Math.min(maxW, 960), height: Math.min(maxH, 600) });
            const holder = player(15, 3.1, -2.4, -HALF_TURN, tool()), passer = player(16, 0, -2.8, HALF_TURN, tool());
            game.bot.entities = { 15: holder, 16: passer };
            for (let index = 0; index < 16; index++) {
                if (index % (SWING_RESTART_MS / 50) === 0) game.bot.emit('entitySwingArm', holder);
                passer.position = { x: index * .2, y: 64, z: -2.8 };
                session.emit('aro-view', { id: request, frame: sample() });
                await delay(50);
                if (index === 9 || index === 14) await fs.writeFile(path.join(captureDir, `mini-held-${index}.png`), (await mini.webContents.capturePage()).toPNG());
            }
            mini.setBounds(bounds);
            await until(() => { const now = mini.getBounds(); return now.width === bounds.width && now.height === bounds.height; }, 'Mini back to its size');
        }
        // Items on the ground two blocks in front of Aro, which looks down at them: the made-up pickaxe (a flat
        // item, one) and the made-up ore (a block item, a stack of 20: three copies), item entities as
        // Mineflayer has them. They are drawn as their items without a WebGL error, keep bobbing and spinning
        // after the frames stop, and upload no vertices once their meshes are up.
        const dropped = (id, x, z, name, count) => ({ id, name: 'item', type: 'other', position: { x, y: 64, z }, yaw: 0, pitch: 0,
            height: .25, width: .25, metadata: [], getDroppedItem: () => ({ name, count }) });
        const { x: aroX } = game.bot.entity.position, oldPitch = game.bot.entity.pitch;
        game.bot.entity.pitch = -.6;
        game.bot.entities = { 21: dropped(21, aroX - .9, -1.4, 'smoke_pickaxe', 1), 22: dropped(22, aroX + .1, -1.6, 'smoke_ore', 20) };
        const dropBounds = mini.getBounds();
        if (captureDir) mini.setBounds({ ...dropBounds, width: Math.min(maxW, 960), height: Math.min(maxH, 600) });
        let dropUploads = null;
        for (let index = 0; index < 30; index++) {
            session.emit('aro-view', { id: request, frame: sample() });
            await delay(50);
            if (index === 10) dropUploads = await inMini('miniMotionProof.terrainUploads');
            if (captureDir && (index === 14 || index === 26)) await fs.writeFile(path.join(captureDir, `mini-dropped-${index}.png`), (await mini.webContents.capturePage()).toPNG());
        }
        const posedWhileSent = await inMini('miniMotionProof.dropPoses');
        // No frame for 400 ms: the view still draws, because the items still turn.
        await delay(400);
        const drops = await inMini('({ poses: miniMotionProof.dropPoses, uploads: miniMotionProof.terrainUploads, error: miniMotionProof.gl.getError() })');
        assert.ok(posedWhileSent > 0, `the dropped items were drawn as items: ${JSON.stringify(drops)}`);
        assert.ok(drops.poses > posedWhileSent + 20, `they keep turning without new frames: ${posedWhileSent} -> ${JSON.stringify(drops)}`);
        assert.equal(drops.error, 0, 'no WebGL error from dropped items');
        assert.equal(drops.uploads, dropUploads, `bobbing and spinning upload no vertices: ${JSON.stringify(drops)}`);
        console.log(`MINI_DROPPED ${JSON.stringify(drops)}`);
        if (captureDir) {
            mini.setBounds(dropBounds);
            await until(() => { const now = mini.getBounds(); return now.width === dropBounds.width && now.height === dropBounds.height; }, 'Mini back to its size');
        }
        game.bot.entity.pitch = oldPitch;
        game.bot.entities = {};
        session.emit('aro-view', { id: request, frame: sample() });
        const diagnostics = await until(async () => {
            const value = await inMini(`({ hidden: document.querySelector('.view-metrics').hidden,
                rates: document.querySelector('.metrics-rates').textContent,
                timing: document.querySelector('.metrics-timing').textContent })`);
            return !value.hidden && /^Draw [\d.]+ fps · Input \d+\/s · Camera \d+\/s$/.test(value.rates) && value;
        }, 'staging draw/input/camera diagnostic counters');
        assert.match(diagnostics.timing, /^Draw p95 \d+ ms · gaps D\/S\/I \d+\/\d+\/\d+ ms · sample \d+ ms · age \d+ ms$/);
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-diagnostics.png'), (await mini.webContents.capturePage()).toPNG());
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-motion-proof.json'), `${JSON.stringify(proof, null, 2)}\n`);
        await click('ratio');
        await until(() => inMini("document.querySelector('[data-action=ratio]').textContent === '16:9'"), 'wide preset from Free');
        await click('ratio');
        await until(() => inMini("document.querySelector('[data-action=ratio]').textContent === '4:3'"), 'aspect ratio');
        assert.ok(Math.abs(viewAspect(mini.getBounds().width, mini.getBounds().height) - 4 / 3) < .03);
        await click('ratio');
        await click('ratio');
        await until(() => inMini("document.querySelector('[data-action=ratio]').textContent === 'Free'"), 'free aspect ratio');
        // The camera button: third person first, a click reaches the session and flips the label, and back.
        const cameraButton = () => inMini("(() => { const button = document.querySelector('[data-action=camera]'); return { hidden: button.hidden, text: button.textContent, title: button.title }; })()");
        assert.deepEqual(await cameraButton(), { hidden: false, text: '3rd person', title: 'Switch to first person' });
        await click('camera');
        await until(() => cameras.at(-1) === 'first', 'the camera switch reached the session');
        await until(async () => (await cameraButton()).text === '1st person', 'first person label');
        assert.equal((await cameraButton()).title, 'Switch to third person');
        assert.equal(request !== null, true, 'switching the camera keeps the view open');
        // The view's buttons show only under the pointer: move it over the view before a capture.
        const captureControls = async (name) => {
            if (!captureDir) return;
            mini.webContents.sendInputEvent({ type: 'mouseMove', x: 80, y: 140 });
            await until(() => inMini("getComputedStyle(document.querySelector('[data-action=camera]')).opacity === '1'"), 'view buttons under the pointer');
            await fs.writeFile(path.join(captureDir, `${name}.png`), (await mini.webContents.capturePage()).toPNG());
        };
        await captureControls('mini-camera-first');
        await click('camera');
        await until(() => cameras.at(-1) === 'third', 'back to third person');
        await until(async () => (await cameraButton()).text === '3rd person', 'third person label');
        await captureControls('mini-camera-third');
        // At the narrowest view the camera, shape and size buttons and the Simple view note do not overlap.
        mini.setBounds({ width: minW, height: Math.min(maxH, 500) });
        await until(() => mini.getBounds().width === minW, 'narrowest view');
        const overlaps = await inMini(`(() => {
            const boxes = ['[data-action=camera]', '[data-action=ratio]', '[data-action=size]', '.view-note']
                .map((selector) => document.querySelector(selector)).filter((node) => !node.hidden).map((node) => node.getBoundingClientRect());
            const stage = document.querySelector('.stage').getBoundingClientRect();
            return { count: boxes.length, outside: boxes.filter((box) => box.left < stage.left || box.right > stage.right).length,
                overlaps: boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length };
        })()`);
        assert.ok(overlaps.count >= 3 && overlaps.overlaps === 0 && overlaps.outside === 0, `view controls at the narrowest view: ${JSON.stringify(overlaps)}`);
        console.log(`MINI_CAMERA ${JSON.stringify({ cameras, ...overlaps })}`);
        mini.setBounds({ width: minW + 30, height: Math.min(maxH, 700) });
        await until(() => inMini("document.querySelector('canvas').clientHeight > document.querySelector('canvas').clientWidth"), 'portrait free view');
        const freeBounds = mini.getBounds();
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-free-portrait.png'), (await mini.webContents.capturePage()).toPNG());
        await click('view');
        await click('view');
        await until(() => request !== null, 'view reopened');
        sample = createAroView(game, { models });
        await fill();
        await until(() => inMini("document.querySelector('.view-status').hidden"), 'reopened view rendered');
        assert.equal(mini.getBounds().width, freeBounds.width);
        assert.equal(mini.getBounds().height, freeBounds.height);
        await click('size');
        await until(() => mini.isMaximized(), 'maximized view');
        await until(() => inMini("document.querySelector('[data-action=size]').title === 'Restore view'"), 'restore view control');
        assert.ok(mini.getBounds().width >= maxW - 2 && mini.getBounds().height >= maxH - 2);
        assert.ok(await inMini("document.querySelector('[data-action=play]').getBoundingClientRect().width <= 172"), 'play button stays compact in a large view');
        if (captureDir) await fs.writeFile(path.join(captureDir, 'mini-maximized.png'), (await mini.webContents.capturePage()).toPNG());
        await click('size');
        await until(() => !mini.isMaximized(), 'restored view');
        assert.equal(mini.getBounds().width, freeBounds.width);
        assert.equal(mini.getBounds().height, freeBounds.height);
        await click('play');
        await until(() => stopped && request === null, 'leave stopped the view');
        await until(() => inMini("document.querySelector('.play-label').textContent === 'Play together' && document.querySelector('.stage').hidden && document.querySelector('.view-metrics').hidden"), 'Mini leaves without reopening main');
        assert.equal(win.isVisible(), false);
        // Close a world before its first mesh arrives. Do not forward status through the main
        // renderer until Mini has independently acknowledged the session ending.
        session.state = 'in-game'; session.emit('state', { state: 'in-game' });
        services.emit('status-changed', { state: 'in-game' });
        await click('view');
        await until(() => inMini("!document.querySelector('.view-status').hidden"), 'view waiting for its first frame');
        session.state = 'stopping'; session.emit('state', { state: 'stopping' });
        session.state = 'stopped'; session.emit('state', { state: 'stopped' });
        await until(() => inMini("document.querySelector('.play-label').textContent === 'Play together' && document.querySelector('.stage').hidden"), 'world closed during initial loading');
        assert.equal(request, null);
        assert.equal(win.isVisible(), false);
        services.emit('status-changed', { state: 'stopped' });
        services.emit('update-state', { state: 'ready', version: '1.0.0' });
        await until(() => inMini("!document.querySelector('[data-action=update]').hidden"), 'mini update ready');
        await click('update').catch(() => {});
        await until(() => win.isVisible() && mini.isDestroyed() && restarted, 'main window restored for update');
    } finally {
        if (!win.isVisible()) await run("window.aroMini.action('expand')").catch(() => {});
        session.state = oldState;
        session.emit('state', { state: oldState });
        services.emit('status-changed', { state: oldState });
        services.stop = oldStop;
        services.restartToUpdate = oldRestart;
        delete session.setView;
        delete session.setViewCamera;
        win.hide();
    }
}
