import { setSmokeViewport } from './smoke-viewport.js';
// Offline shell proof, including Windows' native caption controls. capturePage sees only Chromium,
// so optional captures select this window's desktop source and keep its full native frame (#287).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkTitleStrip } from './smoke-titlebar.js';

export async function checkWindowChrome(win, nativeTheme, captureDir, desktopCapturer, screen) {
    const run = code => win.webContents.executeJavaScript(code);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const original = { theme: nativeTheme.themeSource, bounds: win.getBounds(), maximized: win.isMaximized(), visible: win.isVisible() };
    const problems = [], layouts = [];
    const until = async predicate => {
        for (let i = 0; i < 100; i++) { if (await predicate()) return; await pause(20); }
        throw new Error('The smoke window did not finish changing its native chrome');
    };
    try {
        win.showInactive();
        for (const theme of ['light', 'dark']) {
            nativeTheme.themeSource = theme;
            for (const maximized of [false, true]) {
                if (maximized) win.maximize();
                else { win.unmaximize(); await setSmokeViewport(win, 1080, 800); }
                await until(() => win.isMaximized() === maximized);
                for (const view of ['chat', 'builds', 'settings']) {
                    await run(`document.getElementById('settings-dialog').close(); document.getElementById('${view === 'builds' ? 'nav-blueprints' : 'nav-chat'}').click(); ${view === 'settings' ? "document.getElementById('settings-open').click();" : ''} true`);
                    await pause(180);
                    const label = `window-${theme}-${maximized ? 'maximized' : 'restored'}-${view}`;
                    const layout = await run(`(() => {
                        const overlay = navigator.windowControlsOverlay.getTitlebarAreaRect();
                        const rect = document.getElementById('blueprints-browse').getBoundingClientRect();
                        return { overlay: { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height },
                            browse: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
                    })()`);
                    layout.label = label;
                    layouts.push(layout);
                    if (captureDir) {
                        assert.ok(path.isAbsolute(captureDir));
                        const bounds = win.getBounds(), scale = screen.getDisplayMatching(bounds).scaleFactor;
                        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: Math.round(bounds.width * scale), height: Math.round(bounds.height * scale) } });
                        const windowId = win.getMediaSourceId().split(':')[1];
                        const source = sources.find(value => value.id.split(':')[1] === windowId);
                        assert.ok(source && !source.thumbnail.isEmpty(), 'The smoke window has a native window capture');
                        layout.sourceId = source.id;
                        layout.capture = source.thumbnail.getSize();
                        await fs.mkdir(captureDir, { recursive: true });
                        await fs.writeFile(path.join(captureDir, `${label}.png`), source.thumbnail.toPNG());
                    }
                    try { await checkTitleStrip(run, label); } catch (error) { problems.push(error.message); }
                    if (view === 'builds') {
                        await run("document.querySelector('.bp-scroll').scrollTop = 60; true");
                        try { await checkTitleStrip(run, `${label} scrolled`); } catch (error) { problems.push(error.message); }
                        await run("document.querySelector('.bp-scroll').scrollTop = 0; true");
                    }
                }
            }
        }
        if (captureDir) await fs.writeFile(path.join(captureDir, 'window-chrome-proof.json'), JSON.stringify({ layouts, problems }, null, 2));
        assert.deepEqual(problems, [], 'Chat, Builds and Settings stay clear of native window controls in both themes and sizes');
    } finally {
        await run("document.getElementById('settings-dialog').close(); document.getElementById('nav-chat').click(); true");
        nativeTheme.themeSource = original.theme;
        win.unmaximize(); win.setBounds(original.bounds);
        if (original.maximized) win.maximize();
        if (!original.visible) win.hide();
    }
}
