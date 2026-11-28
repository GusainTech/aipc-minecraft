'use strict';

// Sandboxed preload: exposes a small, whitelisted API to the renderer.
// Channel strings must match src/main/ipc-contract.js exactly.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = Object.freeze({
    listWorlds: 'companion:list-worlds',
    addManualWorld: 'companion:add-manual-world',
    invite: 'companion:invite',
    stop: 'companion:stop',
    getStatus: 'companion:get-status',
    getSettings: 'companion:get-settings',
    getAccount: 'companion:get-account',
    accountAction: 'companion:account-action',
    setTheme: 'companion:set-theme',
    getPlaySupport: 'companion:get-play-support',
    recheckWorld: 'companion:recheck-world',
    setLanDiscovery: 'companion:set-lan-discovery',
    setCallName: 'companion:set-call-name',
    setImproveAro: 'companion:set-improve-aro',
    sendProblemReport: 'companion:send-problem-report',
    setLivePreview: 'companion:set-live-preview',
    answerDataNotice: 'companion:answer-data-notice',
    markBuildsTourSeen: 'companion:mark-builds-tour-seen',
    markFriendsTourSeen: 'companion:mark-friends-tour-seen',
    markInvitePromptSeen: 'companion:mark-invite-prompt-seen',
    trackUsage: 'companion:track-usage',
    getHelperState: 'companion:get-helper-state',
    startFriendShare: 'companion:start-friend-share',
    stopFriendShare: 'companion:stop-friend-share',
    getFriendsTab: 'companion:get-friends-tab',
    openWorldToFriends: 'companion:open-world-to-friends',
    joinFriendWorld: 'companion:join-friend-world',
    friendsAction: 'companion:friends-action',
    bringAro: 'companion:bring-aro',
    confirmAdult: 'companion:confirm-adult',
    confirmBackup: 'companion:confirm-backup',
    setFirstRunChrome: 'companion:set-first-run-chrome',
    openDiscord: 'companion:open-discord',
    getConversation: 'companion:get-conversation',
    sendMessage: 'companion:send-message',
    addSchematic: 'companion:add-schematic',
    browseBlueprints: 'companion:browse-blueprints',
    addBlueprint: 'companion:add-blueprint',
    openBlueprintPage: 'companion:open-blueprint-page',
    getCharacter: 'companion:get-character',
    saveCharacter: 'companion:save-character',
    skipCharacter: 'companion:skip-character',
    saveAroName: 'companion:save-aro-name',
    saveAroTexts: 'companion:save-aro-texts',
    getUpdateState: 'companion:get-update-state',
    updateAction: 'companion:update-action',
    restartToUpdate: 'companion:restart-to-update'
});

const EVENTS = Object.freeze({
    worldsChanged: 'companion:worlds-changed',
    statusChanged: 'companion:status-changed',
    logLine: 'companion:log-line',
    notice: 'companion:notice',
    helperStateChanged: 'companion:helper-state-changed',
    inviteProgress: 'companion:invite-progress',
    updateStateChanged: 'companion:update-state-changed',
    settingsChanged: 'companion:settings-changed',
    friendsTabChanged: 'companion:friends-tab-changed',
    friendLink: 'companion:friend-link'
});

const MAX_WORLD_ID_LENGTH = 300;
const BLUEPRINT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The other sites the Blueprints tab links (BLUEPRINT_OTHER_SITES in src/main/blueprint-catalog.js).
const BLUEPRINT_SITES = ['planetminecraft', 'abfielder', 'minecraft-schematics'];

// Play with friends: only { pid, startedAt } as the helper state gave them, and via 'relay' for the friend relay
// (e4mc otherwise); the main process checks them again.
function shareCall(channel, target) {
    if (!target || typeof target !== 'object' || !Number.isSafeInteger(target.pid) || target.pid <= 0
        || typeof target.startedAt !== 'string' || target.startedAt.length > 64
        || (target.via !== undefined && target.via !== 'e4mc' && target.via !== 'relay')) {
        return Promise.reject(new TypeError('Invalid world'));
    }
    return ipcRenderer.invoke(channel, { pid: target.pid, startedAt: target.startedAt, ...(target.via ? { via: target.via } : {}) });
}

function subscribe(channel, cb) {
    if (typeof cb !== 'function') {
        throw new TypeError('Callback must be a function');
    }
    // Never pass the IpcRendererEvent to the renderer.
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => {
        ipcRenderer.removeListener(channel, listener);
    };
}

const MINI = Object.freeze({
    action: 'companion:mini-action',
    state: 'companion:mini-state',
    command: 'companion:mini-command',
    frame: 'companion:mini-frame'
});

