// Main window creation. Takes BrowserWindow as a parameter so the pure option
// builder can be tested without electron.
import { fileURLToPath } from 'node:url';
import { ACCOUNT_RESET_ARG } from './app-mode.js';

export function titleBarColors(dark) {
    return { color: '#00000000', symbolColor: dark ? '#eeeeec' : '#232323', height: 32 };
}

// The window buttons over the first-run screen: no fill of their own, so the welcome scene shows
// through (Electron 44 draws a transparent overlay on Windows), white symbols in either theme.
export const FIRST_RUN_TITLE_BAR = Object.freeze({ color: '#00000000', symbolColor: '#ffffff', height: 32 });

// accountReset (app-mode.js accountResetEnabled): only then does the preload expose staging's account reset to this window.
export function buildWindowOptions({ preloadPath, show = false, backgroundColor = '#191919', dark = true, appName = 'Aro', accountReset = false } = {}) {
    return {
        width: 1080,
        height: 800,
        minWidth: 640,
        minHeight: 580,
        show,
        title: appName,
        icon: fileURLToPath(new URL('../assets/companion.ico', import.meta.url)),
        titleBarStyle: 'hidden',
        titleBarOverlay: titleBarColors(dark),
        backgroundColor,
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            preload: preloadPath,
            spellcheck: false,
            ...(accountReset === true ? { additionalArguments: [ACCOUNT_RESET_ARG] } : {})
        }
    };
}

export function createMainWindow({ BrowserWindow, preloadPath, rendererPath, show = false, backgroundColor, dark, appName = 'Aro', accountReset = false }) {
    const win = new BrowserWindow(buildWindowOptions({ preloadPath, show, backgroundColor, dark, appName, accountReset }));
    win.setMenu(null);
    win.on('page-title-updated', (event) => { event.preventDefault(); win.setTitle(appName); });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => {
        event.preventDefault();
    });
    // loadFile rejects when the load is aborted; the caller observes load events.
    win.loadFile(rendererPath, appName === 'Aro Staging' ? { query: { staging: '1' } } : undefined).catch((err) => {
        console.error(`Failed to load the renderer: ${err.message}`);
    });
    return win;
}
