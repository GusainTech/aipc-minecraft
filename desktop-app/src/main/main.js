// Electron entry point. Wires single instance, deep links, the window, IPC,
// services and the smoke runner. Business logic lives in the other modules.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, Notification, safeStorage, screen, session, shell, nativeTheme, utilityProcess } from 'electron';
import electronUpdater from 'electron-updater';
import { findDeepLinkInArgv } from '../core/deeplink.js';
import { createInertSocket, createMulticastSocket } from '@companion/minecraft-lan/lan-discovery.js';
import { accountResetEnabled, detectMode, friendShareEnabled, shouldRegisterProtocol, protocolClientArgs, smokeUserDataArg, smokeUserDataProblem, APP_USER_MODEL_ID, USER_DATA_DIR_NAME, SMOKE_USER_DATA_PREFIX } from './app-mode.js';
import { createMainWindow, titleBarColors, FIRST_RUN_TITLE_BAR } from './window.js';
import { createMiniWindow } from './mini-window.js';
import { createRatingWindow } from './rating-window.js';
import { createServices } from './services.js';
import { CompanionSession } from './companion-session.js';
import { launchCompanion, spawnCompanion } from './companion-process.js';
import { createSchematicSizer } from './schematic-sizer.js';
import { killProcessTree } from '../core/process-tree.js';
import { registerIpc } from './ipc.js';
import { createSecureStore } from './secure-store.js';
import { checkConversationUi } from './smoke-conversation.js';
import { checkFriendShareUi } from './smoke-friend-share.js';
import { checkFriendsTabUi } from './smoke-friends.js';
import { checkAvatarUi } from './smoke-avatar.js';
import { checkBlueprintsUi, createSmokeBlueprintCatalog } from './smoke-blueprints.js';
import { checkWindowChrome } from './smoke-window-chrome.js';
import { checkSidebarLayout } from './smoke-sidebar.js';
import { checkMainViewButton, checkMini } from './smoke-mini.js';
import { checkAccountResetUi } from './smoke-account-reset.js';
import { currentSmokeStep, smokeStep, smokeSteps } from './smoke-steps.js';
import { hostedGatewayFromPackage } from '../core/hosted-service-config.js';
import { createAppUpdater } from './app-updater.js';
import { isUninstallCleanup, runUninstallCleanup } from './uninstall-cleanup.js';
import { createQuitFlow, createRendererRecovery, createSessionEnd, relaunchArgs } from './app-lifecycle.js';
import { createStagingPerformanceLog } from './performance-log.js';
import { startNativeView } from '../core/native-view.js';
import { prepareNativeViewJar } from '../core/native-view-install.js';

const MAIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD_PATH = path.join(MAIN_DIR, '..', 'preload', 'preload.cjs');
const RENDERER_PATH = path.join(MAIN_DIR, '..', 'renderer', 'index.html');
const RENDERER_URL = pathToFileURL(RENDERER_PATH).href;