contextBridge.exposeInMainWorld('aroMini', {
    action: (action, value) => ipcRenderer.invoke(MINI.action, action, value),
    performance: (values) => ipcRenderer.invoke(MINI.action, 'performance', values),
    onState: (cb) => subscribe(MINI.state, cb),
    onCommand: (cb) => subscribe(MINI.command, cb),
    onFrame: (cb) => subscribe(MINI.frame, cb)
});

// The play rating's own window (src/main/rating-window.js): the main window opens it, the window answers it.
const RATING = Object.freeze({
    action: 'companion:rating-action',
    state: 'companion:rating-state'
});

contextBridge.exposeInMainWorld('aroRating', {
    action: (action, value) => ipcRenderer.invoke(RATING.action, action, value),
    onState: (cb) => subscribe(RATING.state, cb)
});

// Staging's account reset (src/main/ipc-contract.js STAGING_CHANNELS): only a window the main process opened with
// --aro-account-reset (window.js, app-mode.js accountResetEnabled: the Aro Staging install) gets resetAccount. Every other
// window, and every production build, has no way to call the channel, and its main process registers no handler.
const STAGING = Object.freeze({
    resetAccount: 'companion:reset-account'
});
const ACCOUNT_RESET = Array.isArray(process.argv) && process.argv.includes('--aro-account-reset');

