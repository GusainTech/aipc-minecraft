import { setSmokeViewport } from './smoke-viewport.js';
// Smoke proof of the Blueprints tab (F-blueprint-browser) with a made-up catalog: no internet, no game. It opens
// the tab from the sidebar, waits for the cards, gives one build to Aro (the idle smoke session keeps it for the
// next game), searches with no match, shows the next page and goes back to the chat. With --capture-dir it saves
// light and dark captures. No electron import; main.js passes the window and nativeTheme.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

// Giant house is one box of 30 × 25 × 30 = 22,500 blocks, more than one job of Aro's places.
const TITLES = [['Cozy Oak Cabin', 'Werti'], ['Giant house', 'Mopsi', { x: 30, y: 25, z: 30 }], ['Riverside Windmill', 'Mira'], ['Stone Watch Tower', 'Tobi'],
    ['Wheat Farm 9×9', 'Werti'], ['Small house 6', 'Jun'], ['Desert Temple Ruins', 'Ari'], ['Medieval Blacksmith', 'Kael'], ['Bamboo Tea House', 'Hana'],
    ['Spruce Starter Base', 'Ola'], ['Cherry Blossom Bridge', 'Rin'], ['Iron Farm', 'Max'], ['Lighthouse', 'Sol']];
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A real Litematica file (gzip NBT): one region, a solid box of stone, so the app reads it as it reads any download.
export function boxLitematic({ x, y, z }) {
    const parts = [];
    const put = (...bytes) => parts.push(Buffer.from(bytes));
    const text = (value) => { const bytes = Buffer.from(value, 'utf8'), length = Buffer.alloc(2); length.writeUInt16BE(bytes.length); parts.push(length, bytes); };
    const int = (value) => { const bytes = Buffer.alloc(4); bytes.writeInt32BE(value); parts.push(bytes); };
    const named = (type, name) => { put(type); text(name); };
    const point = (name, value) => { named(10, name); for (const axis of ['x', 'y', 'z']) { named(3, axis); int(value[axis]); } put(0); };
    const block = (name) => { named(8, 'Name'); text(`minecraft:${name}`); put(0); };
    named(10, '');
    named(3, 'Version'); int(6);
    named(3, 'MinecraftDataVersion'); int(4435);
    named(10, 'Metadata'); named(8, 'Name'); text('Smoke'); put(0);
    named(10, 'Regions'); named(10, 'main');
    point('Position', { x: 0, y: 0, z: 0 }); point('Size', { x, y, z });
    named(9, 'BlockStatePalette'); put(10); int(2); block('air'); block('stone');
    // Two bits a block, every block palette entry 1 (stone).
    const longs = Math.ceil((x * y * z * 2) / 64);
    named(12, 'BlockStates'); int(longs); parts.push(Buffer.alloc(longs * 8, 0x55));
    put(0, 0, 0);
    return new Uint8Array(gzipSync(Buffer.concat(parts)));
}
export const GIANT_HOUSE = TITLES[1][2];
const TOO_BIG = 'Too big for Aro: 22,500 blocks (20,000 at most)';

/** A catalog with thirteen builds on two pages, previews from the app's own pictures. */
export function createSmokeBlueprintCatalog({ assetsDir }) {
    let previews = null;
    function pictures() {
        previews ??= Promise.all(['mc-world.webp', 'mc-worlds.webp', 'mc-title.webp', 'mc-chat.webp'].map(async (name) => {
            try { return `data:image/webp;base64,${(await fs.readFile(path.join(assetsDir, 'how-to-play', name))).toString('base64')}`; } catch { return null; }
        }));
        return previews;
    }
    const items = (from, to, shots) => TITLES.slice(from, to).map(([title, author], i) => ({ id: id(from + i + 1), title, authors: [author], format: 'litematic',
        pageUrl: null, created: null, preview: (from + i) % 5 === 4 ? null : shots[(from + i) % shots.length] }));
    return {
        async browse({ query = '', page = 1 } = {}) {
            const shots = await pictures();
            if (query) return { ok: true, query, page: 1, pages: 1, more: false, total: 0, items: [] };
            return page === 1 ? { ok: true, query, page: 1, pages: 2, more: true, total: TITLES.length, items: items(0, 8, shots) }
                : { ok: true, query, page: 2, pages: 2, more: false, total: TITLES.length, items: items(8, 13, shots) };
        },
        download(value) {
            const index = TITLES.findIndex((_title, i) => id(i + 1) === value);
            return index < 0 ? { ok: false, error: 'That build is no longer listed. Search again.' }
                : { ok: true, name: `${TITLES[index][0].replace(/[^\p{L}\p{N} ]+/gu, ' ').trim()}.litematic`, title: TITLES[index][0],
                    bytes: boxLitematic(TITLES[index][2] ?? { x: 3, y: 3, z: 3 }) };
        },
        pageUrl: () => null
    };
}