function packagedGatewayUrl() {
    // Fixed embedded app metadata only; no user file, environment or renderer input.
    try {
        const file = new URL('../../package.json', import.meta.url);
        if (fs.statSync(file).size > 128 * 1024) return '';
        return hostedGatewayFromPackage(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch { return ''; }
}

// Capture runs write about 160 PNG files and redraw the Aro art after each reload (about 43 s on 2026-10-19;
// about 60 s with the first-run and How to play screens at two sizes, 2026-10-20; up to 75 s by 2026-10-26).
// Both limits are generous on purpose: on a busy PC (a game or a build beside it) an ordinary run took up
// to 24 s and failed the old 25 s limit with nothing wrong in the app, and 72 s with eight of twelve cores busy (#215).
// A stuck step still ends the run.
const SMOKE_WATCHDOG_MS = process.argv.includes('--capture-dir') ? 300000 : 120000;
const SMOKE_ADVERT = '[MOTD]Smoke Test World[/MOTD][AD]25565[/AD]';
const API_MEMBERS = [
    'listWorlds', 'addManualWorld', 'invite', 'stop', 'getStatus', 'getConversation', 'sendMessage',
    'onWorldsChanged', 'onStatusChanged', 'onLogLine', 'onNotice',
    'getSettings', 'setTheme', 'setLanDiscovery', 'setImproveAro', 'answerDataNotice', 'trackUsage', 'setCallName', 'confirmAdult', 'confirmBackup', 'setFirstRunChrome', 'openDiscord', 'onSettingsChanged', 'getHelperState', 'onHelperStateChanged',
    'onInviteProgress', 'startFriendShare', 'stopFriendShare',
    'getCharacter', 'saveCharacter', 'skipCharacter',
    'addSchematic', 'browseBlueprints', 'addBlueprint', 'openBlueprintPage', 'markBuildsTourSeen', 'markFriendsTourSeen',
    'getUpdateState', 'restartToUpdate', 'onUpdateStateChanged'
];

const mode = detectMode({ argv: process.argv, env: process.env });
let mainWindow = null;
let miniWindow = null;
let ratingWindow = null;
let performanceLog = null;
let services = null;
let updates = null;
let ipc = null;
let inertSocket = null;
let protocolRegistration = 'skipped';
let rendererReady = false;
const noticeQueue = [];
// Quitting lets Aro leave the world and save first; a second start meanwhile opens the app again afterwards
// (app-lifecycle.js).
const quitFlow = createQuitFlow({
    dispose: async () => { updates?.dispose(); await services.dispose(); await performanceLog?.close(); },
    afterDispose: () => { miniWindow?.dispose(); ratingWindow?.dispose(); ipc?.dispose(); },
    quit: () => app.quit(),
    relaunch: (argv) => app.relaunch({ args: relaunchArgs(argv, { appPath: process.defaultApp ? path.resolve(process.argv[1]) : null }) }),
    notifyRelaunch: () => {
        if (!Notification.isSupported()) return;
        new Notification({ title: 'Aro is closing', body: 'Aro is leaving your world and saving what it remembers. It opens again in a moment.' }).show();
    }
});

function printSmokeResult(ok, checks) {
    console.log(`SMOKE_RESULT ${JSON.stringify({ ok, checks, steps: smokeSteps() })}`);
}

// Before anything (the single-instance lock included) resolves the userData folder.
if (mode.smoke) {
    // scripts/smoke.js passes its temp folder and removes it after this process exits. A bare
    // `electron . --smoke` makes its own, which nothing removes. A passed folder must be the
    // runner's fresh one, so smoke never runs on a real userData folder; anything else ends the
    // run here, before the folder is used.
    const given = smokeUserDataArg(process.argv);
    const refused = given.error ?? (given.dir && smokeUserDataProblem(given.dir));
    if (refused) {
        printSmokeResult(false, { error: refused });
        process.exit(1);
    }
    app.setPath('userData', given.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), SMOKE_USER_DATA_PREFIX)));
    app.disableHardwareAcceleration();
} else {
    app.setPath('userData', path.join(app.getPath('appData'), USER_DATA_DIR_NAME));
}

const appName = app.isPackaged && app.getName() === 'Aro Staging' ? 'Aro Staging' : 'Aro';
app.setAppUserModelId(appName === 'Aro Staging' ? `${APP_USER_MODEL_ID}.staging` : APP_USER_MODEL_ID);
// Staging's account reset (owner request 2026-11-18): the Aro Staging install only (and a source smoke run); a production
// build has no button, no preload member and no IPC handler for it.
const accountReset = accountResetEnabled({ appName, isPackaged: app.isPackaged, mode });

function sendNotice(notice) {
    if (rendererReady && ipc) {
        ipc.sendNotice(notice);
    } else {
        noticeQueue.push(notice);
    }
}

// A friend page's address code: six random characters, or a nickname, a dash and four (server relay-ticket.js).
const FRIEND_CODE = /^(?:[a-z0-9]{6}|[a-z0-9]{1,12}-[a-z0-9]{4})$/;
let pendingFriendLink = null;

function flushNotices() {
    while (noticeQueue.length > 0) {
        ipc.sendNotice(noticeQueue.shift());
    }
}

// A deep link only tells the user what to do next. It never starts the companion:
// that needs an explicit Play together click on a detected world.
function handleDeepLink(result) {
    if (!result) {
        return;
    }
    if (result.ok) {
        // Log only whether a token is present, never its value.
        console.log(`Deep link received: action=${result.action}, token=${result.token ? 'present' : 'absent'}`);
        // A friend page's Open in Aro carries the friend's address code: the Friends tab joins that world.
        if (result.action === 'join' && FRIEND_CODE.test(result.token ?? '')) {
            if (rendererReady && services) services.emit('friend-link', { code: result.token });
            else pendingFriendLink = result.token;
            return;
        }
        sendNotice({
            level: 'info',
            message: 'Invite link received. Click Play together to choose your world.'
        });
    } else {
        console.warn(`Ignored an invalid deep link: ${result.reason}`);
        sendNotice({ level: 'warn', message: 'Ignored an invalid invite link.' });
    }
}

