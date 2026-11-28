import { fileURLToPath } from 'node:url';
import { isTrustedSenderUrl, MINI_CHANNELS } from './ipc-contract.js';

const PAGE = new URL('../renderer/mini.html', import.meta.url);
// The bar's size, and the margin round Aro's view under it (mini.css).
export const BAR = 52;
export const BAR_WIDTH = 340;
export const VIEW_INSET = 8;
const EXTRA = { width: VIEW_INSET * 2, height: BAR + VIEW_INSET };
const FACE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const FACE_MAX = 200000;
// The player's name for their Aro (Minecraft's name rule), for Mini's Watch button.
const NAME = /^[A-Za-z0-9_]{1,16}$/;
const ASPECTS = { wide: 16 / 9, classic: 4 / 3, square: 1, free: null };
// Where Aro's view looks from: behind Aro (third person) or through Aro's eyes (first person).
const CAMERAS = ['third', 'first'];
const MIN_VIEW_HEIGHT = 100;
// Mini's buttons (mini.html data-action), reported by name when pressed.
const MINI_BUTTONS = Object.freeze(['play', 'view', 'update', 'expand', 'camera', 'ratio', 'size']);
const PHASES = ['idle', 'joining', 'playing', 'stopping', 'error'];
const LABELS = { idle: 'Play together', joining: 'View progress', playing: 'Leave game', stopping: 'Leaving…', error: 'Play together' };
// The play button's press, counted by what it does now (2026-11-24), as the main window's play button names itself
// (renderer.js data-usage on #invite): its fixed names only, never its label. In the world the main window's button
// gives way to its status and Leave game, so the session's phase names Mini's press (play-leave), as it does whenever
// the report and the session disagree.
const PLAY_USAGE = Object.freeze({ invite: 'play', 'invite-progress': 'play-progress', 'invite-stop': 'play-stop' });
const PHASE_USAGE = Object.freeze({ idle: 'play', joining: 'play-progress', playing: 'play-leave', stopping: 'play-leave', error: 'play' });
const SESSION_PHASES = { idle: 'idle', stopped: 'idle', starting: 'joining', 'in-game': 'playing', stopping: 'stopping', error: 'error' };
const sessionPhase = (status) => typeof status === 'string' && Object.hasOwn(SESSION_PHASES, status) ? SESSION_PHASES[status] : null;
const canRestart = (phase) => !['joining', 'playing', 'stopping'].includes(phase);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// The window for a view that covers `fraction` of the display, never narrower than the bar.
export function viewSize(display, aspect, fraction) {
    const area = display.bounds.width * display.bounds.height;
    const { width, height } = display.workArea;
    const viewWidth = Math.max(1, Math.min(width - EXTRA.width, Math.floor((height - EXTRA.height) * aspect),
        Math.max(BAR_WIDTH - EXTRA.width, Math.round(Math.sqrt(area * fraction * aspect)))));
    return { width: viewWidth + EXTRA.width, height: Math.round(viewWidth / aspect) + EXTRA.height };
}