export async function checkBlueprintsUi(win, captureDir, nativeTheme) {
    const run = (code) => win.webContents.executeJavaScript(code);
    async function until(code, what = code, timeoutMs = 4000) {
        const end = Date.now() + timeoutMs;
        while (Date.now() < end) {
            if (await run(code)) return;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await capture('blueprints-failure');
        const status = await run("document.getElementById('blueprints-status').textContent");
        throw new Error(`Blueprints UI did not settle: ${what} (status: ${status})`);
    }
    async function capture(name) {
        if (!captureDir) return;
        assert.ok(path.isAbsolute(captureDir));
        win.showInactive();
        await run('Promise.all([...document.querySelectorAll(".bp-thumb img")].map(img => img.decode().catch(() => {}))).then(() => document.fonts.ready).then(() => true)');
        await new Promise((resolve) => setTimeout(resolve, 500));
        await fs.mkdir(captureDir, { recursive: true });
        const image = await win.webContents.capturePage(undefined, { stayAwake: true });
        await fs.writeFile(path.join(captureDir, `${name}.png`), image.toPNG());
    }
    const noOverflow = () => run('document.documentElement.scrollWidth <= innerWidth && document.querySelector(".bp-scroll").scrollWidth <= document.querySelector(".bp-scroll").clientWidth');

    const theme = nativeTheme?.themeSource, size = win.getSize();
    if (captureDir && nativeTheme) nativeTheme.themeSource = 'light';
    await run("document.getElementById('nav-blueprints').click(), true");
    await until("document.querySelector('.app-main').dataset.view === 'blueprints' && document.querySelectorAll('#blueprints-grid .bp-card:not(.bp-skeleton)').length === 8", 'eight cards');
    assert.equal(await run("getComputedStyle(document.getElementById('conversation')).display"), 'none', 'the chat is out of the way');
    assert.equal(await run("document.getElementById('nav-blueprints').getAttribute('aria-current')"), 'page');
    // The first visit's spotlight tour: five steps, Aro explaining each lit part. The tab has no New pill.
    // Step 4 walks over to Chat to light the message box (where a file from another site goes); the end comes back.
    await until("!document.getElementById('tour').hidden && window.AroTour.running()", 'the tour');
    assert.equal(await run("document.getElementById('nav-builds-new')"), null, 'no New pill on Builds');
    for (let step = 1; step <= 5; step++) {
        await until(`document.getElementById('tour-count').textContent === '${step}/5'`, `tour step ${step}`);
        assert.equal(await run("document.activeElement.id"), 'tour-next', 'the bubble takes the focus');
        if (step === 4) {
            assert.equal(await run("document.querySelector('.app-main').dataset.view"), 'chat', 'step 4 shows Chat');
            assert.equal(await run("document.getElementById('tour-hole').dataset.empty"), 'false', 'the message box is lit');
        }
        if (captureDir) await new Promise((resolve) => setTimeout(resolve, 450));
        await capture(`builds-tour-${step}-light`);
        await run("document.getElementById('tour-next').click(), true");
    }
    await until("document.getElementById('tour').hidden && !window.AroTour.running()", 'the tour closed');
    assert.equal(await run("document.querySelector('.app-main').dataset.view"), 'blueprints', 'the tour ends back on Builds');
    await run("document.getElementById('nav-blueprints').click(), true");
    assert.equal(await run("document.getElementById('tour').hidden"), true, 'the tour shows once');
    assert.equal(await run("document.getElementById('blueprints-count').textContent"), '13 builds');
    assert.equal(await noOverflow(), true, 'no sideways scroll');
    assert.match(await run("document.getElementById('image-files').accept"), /\.litematic/, 'the chat’s + takes a schematic');
    assert.ok(await run("document.querySelector('.app-nav').getBoundingClientRect().top < document.getElementById('companion-identity').getBoundingClientRect().top"), 'the sections sit above Aro');
    assert.deepEqual(await run("[...document.querySelectorAll('#blueprints-sites [data-site]')].map(b => b.dataset.site)"), ['planetminecraft', 'abfielder', 'minecraft-schematics'], 'the other sites are linked');
    assert.equal(await run("document.querySelectorAll('.bp-thumb img').length"), 7, 'a build without a preview shows the placeholder');
    await capture('blueprints-light');

    await run("document.querySelector('#blueprints-grid .bp-card .bp-give').click(), true");
    await until("document.getElementById('blueprints-status').textContent === 'Aro gets it when it joins your world. Keep Aro open until then.'", 'the note after giving', 65000);
    assert.equal(await run("document.querySelector('#blueprints-grid .bp-card .bp-give').textContent"), 'Ready for Aro');
    await capture('blueprints-given-light');
    // Giant house is more than one job places: its card says why in place of Give to Aro (counted with engine/,
    // so smoke needs npm ci there).
    const giantCard = "document.querySelectorAll('#blueprints-grid .bp-card')[1]";
    await run(`${giantCard}.querySelector('.bp-give').click(), true`);
    await until(`!${giantCard}.querySelector('.bp-reason').hidden`, 'the reason on the too-big card (engine/ installed?)', 65000);
    assert.equal(await run(`${giantCard}.querySelector('.bp-reason').textContent`), TOO_BIG);
    assert.equal(await run(`${giantCard}.querySelector('.bp-give').hidden`), true, 'no Give to Aro on a build Aro cannot take');
    assert.equal(await run("document.getElementById('blueprints-status').textContent"), TOO_BIG);
    await capture('blueprints-too-big-light');
    // Browse other sites opens its small window over the tab and closes again.
    await run("document.getElementById('blueprints-browse').click(), true");
    await until("document.getElementById('blueprints-sites-dialog').open", 'the sites window');
    await capture('blueprints-sites-light');
    await run("document.getElementById('blueprints-sites-close').click(), true");
    await until("!document.getElementById('blueprints-sites-dialog').open", 'the sites window closed');

    // Page numbers: page 2 takes the place of page 1.
    assert.deepEqual(await run("[...document.querySelectorAll('#blueprints-pager .bp-page')].map(b => b.textContent)"), ['‹ Previous', '1', '2', 'Next ›']);
    await run("document.querySelector('#blueprints-pager [aria-label=\"Page 2\"]').click(), true");
    await until("document.querySelectorAll('#blueprints-grid .bp-card:not(.bp-skeleton)').length === 5 && document.querySelector('#blueprints-pager [aria-current=page]')?.textContent === '2'", 'the second page');
    await capture('blueprints-page-2-light');
    await run("document.querySelector('#blueprints-pager [aria-label=\"Page 1\"]').click(), true");
    await until("document.querySelectorAll('#blueprints-grid .bp-card:not(.bp-skeleton)').length === 8", 'the first page again');
    if (captureDir && nativeTheme) {
        nativeTheme.themeSource = 'dark';
        await run("document.querySelector('.bp-scroll').scrollTop = 0, true");
        await capture('blueprints-dark');
        await setSmokeViewport(win, 780, 720);
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(await noOverflow(), true, 'no sideways scroll when compact');
        await capture('blueprints-compact-dark');
        nativeTheme.themeSource = theme;
        await setSmokeViewport(win, size[0], size[1]);
    }

    await run("document.getElementById('blueprints-query').value = 'zzz', document.getElementById('blueprints-search').requestSubmit(), true");
    await until("!document.getElementById('blueprints-state').hidden && document.getElementById('blueprints-state-text').textContent.startsWith('No builds match')", 'the empty search');
    await run("document.getElementById('blueprints-query').value = '', document.getElementById('blueprints-query').dispatchEvent(new Event('input')), true");
    await until("document.querySelectorAll('#blueprints-grid .bp-card:not(.bp-skeleton)').length === 8", 'the newest builds again');
    assert.equal(await run("document.querySelector('#blueprints-grid .bp-card .bp-give').textContent"), 'Ready for Aro', 'a given build stays marked');
    assert.equal(await run(`${giantCard}.querySelector('.bp-reason').textContent`), TOO_BIG, 'a too-big build stays marked');

    await run("document.getElementById('nav-chat').click(), true");
    await until("document.querySelector('.app-main').dataset.view === 'chat' && document.getElementById('blueprints').hidden", 'back to the chat');
    assert.notEqual(await run("getComputedStyle(document.getElementById('conversation')).display"), 'none');

    // The same build from another site, dropped onto the chat.
    const giant = Buffer.from(boxLitematic(GIANT_HOUSE)).toString('base64');
    await run(`(() => {
        const bytes = Uint8Array.from(atob('${giant}'), (c) => c.charCodeAt(0)), files = new DataTransfer();
        files.items.add(new File([bytes], 'Giant house.litematic'));
        document.getElementById('conversation').dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }));
        return true;
    })()`);
    await until(`!document.getElementById('notice').hidden && document.getElementById('notice').textContent === '${TOO_BIG}'`, 'the dropped file refused for its size');
    if (captureDir && nativeTheme) nativeTheme.themeSource = 'light';
    await capture('chat-drop-too-big-light');
    if (captureDir && nativeTheme) nativeTheme.themeSource = theme;
    return true;
}