// Only an installed hosted release updates itself: its installer wrote resources/app-update.yml
// with the generic feed of its website (scripts/build-release.js). Dev, smoke, test and e2e runs never check.
function createUpdates() {
    const enabled = !mode.smoke && !mode.test && !mode.e2e && app.isPackaged && packagedGatewayUrl()
        && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    const quiet = () => {};
    return createAppUpdater({
        updater: enabled ? new electronUpdater.NsisUpdater() : null,
        isBusy: () => Boolean(services?.isCompanionActive()),
        quit: () => app.quit(),
        log: (line) => console.warn(line),
        logger: { info: quiet, debug: quiet, warn: (line) => console.warn(`[updater] ${line}`), error: quiet }
    });
}

function focusWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        return;
    }
    miniWindow?.close();
    if (mainWindow.isMinimized()) {
        mainWindow.restore();
    } else if (!mainWindow.isVisible()) {
        mainWindow.show();
    }
    mainWindow.focus();
}

// The browser came back from a sign-in. Windows keeps a background app from taking the foreground: focus() alone left this
// window behind the browser (measured 2026-11-04, 3 of 3), and restoring it from minimized put it on top (10 of 10). There
// is no isFocused() check: it still said true with the browser in front.
function bringWindowForward() {
    if (!mainWindow || mainWindow.isDestroyed()) {
        return;
    }
    if (process.platform === 'win32') {
        mainWindow.minimize();
        mainWindow.restore();
    }
    focusWindow();
}

async function runSmoke(win) {
    // Native resize/restore checks must never take the owner's keyboard focus. DOM keyboard
    // checks use DevTools focus emulation in smoke-focus.js instead.
    win.setFocusable(false);
    const checks = {};
    const startupPassed = () => checks.apiPresent === true
        && checks.noNodeGlobals === true
        && checks.syntheticWorldListed === true
        && checks.protocolSkipped === true
        && checks.sessionIdle === true;
    const finish = async (ok) => {
        smokeStep('checks done');
        printSmokeResult(ok, checks);
        await services.dispose();
        app.exit(ok ? 0 : 1);
    };
    const run = (code) => win.webContents.executeJavaScript(code);
    // The checks turn background throttling off so a covered window keeps drawing. A reload gives the
    // page a new render widget, and one made while another window covers the smoke window starts hidden:
    // throttling off only stops later hides, so the page drew nothing and a capture waited for a frame
    // until the watchdog (the interview step, 2026-10-27). Turning it off again shows that widget.
    win.webContents.on('did-finish-load', () => {
        if (!win.webContents.getBackgroundThrottling()) win.webContents.setBackgroundThrottling(false);
    });
    smokeStep('window loaded');
    try {
        checks.apiPresent = await run(
            `(() => { const api = window.companion; return !!api && ${JSON.stringify(API_MEMBERS)}.every((name) => typeof api[name] === 'function'); })()`
        ) === true;
        checks.noNodeGlobals = await run(
            "typeof require === 'undefined' && typeof process === 'undefined'"
        ) === true;

        inertSocket.emit('message', Buffer.from(SMOKE_ADVERT), { address: '127.0.0.1' });
        checks.syntheticWorldListed = await run(
            'window.companion.listWorlds().then((worlds) => worlds.length)'
        ) === 1;

        checks.protocolSkipped = protocolRegistration === 'skipped';
        checks.sessionIdle = services.session.state === 'idle';
        if (process.argv.includes('--startup-only')) {
            checks.scope = 'startup';
            return finish(startupPassed());
        }

        const captureIndex = process.argv.indexOf('--capture-dir');
        const friendsTabProof = process.argv.includes('--friends-proof');
        const friendProof = friendsTabProof || process.argv.includes('--friend-share-proof');
        if (friendProof) {
            checks.scope = friendsTabProof ? 'friends-tab' : 'friend-share';
            await services.confirmAdult(18);
            await services.setCallName('Smoke');
            await services.skipCharacter();
        }
        const uiProof = friendsTabProof ? checkFriendsTabUi : friendProof ? checkFriendShareUi : process.argv.includes('--avatar-proof') ? checkAvatarUi : checkConversationUi;
        checks.conversationUi = await uiProof(win, services, captureIndex < 0 ? null : process.argv[captureIndex + 1], nativeTheme);
        // The Blueprints tab with the made-up catalog (smoke-blueprints.js); the avatar proof is about the figure only.
        checks.blueprintsUi = friendProof || uiProof === checkAvatarUi ? true : await checkBlueprintsUi(win, captureIndex < 0 ? null : process.argv[captureIndex + 1], nativeTheme);
        // The sidebar at the sizes players use, every item showing (smoke-sidebar.js).
        if (!friendProof && uiProof !== checkAvatarUi) smokeStep('sidebar layout');
        checks.sidebarLayout = friendProof || uiProof === checkAvatarUi ? true : await checkSidebarLayout(win, services, captureIndex < 0 ? null : process.argv[captureIndex + 1], nativeTheme);
        checks.windowChrome = friendProof || process.platform !== 'win32' || uiProof === checkAvatarUi;
        if (!checks.windowChrome) {
            smokeStep('native window controls');
            await checkWindowChrome(win, nativeTheme, captureIndex < 0 ? null : process.argv[captureIndex + 1], desktopCapturer, screen);
            checks.windowChrome = true;
        }
        smokeStep('main window Aro’s view button');
        await checkMainViewButton(win, services, () => BrowserWindow.getAllWindows(), captureIndex < 0 ? null : process.argv[captureIndex + 1]);
        checks.mainViewButton = true;
        smokeStep('mini window and first-person preview');
        if (!friendProof) await checkMini(win, services, () => BrowserWindow.getAllWindows(), captureIndex < 0 ? null : process.argv[captureIndex + 1]);
        checks.mini = true;
        // Staging's account reset (smoke-account-reset.js): last, since it puts the window back on the first run.
        checks.accountReset = friendProof || uiProof === checkAvatarUi;
        if (!checks.accountReset) {
            smokeStep('staging account reset');
            checks.accountReset = await checkAccountResetUi(win, services, captureIndex < 0 ? null : process.argv[captureIndex + 1], nativeTheme);
        }
    } catch (err) {
        checks.error = String(err && err.message ? err.message : err);
    }
    const ok = startupPassed()
        && checks.conversationUi === true
        && checks.blueprintsUi === true
        && checks.sidebarLayout === true
        && checks.windowChrome === true
        && checks.mainViewButton === true
        && checks.mini === true
        && checks.accountReset === true;
    await finish(ok);
}