// track(type, fields): a usage event (usage-events.js): Mini's buttons as ui_pressed, and Aro's view showing and
// hiding as view_shown and view_closed with how long it showed (owner request 2026-11-19).
export function createMiniWindow({ BrowserWindow, screen, ipcMain, main, mainUrl, preloadPath, session, restore, dark = () => true, diagnostics = false, performanceLog = null,
    track = () => {}, now = Date.now }) {
    // viewWanted: the main window's Aro's view button opened Mini, so the view turns on once Mini is ready.
    // ratio and camera last for the app run, through view and Mini close and open.
    let mini = null, ready = false, showView = false, viewWanted = false, ratio = 'free', camera = 'third', serial = 0;
    let state = { phase: 'idle', disabled: true, update: false, restart: false, label: '', face: '', name: 'Aro', usage: 'play' };
    let previousBounds, previousView, maximizedRatio = null, viewSince = null;
    // The main window's view card (owner 2026-11-20): previewWanted while that window shows the card, previewOn
    // while Aro's renderer draws it. Mini and the main window never show together, so one view runs at a time.
    let previewWanted = false, previewOn = false;
    let sessionStatus = session?.state;

    function sendState() {
        if (mini && ready) mini.webContents.send(MINI_CHANNELS.state, { ...state, showView, ratio, camera, viewEpoch: serial, maximized: mini.isMaximized() });
    }

    function restartAllowed(phase) {
        return canRestart(phase) && !session?.getStatus?.().pid;
    }

    function report(value) {
        if (!PHASES.includes(value?.phase)) return;
        if (value.sessionState !== undefined && !sessionPhase(value.sessionState)) return;
        // The play button's words from the main window, and Aro's face (sent again only when it changes).
        // Session events stay authoritative while the main renderer is hidden or suspended.
        // A late report from that renderer must not put the Mini back into Leaving….
        // A matching session snapshot may still describe local invitation work before the
        // session starts, or a Stop game button for an error with a surviving process.
        const matchesSession = value.sessionState === sessionStatus;
        const phase = matchesSession ? value.phase : sessionPhase(sessionStatus) ?? value.phase;
        const matches = phase === value.phase;
        const label = matches && typeof value.label === 'string' ? value.label.slice(0, 40) : LABELS[phase];
        const face = typeof value.face === 'string' && value.face.length <= FACE_MAX && FACE.test(value.face) ? value.face : state.face;
        const name = typeof value.name === 'string' && NAME.test(value.name) ? value.name : state.name;
        const usage = matches && typeof value.usage === 'string' && Object.hasOwn(PLAY_USAGE, value.usage) ? PLAY_USAGE[value.usage] : PHASE_USAGE[phase];
        state = { ...state, phase, name, usage, disabled: matches ? value.disabled === true : phase === 'stopping',
            update: value.update === true,
            restart: restartAllowed(phase) && (matchesSession ? value.restart === true : value.update === true), label, face };
        sendState();
    }

    function layout() {
        if (mini.isMaximized()) mini.unmaximize();
        const bounds = mini.getBounds();
        const display = screen.getDisplayMatching(bounds);
        const area = display.workArea;
        const min = showView ? { width: Math.min(BAR_WIDTH, area.width), height: Math.min(BAR + VIEW_INSET + MIN_VIEW_HEIGHT, area.height) }
            : { width: BAR_WIDTH, height: BAR };
        const max = showView ? { width: area.width, height: area.height } : min;
        const desired = previousView ?? viewSize(display, ASPECTS.wide, .028);
        const ideal = showView ? { width: clamp(desired.width, min.width, max.width), height: clamp(desired.height, min.height, max.height) } : min;
        mini.setAspectRatio(0);
        // Reset the old constraints before changing aspect or switching back to the bar.
        mini.setMinimumSize(1, 1);
        mini.setMaximumSize(0, 0);
        mini.setResizable(showView);
        mini.setMaximizable(showView);
        mini.setBounds({ ...ideal, x: clamp(bounds.x, area.x, area.x + area.width - ideal.width),
            y: clamp(bounds.y, area.y, area.y + area.height - ideal.height) });
        mini.setMinimumSize(min.width, min.height);
        mini.setMaximumSize(max.width, max.height);
        if (showView && previousView?.maximized) mini.maximize();
    }

    function rememberView() {
        const bounds = mini.isMaximized() ? mini.getNormalBounds() : mini.getBounds();
        previousView = { width: bounds.width, height: bounds.height, maximized: mini.isMaximized() };
    }

    // Aro's view showed (on) or hid (off); each hide after a show reports once.
    function viewUsage(on) {
        if (on) { viewSince = now(); track('view_shown', { camera }); }
        else if (viewSince !== null) { track('view_closed', { view_ms: Math.max(0, now() - viewSince) }); viewSince = null; }
    }

    function setView(on) {
        if (showView === on) return;
        viewUsage(on);
        if (showView) rememberView();
        if (maximizedRatio !== null) { ratio = maximizedRatio; maximizedRatio = null; }
        showView = on;
        state.viewError = null;
        performanceLog?.setActive(on);
        // The preview remains animated while Minecraft has focus. Resume normal throttling
        // as soon as the view is hidden; the main window keeps its own background policy.
        serial += 1;
        session?.setView?.(on ? serial : null, performanceLog?.enabled === true, camera);
        layout();
        mini.webContents.setBackgroundThrottling(!on);
        sendState();
    }

    // The card's preview runs only while no Mini is open and Aro is in the world. Each start is a new view id,
    // so a frame meant for Mini never reaches the card and the other way round.
    function syncPreview() {
        const on = previewWanted && !mini && session?.state === 'in-game' && !main.isDestroyed();
        if (on === previewOn) return;
        previewOn = on;
        serial += 1;
        session?.setView?.(on ? serial : null, false, camera, { preview: true });
    }

    function frame({ id, frame: view, source }) {
        if (previewOn && id === serial) {
            if (!main.isDestroyed()) main.webContents.send(MINI_CHANNELS.frame, view);
            return;
        }
        if (mini && ready && showView && id === serial) {
            if (view) performanceLog?.recordViewFrame?.(source);
            performanceLog?.record(view?.performance);
            mini.webContents.send(MINI_CHANNELS.frame, view);
        }
    }

    function viewStatus({ id, code }) {
        if (!showView || id !== serial || !['native-loading', 'native-ready', 'voxel-ready', 'native-unavailable', 'native-restart-required'].includes(code)) return;
        state.viewError = code === 'native-ready' || code === 'voxel-ready' ? null : code;
        sendState();
    }

    function sessionState({ state: status }) {
        const phase = sessionPhase(status);
        if (!phase) return;
        sessionStatus = status;
        if (status !== 'in-game') viewWanted = false;
        state = { ...state, phase, label: LABELS[phase], usage: PHASE_USAGE[phase], disabled: phase === 'stopping', restart: state.update && restartAllowed(phase) };
        if (showView && status !== 'in-game') setView(false);
        else sendState();
        syncPreview();
    }

    function close() {
        if (!mini) return;
        if (showView) rememberView();
        if (maximizedRatio !== null) { ratio = maximizedRatio; maximizedRatio = null; }
        previousBounds = mini.getBounds();
        const win = mini;
        mini = null;
        viewUsage(false);
        ready = showView = viewWanted = false;
        serial += 1;
        session?.setView?.(null);
        performanceLog?.setActive(false);
        win.destroy();
        if (!main.isDestroyed()) main.webContents.send(MINI_CHANNELS.command, 'closed');
        syncPreview();
    }

    function open() {
        if (mini) return;
        const display = screen.getDisplayMatching(previousBounds ?? main.getBounds());
        const { x, y, width, height } = display.workArea;
        const win = new BrowserWindow({
            x: clamp(previousBounds?.x ?? x + width - BAR_WIDTH - 20, x, x + width - BAR_WIDTH),
            y: clamp(previousBounds?.y ?? y + height - BAR - 24, y, y + height - BAR),
            width: BAR_WIDTH, height: BAR, frame: false, show: false, alwaysOnTop: true,
            skipTaskbar: true, focusable: false, resizable: false, maximizable: false, fullscreenable: false,
            title: 'Aro Mini', backgroundColor: dark() ? '#171717' : '#f5f5f4',
            webPreferences: { preload: preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false }
        });
        mini = win;
        syncPreview();
        win.setMenu(null);
        // Floating can lose topmost status behind a non-topmost Windows taskbar.
        // This level keeps the non-activating Mini in the topmost window band.
        if (process.platform === 'win32') win.setAlwaysOnTop(true, 'pop-up-menu');
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('will-navigate', (event) => event.preventDefault());
        win.webContents.on('render-process-gone', () => { if (mini === win) restore(); });
        win.on('will-resize', () => {
            if (!showView || ratio === 'free' || win.isMaximized()) return;
            // Shape buttons are presets. Let Windows track the pointer natively: cancelling
            // every WM_SIZING and calling setBounds fights its resize loop at scaled DPI.
            ratio = 'free';
            sendState();
        });
        win.on('resized', () => { if (showView) rememberView(); });
        win.on('maximize', () => {
            if (showView) { maximizedRatio = ratio; ratio = 'free'; }
            sendState();
        });
        win.on('unmaximize', () => {
            if (maximizedRatio !== null) { ratio = maximizedRatio; maximizedRatio = null; }
            sendState();
        });
        win.on('moved', () => {
            if (!showView || mini !== win) return;
            const area = screen.getDisplayMatching(win.getBounds()).workArea;
            win.setMaximumSize(area.width, area.height);
        });
        win.on('close', (event) => { event.preventDefault(); restore(); });
        void win.loadFile(fileURLToPath(PAGE), diagnostics ? { query: { diagnostics: '1' } } : undefined).catch(() => { if (mini === win) restore(); });
    }

    ipcMain.handle(MINI_CHANNELS.action, (event, action, value) => {
        if (main.isDestroyed()) return;
        const senderFrame = event.senderFrame;
        if (!senderFrame || senderFrame.detached) return;
        if (event.sender === main.webContents && senderFrame === main.webContents.mainFrame && isTrustedSenderUrl(senderFrame.url, mainUrl)) {
            // The main window's Aro's view card (the only way in from that window since Show Mini went, 2026-11-24).
            if (action === 'open-view') {
                // Outside the world this is a plain open; a Mini already up turns the view on at once.
                report(value);
                const inGame = session?.state === 'in-game';
                if (mini && ready) { if (inGame) setView(true); }
                else { viewWanted = inGame; open(); }
            }
            else if (action === 'report' && mini) report(value);
            else if (action === 'preview') { previewWanted = value === true; syncPreview(); }
            else if (action === 'expand' && mini) restore();
            return;
        }
        if (!mini || mini.isDestroyed() || event.sender !== mini.webContents || senderFrame !== mini.webContents.mainFrame ||
            !isTrustedSenderUrl(senderFrame.url, PAGE.href)) throw new Error('Untrusted sender');
        if (action === 'performance') { if (diagnostics && showView) performanceLog?.record(value, { renderer: true }); return; }
        if (action === 'native-ack') { if (showView && value?.epoch === serial) session?.acknowledgeView?.(value); return; }
        if (action === 'native-size') { if (showView && value?.epoch === serial) session?.resizeView?.(value); return; }
        if (action === 'native-error') { if (showView) session?.failView?.(); return; }
        if (MINI_BUTTONS.includes(action)) track('ui_pressed', { target: action === 'play' ? state.usage : action, window: 'mini' });
        if (action === 'ready' && !ready) {
            ready = true;
            sendState();
            mini.showInactive();
            main.hide();
            if (viewWanted) {
                viewWanted = false;
                if (session?.state === 'in-game') setView(true);
            }
        } else if (action === 'expand') {
            restore();
        } else if (action === 'play' && !state.disabled) {
            main.webContents.send(MINI_CHANNELS.command, 'play');
        } else if (action === 'update' && state.restart) {
            restore();
            main.webContents.send(MINI_CHANNELS.command, 'update');
        } else if (action === 'view' && (showView || session?.state === 'in-game')) {
            setView(!showView);
        } else if (action === 'size' && showView) {
            if (mini.isMaximized()) mini.unmaximize();
            else mini.maximize();
        } else if (action === 'ratio' && showView && Object.hasOwn(ASPECTS, value)) {
            if (mini.isMaximized()) mini.unmaximize();
            rememberView();
            ratio = value;
            if (ASPECTS[value]) {
                const display = screen.getDisplayMatching(mini.getBounds());
                const fraction = (previousView.width - EXTRA.width) * (previousView.height - EXTRA.height) / (display.bounds.width * display.bounds.height);
                previousView = viewSize(display, ASPECTS[value], fraction);
            }
            layout();
            sendState();
        } else if (action === 'camera' && showView && CAMERAS.includes(value)) {
            // Both renderers switch in place; the open view keeps its id and its picture.
            camera = value;
            session?.setViewCamera?.(camera);
            sendState();
        }
    });

    session?.on('state', sessionState);
    session?.on('aro-view', frame);
    session?.on('aro-view-status', viewStatus);
    return {
        close,
        dispose() {
            close();
            previewWanted = false; syncPreview();
            session?.off('state', sessionState);
            session?.off('aro-view', frame);
            session?.off('aro-view-status', viewStatus);
            ipcMain.removeHandler(MINI_CHANNELS.action);
        }
    };
}