contextBridge.exposeInMainWorld('companion', {
    ...(ACCOUNT_RESET ? {
        // Resolves { ok, settings } or { ok: false, error }; the main process names the account, never the renderer.
        resetAccount() {
            return ipcRenderer.invoke(STAGING.resetAccount, 'RESET');
        }
    } : {}),
    getConversation(before = null) {
        return ipcRenderer.invoke(INVOKE.getConversation, before);
    },
    sendMessage(input) {
        if (!input || typeof input.text !== 'string' || input.text.length > 4000 || typeof input.request_id !== 'string' || input.request_id.length !== 36) {
            return Promise.reject(new TypeError('Invalid message'));
        }
        return ipcRenderer.invoke(INVOKE.sendMessage, { request_id: input.request_id, text: input.text,
            ...(input.attachments === undefined ? {} : { attachments: input.attachments }) });
    },
    // A Litematica schematic dropped into the chat: the file's name and its bytes (an ArrayBuffer).
    addSchematic(name, bytes) {
        if (typeof name !== 'string' || name.length > 200 || !/\.litematic$/i.test(name) || !(bytes instanceof ArrayBuffer) || bytes.byteLength > 16 * 1024 * 1024) {
            return Promise.reject(new TypeError('Invalid schematic'));
        }
        return ipcRenderer.invoke(INVOKE.addSchematic, name, new Uint8Array(bytes));
    },
    // The Blueprints tab: one page of Schemat.io's builds (a search of at most 100 characters), a listed build
    // handed to Aro by its id, and in the browser the build's page, Schemat.io (null) or another site by name.
    browseBlueprints(query = '', page = 1) {
        if (typeof query !== 'string' || query.length > 100 || !Number.isInteger(page) || page < 1 || page > 1000) return Promise.reject(new TypeError('Invalid search'));
        return ipcRenderer.invoke(INVOKE.browseBlueprints, { query, page });
    },
    addBlueprint(id) {
        if (typeof id !== 'string' || !BLUEPRINT_ID.test(id)) return Promise.reject(new TypeError('Invalid blueprint'));
        return ipcRenderer.invoke(INVOKE.addBlueprint, id);
    },
    // The Builds tab's first-visit tour was finished or skipped (kept on the account when signed in).
    markBuildsTourSeen() {
        return ipcRenderer.invoke(INVOKE.markBuildsTourSeen);
    },
    markFriendsTourSeen() {
        return ipcRenderer.invoke(INVOKE.markFriendsTourSeen);
    },
    // "Had fun? Invite a friend" was shown after the first play (kept on the account when signed in).
    markInvitePromptSeen() {
        return ipcRenderer.invoke(INVOKE.markInvitePromptSeen);
    },
    openBlueprintPage(id = null) {
        if (id !== null && (typeof id !== 'string' || !(BLUEPRINT_ID.test(id) || BLUEPRINT_SITES.includes(id)))) return Promise.reject(new TypeError('Invalid blueprint'));
        return ipcRenderer.invoke(INVOKE.openBlueprintPage, id);
    },
    listWorlds() {
        return ipcRenderer.invoke(INVOKE.listWorlds);
    },
    // The "Open to LAN" port as typed; the main process parses it and accepts only this PC.
    addManualWorld(value) {
        if (typeof value !== 'string' || value.length > 64) return Promise.reject(new TypeError('Invalid port'));
        return ipcRenderer.invoke(INVOKE.addManualWorld, value);
    },
    invite(worldId, mode) {
        if (typeof worldId !== 'string' || worldId.length > MAX_WORLD_ID_LENGTH) {
            return Promise.reject(new TypeError('worldId must be a string of 300 characters or fewer'));
        }
        if (mode === undefined) return ipcRenderer.invoke(INVOKE.invite, worldId);
        return ipcRenderer.invoke(INVOKE.invite, worldId, mode);
    },
    stop() {
        return ipcRenderer.invoke(INVOKE.stop);
    },
    getStatus() {
        return ipcRenderer.invoke(INVOKE.getStatus);
    },
    getSettings() {
        return ipcRenderer.invoke(INVOKE.getSettings);
    },
    getAccount() { return ipcRenderer.invoke(INVOKE.getAccount); },
    accountAction(action) {
        if (!['signin', 'reopen', 'finish', 'refresh', 'website', 'logout', 'terms', 'privacy', 'safety'].includes(action)) return Promise.reject(new TypeError('Invalid account action.'));
        return ipcRenderer.invoke(INVOKE.accountAction, action);
    },
    getPlaySupport() { return ipcRenderer.invoke(INVOKE.getPlaySupport); },
    recheckWorld(worldId) {
        if (typeof worldId !== 'string' || worldId.length > MAX_WORLD_ID_LENGTH) return Promise.reject(new TypeError('Invalid world.'));
        return ipcRenderer.invoke(INVOKE.recheckWorld, worldId);
    },
    onInviteProgress(cb) { return subscribe(EVENTS.inviteProgress, cb); },
    getUpdateState() { return ipcRenderer.invoke(INVOKE.getUpdateState); },
    updateAction(action) {
        if (!['retry', 'download'].includes(action)) return Promise.reject(new TypeError('Invalid update action.'));
        return ipcRenderer.invoke(INVOKE.updateAction, action);
    },
    restartToUpdate() { return ipcRenderer.invoke(INVOKE.restartToUpdate); },
    onUpdateStateChanged(cb) { return subscribe(EVENTS.updateStateChanged, cb); },
    setTheme(value) {
        if (!['dark', 'light', 'system'].includes(value)) return Promise.reject(new TypeError('Invalid appearance'));
        return ipcRenderer.invoke(INVOKE.setTheme, value);
    },
    setLanDiscovery(enabled) {
        if (typeof enabled !== 'boolean') {
            return Promise.reject(new TypeError('enabled must be a boolean'));
        }
        return ipcRenderer.invoke(INVOKE.setLanDiscovery, enabled);
    },
    // "Improve Aro for everyone" on or off.
    // The live picture on the main window's view card (kept on the account when signed in).
    setLivePreview(enabled) {
        if (typeof enabled !== 'boolean') return Promise.reject(new TypeError('enabled must be a boolean'));
        return ipcRenderer.invoke(INVOKE.setLivePreview, enabled);
    },
    setImproveAro(enabled) {
        if (typeof enabled !== 'boolean') return Promise.reject(new TypeError('enabled must be a boolean'));
        return ipcRenderer.invoke(INVOKE.setImproveAro, enabled);
    },
    // The one-time notice of that switch: answered with the switch left on (true) or turned off (false).
    answerDataNotice(improveAro) {
        if (typeof improveAro !== 'boolean') return Promise.reject(new TypeError('improveAro must be a boolean'));
        return ipcRenderer.invoke(INVOKE.answerDataNotice, improveAro);
    },
    // The window's own usage events: first_run_done, chat_rating { value }, session_rating { score } (apps before the NPS question). The main process checks them.
    trackUsage(type, fields) {
        if (typeof type !== 'string') return Promise.reject(new TypeError('Invalid event'));
        return ipcRenderer.invoke(INVOKE.trackUsage, type, fields);
    },
    // What Aro calls the player; '' clears it. The main process checks the name itself.
    setCallName(value) {
        if (typeof value !== 'string' || value.length > 200) return Promise.reject(new TypeError('Invalid name'));
        return ipcRenderer.invoke(INVOKE.setCallName, value);
    },
    // Play with friends: share or stop sharing the game the helper state names (its pid and session startedAt).
    startFriendShare(target) {
        return shareCall(INVOKE.startFriendShare, target);
    },
    stopFriendShare(target) {
        return shareCall(INVOKE.stopFriendShare, target);
    },
    getHelperState() {
        return ipcRenderer.invoke(INVOKE.getHelperState);
    },
    // The Friends tab: its state (refresh reads the worlds again), Invite friends on a world row, one friend action
    // ({ route, body }, checked again in main), and Bring my Aro to a friend's open world.
    getFriendsTab(refresh = false) {
        return ipcRenderer.invoke(INVOKE.getFriendsTab, refresh === true);
    },
    openWorldToFriends(worldId, confirm = false) {
        if (typeof worldId !== 'string' || worldId.length > 40) return Promise.reject(new TypeError('Invalid world'));
        return ipcRenderer.invoke(INVOKE.openWorldToFriends, worldId, confirm === true);
    },
    joinFriendWorld(address) {
        if (typeof address !== 'string' || address.length > 260) return Promise.reject(new TypeError('Invalid address'));
        return ipcRenderer.invoke(INVOKE.joinFriendWorld, address);
    },
    friendsAction(route, body) {
        if (typeof route !== 'string' || route.length > 20 || body === null || typeof body !== 'object' || Array.isArray(body)) {
            return Promise.reject(new TypeError('Invalid friend action'));
        }
        return ipcRenderer.invoke(INVOKE.friendsAction, { route, body: { ...body } });
    },
    bringAro(ref) {
        if (typeof ref !== 'string' || ref.length > 40) return Promise.reject(new TypeError('Invalid friend'));
        return ipcRenderer.invoke(INVOKE.bringAro, ref);
    },
    onFriendsTabChanged(cb) {
        return subscribe(EVENTS.friendsTabChanged, cb);
    },
    onFriendLink(cb) {
        return subscribe(EVENTS.friendLink, cb);
    },
    // The age typed in the first-run age step; main keeps only its band.
    confirmAdult(age) {
        return ipcRenderer.invoke(INVOKE.confirmAdult, age);
    },
    // While the first-run screen covers the window, the window buttons take its colors.
    setFirstRunChrome(on) {
        if (typeof on !== 'boolean') return Promise.reject(new TypeError('on must be a boolean'));
        return ipcRenderer.invoke(INVOKE.setFirstRunChrome, on);
    },
    // The Aro Discord community in the default browser (main picks and checks the invitation).
    openDiscord() { return ipcRenderer.invoke(INVOKE.openDiscord); },
    sendProblemReport() { return ipcRenderer.invoke(INVOKE.sendProblemReport); },
    getCharacter() { return ipcRenderer.invoke(INVOKE.getCharacter); },
    // Main validates the closed set of color keys; this only bounds the shape.
    saveCharacter(appearance) {
        const parts = ['body', 'ring', 'eyes', 'headset'];
        if (!appearance || typeof appearance !== 'object' || !parts.every((part) => typeof appearance[part] === 'string' && appearance[part].length <= 20)) {
            return Promise.reject(new TypeError('Invalid character'));
        }
        return ipcRenderer.invoke(INVOKE.saveCharacter, Object.fromEntries(parts.map((part) => [part, appearance[part]])));
    },
    skipCharacter() { return ipcRenderer.invoke(INVOKE.skipCharacter); },
    // The player's name for their Aro: main checks it (protocol companionNameProblem); this only bounds the shape.
    saveAroName(name) {
        if (typeof name !== 'string' || name.length > 32) return Promise.reject(new TypeError('Invalid name'));
        return ipcRenderer.invoke(INVOKE.saveAroName, name);
    },
    // What the player wrote about their own Aro: { playStyle, about }, each a text or null; main checks them.
    saveAroTexts(texts) {
        const shaped = (value) => value === null || (typeof value === 'string' && value.length <= 4000);
        if (!texts || typeof texts !== 'object' || !shaped(texts.playStyle) || !shaped(texts.about)) return Promise.reject(new TypeError('Invalid text'));
        return ipcRenderer.invoke(INVOKE.saveAroTexts, { playStyle: texts.playStyle, about: texts.about });
    },
    confirmBackup() {
        return ipcRenderer.invoke(INVOKE.confirmBackup);
    },
    onSettingsChanged(cb) {
        return subscribe(EVENTS.settingsChanged, cb);
    },
    onWorldsChanged(cb) {
        return subscribe(EVENTS.worldsChanged, cb);
    },
    onStatusChanged(cb) {
        return subscribe(EVENTS.statusChanged, cb);
    },
    onLogLine(cb) {
        return subscribe(EVENTS.logLine, cb);
    },
    onNotice(cb) {
        return subscribe(EVENTS.notice, cb);
    },
    onHelperStateChanged(cb) {
        return subscribe(EVENTS.helperStateChanged, cb);
    }
});