function startApp() {
    if (shouldRegisterProtocol({ argv: process.argv, env: process.env })) {
        try {
            app.setAsDefaultProtocolClient(...protocolClientArgs({
                defaultApp: process.defaultApp,
                execPath: process.execPath,
                argv: process.argv
            }));
            protocolRegistration = 'registered';
        } catch (err) {
            console.warn(`Protocol registration failed: ${err.message}`);
            protocolRegistration = 'failed';
        }
    } else {
        protocolRegistration = 'skipped';
    }

    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
        callback(false);
    });

    updates = createUpdates();
    // The companion on this PC runs in a utility process from resources/companion
    // (staged by npm run stage:companion); the brain and memory stay on the server.
    const companionSourceDir = app.isPackaged ? path.join(process.resourcesPath, 'companion') : path.join(MAIN_DIR, '../../build/companion');
    // A schematic's cells are counted by that companion's engine before Aro gets it (schematic-sizer.js). Smoke has
    // no staged companion in a source run and counts with this checkout's engine/. Packaged smoke uses its shipped engine.
    const schematicSizer = createSchematicSizer({ fork: (...args) => utilityProcess.fork(...args), entry: path.join(MAIN_DIR, '../companion/schematic-size-entry.js'),
        sourceDir: mode.smoke && !app.isPackaged ? path.join(MAIN_DIR, '../../../../engine') : companionSourceDir });
    performanceLog = createStagingPerformanceLog({ appName, appVersion: app.getVersion(), mode, localAppData: process.env.LOCALAPPDATA });
    async function nativeJar(signal) {
        signal?.throwIfAborted();
        const bundledJar = app.isPackaged ? path.join(process.resourcesPath, 'native-view/native-view-agent.jar')
            : path.join(MAIN_DIR, '../../build/native-view/native-view-agent.jar');
        return (await prepareNativeViewJar({ jar: bundledJar })).jar;
    }
    const companionSession = !mode.smoke ? new CompanionSession({
        launch: (params) => launchCompanion({ ...params, fork: (...args) => utilityProcess.fork(...args), entry: path.join(MAIN_DIR, '../companion/companion-entry.js'),
            killTree: (pid) => killProcessTree(pid) }),
        spawn: (params) => spawnCompanion({ ...params, fork: (...args) => utilityProcess.fork(...args), entry: path.join(MAIN_DIR, '../companion/companion-entry.js'),
            killTree: (pid) => killProcessTree(pid) }),
        companionRef: JSON.parse(fs.readFileSync(path.join(MAIN_DIR, '../../companion.lock.json'), 'utf8')).ref,
        companionSourceDir,
        nativeView: async params => startNativeView({ ...params, jar: await nativeJar(params.signal) }),
        diagnostics: performanceLog.enabled,
        onUpdateRequired: () => { void updates?.requireUpdate?.(); }
    }) : null;
    companionSession?.on('performance', event => {
        if (event.pipeline === true) performanceLog.recordPipeline(event.metrics);
        else performanceLog.record(event.metrics);
    });
    services = createServices({
        mode,
        updates,
        env: process.env,
        isPackaged: app.isPackaged,
        buildGatewayUrl: app.isPackaged ? packagedGatewayUrl() : '',
        resourcesPath: process.resourcesPath || null,
        appVersion: app.getVersion(),
        accountsEnabled: !mode.smoke && !mode.test && !mode.e2e,
        openAccountBrowser: (url) => shell.openExternal(url),
        focusApp: bringWindowForward,
        // The companion's memories belong to our cloud; the companion runs on this PC (none in smoke, where the
        // services keep an idle session).
        session: companionSession,
        // The encrypted device token store. Smoke, test and e2e never get it (e2e live runs on the
        // real userData); services then use an in-memory store.
        secureStore: mode.smoke || mode.test || mode.e2e
            ? undefined
            : createSecureStore({ file: path.join(app.getPath('userData'), 'gateway-device.bin'), safeStorage }),
        // Smoke and e2e need LAN discovery on; otherwise the stored setting decides (default off).
        lanDiscovery: mode.smoke || mode.e2e ? true : undefined,
        // Smoke never reaches Schemat.io: the Blueprints tab gets a made-up catalog there.
        blueprintCatalog: mode.smoke ? createSmokeBlueprintCatalog({ assetsDir: path.join(MAIN_DIR, '../renderer/assets') }) : undefined,
        measureSchematic: schematicSizer.measure,
        // Play with friends (e4mc sharing, the friend relay, the Friends tab): on for every player (owner decision 1).
        friendShare: friendShareEnabled({ appName, isPackaged: app.isPackaged, argv: process.argv }),
        accountReset,
        socketFactory: () => {
            if (mode.smoke) {
                inertSocket = createInertSocket();
                return inertSocket;
            }
            return createMulticastSocket();
        }
    });
    nativeTheme.themeSource = services.getSettings().theme;
    services.on('theme-changed', value => { nativeTheme.themeSource = value; });
    // The first-run screen asks for its own window button colors while it is open.
    let firstRunChrome = false;
    const updateWindowBackground = () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#191919' : '#ffffff');
            mainWindow.setTitleBarOverlay(firstRunChrome ? FIRST_RUN_TITLE_BAR : titleBarColors(nativeTheme.shouldUseDarkColors));
        }
    };
    nativeTheme.on('updated', updateWindowBackground);
    app.once('will-quit', () => nativeTheme.removeListener('updated', updateWindowBackground));
    services.start();
    updates?.start();

    mainWindow = createMainWindow({
        BrowserWindow,
        appName,
        accountReset,
        preloadPath: PRELOAD_PATH,
        rendererPath: RENDERER_PATH,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#191919' : '#ffffff',
        dark: nativeTheme.shouldUseDarkColors,
        show: false
    });
    miniWindow = createMiniWindow({ BrowserWindow, screen, ipcMain, main: mainWindow,
        mainUrl: RENDERER_URL, preloadPath: PRELOAD_PATH, session: services.session, restore: focusWindow,
        dark: () => nativeTheme.shouldUseDarkColors, diagnostics: appName === 'Aro Staging' || mode.smoke,
        performanceLog, track: (type, fields) => services.trackUsage(type, fields) });
    ratingWindow = createRatingWindow({ BrowserWindow, screen, ipcMain, clipboard, main: mainWindow,
        mainUrl: RENDERER_URL, preloadPath: PRELOAD_PATH, services });
    mainWindow.once('ready-to-show', () => {
        if (!mode.smoke && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
        }
    });
    mainWindow.on('closed', () => {
        miniWindow?.close();
        ratingWindow?.close();
        mainWindow = null;
    });
    // After Restart now the installer, started by Aro, brings its own window to the front: when Aro's
    // window loses focus, that window has taken over and Aro quits (src/main/app-updater.js).
    updates?.on('state', (value) => {
        if (value.state === 'installing') mainWindow?.once('blur', () => updates.handOff());
    });
    // Windows shutdown, restart or sign-out: Aro leaves the game and saves before the app ends.
    const sessionEnd = createSessionEnd({ isActive: () => Boolean(services?.isCompanionActive()), startQuit: () => app.quit() });
    mainWindow.on('query-session-end', sessionEnd.query);
    mainWindow.on('session-end', sessionEnd.end);
    // A stopped renderer is loaded again instead of leaving a blank window.
    const recoverRenderer = createRendererRecovery({
        reload: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); }
    });
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
        if (!quitFlow.quitting && !mainWindow?.isVisible() && !mode.smoke) focusWindow();
        if (!quitFlow.quitting) recoverRenderer(details);
        if (details?.reason !== 'clean-exit') services?.trackUsage('renderer_gone', { reason: details?.reason });
    });
    // A friend's invite (F-friends-tab, plan 2.5): a Windows notification for each new one; the first list after start
    // only marks what is already there. A click brings the window up.
    const seenInvites = new Set();
    let invitesKnown = false;
    services.on('friends-tab', (tab) => {
        const incoming = Array.isArray(tab?.view?.invites?.incoming) ? tab.view.invites.incoming : [];
        const fresh = incoming.filter((invite) => !seenInvites.has(invite.id));
        for (const invite of fresh) seenInvites.add(invite.id);
        if (!invitesKnown) { invitesKnown = true; return; }
        if (mode.smoke || mode.test || mode.e2e || !Notification.isSupported()) return;
        for (const invite of fresh) {
            const note = new Notification({ title: 'Aro', body: `${invite.nickname || 'A friend'} invited you to ${invite.world}` });
            note.on('click', () => focusWindow());
            note.show();
        }
    });
    ipc = registerIpc({
        ipcMain,
        services,
        rendererUrl: RENDERER_URL,
        getWebContents: () => (mainWindow ? mainWindow.webContents : null),
        setFirstRunChrome: (on) => { firstRunChrome = on; updateWindowBackground(); },
        accountReset
    });
    mainWindow.webContents.once('did-finish-load', () => {
        rendererReady = true;
        flushNotices();
        if (pendingFriendLink && services) { services.emit('friend-link', { code: pendingFriendLink }); pendingFriendLink = null; }
        if (mode.smoke) {
            runSmoke(mainWindow);
        }
    });

    handleDeepLink(findDeepLinkInArgv(process.argv));
}

