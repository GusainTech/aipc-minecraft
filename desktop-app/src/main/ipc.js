// IPC registration: validates the sender and the arguments of every call, and
// forwards service events to the renderer. No electron import.

import { isThemePreference } from '../core/appearance.js';
import { INVOKE_CHANNELS, EVENT_CHANNELS, STAGING_CHANNELS, ACCOUNT_RESET_WORD, isValidWorldId, isValidLanSetting, isValidManualWorldInput, isValidCallNameSetting, CALL_NAME_HINT, isValidAge, isTrustedSenderUrl, isValidAccountAction, isValidUsageEvent, isValidSchematicFile, isValidBlueprintRequest, isValidBlueprintId, isValidBlueprintPageTarget, isValidShareTarget, isValidFriendRef, isValidSavedWorldId, isValidFriendsAction, isValidFriendAddress } from './ipc-contract.js';
import { isAppearance, isChatRequest, isPlayMode } from '@companion/protocol';

// accountReset (app-mode.js accountResetEnabled): the Aro Staging install only; otherwise its channel has no handler.
export function registerIpc({ ipcMain, services, rendererUrl, getWebContents, setFirstRunChrome = () => {}, accountReset = false }) {
    function guard(event) {
        const senderUrl = event && event.senderFrame ? event.senderFrame.url : undefined;
        if (!isTrustedSenderUrl(senderUrl, rendererUrl)) {
            throw new Error('Untrusted sender');
        }
    }

    function send(channel, payload) {
        const contents = getWebContents();
        if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) {
            return;
        }
        contents.send(channel, payload);
    }

    ipcMain.handle(INVOKE_CHANNELS.listWorlds, (event) => {
        guard(event);
        return services.listWorlds();
    });
    ipcMain.handle(INVOKE_CHANNELS.addManualWorld, (event, value) => {
        guard(event);
        if (!isValidManualWorldInput(value)) return { ok: false, error: 'Type the port number from the game chat.' };
        return services.addManualWorld(value);
    });
    ipcMain.handle(INVOKE_CHANNELS.invite, (event, worldId, mode) => {
        guard(event);
        if (!isValidWorldId(worldId) || (mode !== undefined && !isPlayMode(mode))) {
            return { ok: false, error: 'Invalid world.' };
        }
        return mode === undefined ? services.invite(worldId) : services.invite(worldId, mode);
    });
    ipcMain.handle(INVOKE_CHANNELS.recheckWorld, (event, worldId) => {
        guard(event);
        if (!isValidWorldId(worldId)) return { ok: false, error: 'Invalid world.' };
        return services.recheckWorld(worldId);
    });
    ipcMain.handle(INVOKE_CHANNELS.stop, (event) => {
        guard(event);
        return services.stop();
    });
    ipcMain.handle(INVOKE_CHANNELS.getStatus, (event) => {
        guard(event);
        return services.getStatus();
    });
    ipcMain.handle(INVOKE_CHANNELS.getSettings, (event) => {
        guard(event);
        return services.getSettings();
    });
    ipcMain.handle(INVOKE_CHANNELS.setTheme, (event, value) => {
        guard(event);
        if (!isThemePreference(value)) return { ok: false, error: 'Invalid appearance.' };
        return services.setTheme(value);
    });
    for (const method of ['getPlaySupport', 'getAccount', 'getUpdateState', 'restartToUpdate']) {
        ipcMain.handle(INVOKE_CHANNELS[method], (event) => { guard(event); return services[method](); });
    }
    ipcMain.handle(INVOKE_CHANNELS.updateAction, (event, action) => {
        guard(event);
        if (!['retry', 'download'].includes(action)) return { ok: false, error: 'Invalid update action.' };
        return services.updateAction(action);
    });
    ipcMain.handle(INVOKE_CHANNELS.accountAction, (event, action) => {
        guard(event);
        if (!isValidAccountAction(action)) return { ok: false, error: 'Invalid account action.' };
        return services.accountAction(action);
    });
    ipcMain.handle(INVOKE_CHANNELS.setLanDiscovery, (event, enabled) => {
        guard(event);
        if (!isValidLanSetting(enabled)) {
            return { ok: false, error: 'Invalid setting.' };
        }
        return services.setLanDiscovery(enabled);
    });
    ipcMain.handle(INVOKE_CHANNELS.setImproveAro, (event, enabled) => {
        guard(event);
        if (typeof enabled !== 'boolean') return { ok: false, error: 'Invalid setting.' };
        return services.setImproveAro(enabled);
    });
    ipcMain.handle(INVOKE_CHANNELS.setLivePreview, (event, enabled) => {
        guard(event);
        if (typeof enabled !== 'boolean') return { ok: false, error: 'Invalid setting.' };
        return services.setLivePreview(enabled);
    });
    ipcMain.handle(INVOKE_CHANNELS.answerDataNotice, (event, improveAro) => {
        guard(event);
        if (typeof improveAro !== 'boolean') return { ok: false, error: 'Invalid setting.' };
        return services.answerDataNotice(improveAro);
    });
    ipcMain.handle(INVOKE_CHANNELS.trackUsage, (event, type, fields) => {
        guard(event);
        if (!isValidUsageEvent(type, fields)) return { ok: false };
        return { ok: services.trackUsage(type, type === 'ui_pressed' ? { ...fields, window: 'main' } : fields ?? {}) };
    });
    ipcMain.handle(INVOKE_CHANNELS.setCallName, (event, value) => {
        guard(event);
        if (!isValidCallNameSetting(value)) return { ok: false, error: CALL_NAME_HINT };
        return services.setCallName(value);
    });
    ipcMain.handle(INVOKE_CHANNELS.getHelperState, (event) => {
        guard(event);
        return services.getHelperState();
    });
    for (const method of ['startFriendShare', 'stopFriendShare']) {
        ipcMain.handle(INVOKE_CHANNELS[method], (event, target) => {
            guard(event);
            if (!isValidShareTarget(target)) return { ok: false, error: 'Invalid world.' };
            return services[method]({ pid: target.pid, startedAt: target.startedAt, ...(target.via ? { via: target.via } : {}) });
        });
    }
    // The Friends tab (F-friends-tab): its state, Invite friends on a world row, a friend action, Bring my Aro.
    ipcMain.handle(INVOKE_CHANNELS.getFriendsTab, (event, refresh) => {
        guard(event);
        return services.getFriendsTab ? services.getFriendsTab({ refresh: refresh === true }) : { enabled: false };
    });
    ipcMain.handle(INVOKE_CHANNELS.openWorldToFriends, (event, worldId, confirm) => {
        guard(event);
        if (!isValidSavedWorldId(worldId)) return { ok: false, error: 'Invalid world.' };
        return services.openWorldToFriends(worldId, { confirm: confirm === true });
    });
    ipcMain.handle(INVOKE_CHANNELS.joinFriendWorld, (event, address) => {
        guard(event);
        if (!isValidFriendAddress(address)) return { ok: false, error: 'Invalid address.' };
        return services.joinFriendWorld(address);
    });
    ipcMain.handle(INVOKE_CHANNELS.friendsAction, (event, action) => {
        guard(event);
        if (!isValidFriendsAction(action)) return { ok: false, error: 'Invalid request.' };
        return services.friendsAction(action.route, { ...action.body });
    });
    ipcMain.handle(INVOKE_CHANNELS.bringAro, (event, ref) => {
        guard(event);
        if (!isValidFriendRef(ref)) return { ok: false, error: 'Invalid friend.' };
        return services.bringAro(ref);
    });
    ipcMain.handle(INVOKE_CHANNELS.confirmAdult, (event, age) => {
        guard(event);
        if (!isValidAge(age)) return { ok: false, error: 'Enter your age.' };
        return services.confirmAdult(age);
    });
    ipcMain.handle(INVOKE_CHANNELS.setFirstRunChrome, (event, on) => {
        guard(event);
        if (typeof on !== 'boolean') return { ok: false, error: 'Invalid setting.' };
        setFirstRunChrome(on);
        return { ok: true };
    });
    ipcMain.handle(INVOKE_CHANNELS.openDiscord, (event) => {
        guard(event);
        return services.openDiscord();
    });
    ipcMain.handle(INVOKE_CHANNELS.sendProblemReport, (event) => {
        guard(event);
        return services.sendProblemReport();
    });
    ipcMain.handle(INVOKE_CHANNELS.getCharacter, (event) => {
        guard(event);
        return services.getCharacter();
    });
    ipcMain.handle(INVOKE_CHANNELS.saveCharacter, (event, appearance) => {
        guard(event);
        if (!isAppearance(appearance)) return { ok: false, error: 'Invalid character.' };
        return services.saveCharacter(appearance);
    });
    ipcMain.handle(INVOKE_CHANNELS.skipCharacter, (event) => {
        guard(event);
        return services.skipCharacter();
    });
    ipcMain.handle(INVOKE_CHANNELS.saveAroName, (event, name) => {
        guard(event);
        if (typeof name !== 'string' || name.length > 32) return { ok: false, error: 'Invalid name.' };
        return services.saveAroName(name);
    });
    // What the player wrote about their own Aro: main checks the texts (protocol normalizeAroText); this bounds the shape.
    ipcMain.handle(INVOKE_CHANNELS.saveAroTexts, (event, texts) => {
        guard(event);
        const shaped = (value) => value === null || (typeof value === 'string' && value.length <= 4000);
        if (!texts || typeof texts !== 'object' || !shaped(texts.playStyle) || !shaped(texts.about)) return { ok: false, error: 'Invalid text.' };
        return services.saveAroTexts({ playStyle: texts.playStyle, about: texts.about });
    });
    ipcMain.handle(INVOKE_CHANNELS.confirmBackup, (event) => {
        guard(event);
        return services.confirmBackup();
    });
    ipcMain.handle(INVOKE_CHANNELS.getConversation, (event, before = null) => {
        guard(event);
        if (before !== null && (!Number.isSafeInteger(before) || before < 1)) return { ok: false, error: 'Invalid page.' };
        return services.getConversation(before);
    });
    ipcMain.handle(INVOKE_CHANNELS.sendMessage, (event, input) => {
        guard(event);
        if (!isChatRequest(input)) return { ok: false, error: 'Invalid message.' };
        return services.sendMessage(input);
    });
    ipcMain.handle(INVOKE_CHANNELS.addSchematic, (event, name, bytes) => {
        guard(event);
        const data = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
        if (!isValidSchematicFile(name, data)) return { ok: false, error: 'Aro can take only Litematica schematics (.litematic files) up to 16 MB.' };
        return services.addSchematic(name, data);
    });
    ipcMain.handle(INVOKE_CHANNELS.browseBlueprints, (event, request = {}) => {
        guard(event);
        if (!isValidBlueprintRequest(request)) return { ok: false, error: 'Invalid search.' };
        return services.browseBlueprints({ query: request.query ?? '', page: request.page ?? 1 });
    });
    ipcMain.handle(INVOKE_CHANNELS.addBlueprint, (event, id) => {
        guard(event);
        if (!isValidBlueprintId(id)) return { ok: false, error: 'Invalid blueprint.' };
        return services.addBlueprint(id);
    });
    ipcMain.handle(INVOKE_CHANNELS.markBuildsTourSeen, (event) => {
        guard(event);
        return services.markBuildsTourSeen();
    });
    ipcMain.handle(INVOKE_CHANNELS.markFriendsTourSeen, (event) => {
        guard(event);
        return services.markFriendsTourSeen();
    });
    ipcMain.handle(INVOKE_CHANNELS.markInvitePromptSeen, (event) => {
        guard(event);
        return services.markInvitePromptSeen();
    });
    ipcMain.handle(INVOKE_CHANNELS.openBlueprintPage, (event, id = null) => {
        guard(event);
        if (!isValidBlueprintPageTarget(id)) return { ok: false, error: 'Invalid blueprint.' };
        return services.openBlueprintPage(id);
    });

    // Staging's account reset (owner request 2026-11-18): the renderer sends only the word; the services reset the account
    // this app is signed in to, and nothing else.
    const staging = accountReset === true && typeof services.resetAccount === 'function';
    if (staging) {
        ipcMain.handle(STAGING_CHANNELS.resetAccount, (event, word) => {
            guard(event);
            if (word !== ACCOUNT_RESET_WORD) return { ok: false, error: 'Invalid request.' };
            return services.resetAccount();
        });
    }

    const forwards = [
        ['worlds-changed', EVENT_CHANNELS.worldsChanged],
        ['status-changed', EVENT_CHANNELS.statusChanged],
        ['log-line', EVENT_CHANNELS.logLine],
        ['notice', EVENT_CHANNELS.notice],
        ['helper-state', EVENT_CHANNELS.helperStateChanged],
        ['invite-progress', EVENT_CHANNELS.inviteProgress],
        ['update-state', EVENT_CHANNELS.updateStateChanged],
        ['settings-changed', EVENT_CHANNELS.settingsChanged],
        ['friends-tab', EVENT_CHANNELS.friendsTabChanged],
        ['friend-link', EVENT_CHANNELS.friendLink]
    ].map(([name, channel]) => {
        const listener = (payload) => send(channel, payload);
        services.on(name, listener);
        return [name, listener];
    });

    return {
        sendNotice(notice) {
            send(EVENT_CHANNELS.notice, notice);
        },
        dispose() {
            for (const channel of Object.values(INVOKE_CHANNELS)) {
                ipcMain.removeHandler(channel);
            }
            if (staging) ipcMain.removeHandler(STAGING_CHANNELS.resetAccount);
            for (const [name, listener] of forwards) {
                services.removeListener(name, listener);
            }
        }
    };
}