// The uninstaller (build/installer.nsh) starts the installed app with --remove-launcher-helper before it
// deletes the app files. That run only removes our launcher token and exits with a code for it: no
// single-instance lock, no protocol registration, no window and no services.
if (isUninstallCleanup(process.argv)) {
    runUninstallCleanup({ mode, isPackaged: app.isPackaged, env: process.env })
        .then(({ code, outcome }) => {
            console.log(`Uninstall cleanup: ${outcome}`);
            app.exit(code);
        }, () => app.exit(1));
} else {
    const gotLock = app.requestSingleInstanceLock();

    if (!gotLock) {
        app.quit();
        if (mode.smoke) {
            printSmokeResult(false, { error: 'Another instance holds the single-instance lock.' });
            app.exit(1);
        }
    } else {
        app.on('second-instance', (_event, argv) => {
            // While Aro is still leaving after the window closed, this start runs again once that is done.
            if (quitFlow.secondInstance(argv)) {
                return;
            }
            handleDeepLink(findDeepLinkInArgv(argv));
            focusWindow();
        });

        app.on('before-quit', (event) => {
            if (!services) {
                return;
            }
            quitFlow.beforeQuit(event);
        });

        app.on('window-all-closed', () => {
            app.quit();
        });

        if (mode.smoke) {
            setTimeout(() => {
                printSmokeResult(false, { error: `Watchdog expired after ${SMOKE_WATCHDOG_MS} ms in step "${currentSmokeStep()}".` });
                app.exit(2);
            }, SMOKE_WATCHDOG_MS);
        }

        app.whenReady().then(startApp).catch((err) => {
            console.error(`Startup failed: ${err.message}`);
            if (mode.smoke) {
                printSmokeResult(false, { error: `Startup failed: ${err.message}` });
            }
            app.exit(1);
        });
    }
}
