// IPC channel names and validators shared by the main process.
// Channel strings must match src/preload/preload.cjs exactly. Pure module.
import { CALL_NAME_MAX, normalizeCallName } from '@companion/protocol';
import { isBlueprintId, isBlueprintPage, isBlueprintQuery, isBlueprintSite } from './blueprint-catalog.js';

export const INVOKE_CHANNELS = Object.freeze({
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

export const EVENT_CHANNELS = Object.freeze({
    worldsChanged: 'companion:worlds-changed',
    statusChanged: 'companion:status-changed',
    logLine: 'companion:log-line',
    notice: 'companion:notice',
    helperStateChanged: 'companion:helper-state-changed',
    inviteProgress: 'companion:invite-progress',
    updateStateChanged: 'companion:update-state-changed',
    settingsChanged: 'companion:settings-changed',
    friendsTabChanged: 'companion:friends-tab-changed',
    // A friend page's "Open in Aro" (heyaro://join?token=<code>): the Friends tab joins that friend's world.
    friendLink: 'companion:friend-link'
});

export const MINI_CHANNELS = Object.freeze({
    action: 'companion:mini-action',
    state: 'companion:mini-state',
    command: 'companion:mini-command',
    frame: 'companion:mini-frame'
});

// Staging's account reset (owner request 2026-11-18): registered, and exposed by the preload, only in the Aro Staging
// install (app-mode.js accountResetEnabled). The renderer passes only the word RESET; the main process names the account.
export const STAGING_CHANNELS = Object.freeze({
    resetAccount: 'companion:reset-account'
});
export const ACCOUNT_RESET_WORD = 'RESET';

// The play rating's own window (src/main/rating-window.js).
export const RATING_CHANNELS = Object.freeze({
    action: 'companion:rating-action',
    state: 'companion:rating-state'
});

export const ALL_CHANNELS = Object.freeze([
    ...Object.values(INVOKE_CHANNELS),
    ...Object.values(EVENT_CHANNELS),
    ...Object.values(MINI_CHANNELS),
    ...Object.values(RATING_CHANNELS),
    ...Object.values(STAGING_CHANNELS)
]);

const MAX_WORLD_ID_LENGTH = 300;
const WORLD_ID_PATTERN = /^[A-Za-z0-9.-]{1,253}:\d{1,5}$/;
// terms and privacy open the website's legal pages (the first-run screen links them before the age step).
export const isValidAccountAction = (value) => ['signin', 'reopen', 'finish', 'refresh', 'website', 'logout', 'terms', 'privacy', 'safety'].includes(value);

export function isValidWorldId(value) {
    return typeof value === 'string'
        && value.length <= MAX_WORLD_ID_LENGTH
        && WORLD_ID_PATTERN.test(value);
}

// The LAN discovery setting is a plain boolean; anything else is rejected.
// The usage events the window itself sends (usage-events.js): the end of the first run, a reply's thumbs, the
// score after play and which button the player pressed (its fixed id or class name, never its label; ipc.js adds
// the window). Everything else is measured in the main process.
const SETUP_BLOCKS = Object.freeze(['tunnel-mod', 'listener-hooked', 'mod-check', 'waiting-for-launcher', 'blocked', 'not-bundled', 'error', 'world-needs-setup', 'no-launcher', 'bedrock']);
const USAGE_TARGET = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export function isValidUsageEvent(type, fields) {
    if (type === 'setup_blocked') return fields !== null && typeof fields === 'object' && Object.keys(fields).length === 1 && SETUP_BLOCKS.includes(fields.reason);
    if (type === 'first_run_done') return fields === undefined || (fields !== null && typeof fields === 'object' && Object.keys(fields).length === 0);
    if (type === 'chat_rating') return fields !== null && typeof fields === 'object' && Object.keys(fields).length === 1 && ['up', 'down'].includes(fields.value);
    if (type === 'ui_pressed') return fields !== null && typeof fields === 'object' && Object.keys(fields).length === 1 && typeof fields.target === 'string' && USAGE_TARGET.test(fields.target);
    if (type === 'session_rating') return fields !== null && typeof fields === 'object' && Object.keys(fields).length === 1 && Number.isInteger(fields.score) && fields.score >= 1 && fields.score <= 5;
    return false;
}

export function isValidLanSetting(value) {
    return typeof value === 'boolean';
}

// The "Open to LAN" port as typed: a short string. The services parse it (src/core/manual-world.js).
export const MAX_MANUAL_WORLD_INPUT = 64;
export function isValidManualWorldInput(value) {
    return typeof value === 'string' && value.length <= MAX_MANUAL_WORLD_INPUT;
}

// What Aro calls the player: '' clears it; anything else must be a call name (protocol).
export const CALL_NAME_HINT = `Use letters, numbers and spaces, up to ${CALL_NAME_MAX}.`;
export function isValidCallNameSetting(value) {
    return value === '' || normalizeCallName(value) !== null;
}


// A .litematic file dropped into the window: its name (no folder) and its bytes (companion-transport.js limits).
export { isSchematicFile as isValidSchematicFile } from '../companion/companion-transport.js';

// The Blueprints tab (blueprint-catalog.js): a search of at most 100 characters and a page number, a listed
// build's id, or for a page to open, null (Schemat.io itself) or one of the other sites' names.
export function isValidBlueprintRequest(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).every((key) => key === 'query' || key === 'page')
        && isBlueprintQuery(value.query ?? '') && isBlueprintPage(value.page ?? 1);
}
export { isBlueprintId as isValidBlueprintId } from './blueprint-catalog.js';
export const isValidBlueprintPageTarget = (value) => value === null || isBlueprintId(value) || isBlueprintSite(value);

// Play with friends (F-discovery-friend-share, F-discovery-friend-relay): the game's pid and its session file's
// startedAt, exactly as the helper state names them, and optionally the way in (via 'e4mc', the default, or 'relay').
// Never a path or a host; the main process checks both against the session it shows.
export const SHARE_VIAS = Object.freeze(['e4mc', 'relay']);
export function isValidShareTarget(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    const viaOk = !keys.includes('via') || SHARE_VIAS.includes(value.via);
    return viaOk && keys.length === (keys.includes('via') ? 3 : 2) && Number.isSafeInteger(value.pid) && value.pid > 0
        && typeof value.startedAt === 'string' && /^[ -~]{1,64}$/.test(value.startedAt);
}

// The Friends tab (src/main/friends-service.js): a friend's ref, a world row's id, and one friend action with exactly
// the fields that action takes.
export const FRIEND_REF_PATTERN = /^fr_[0-9a-f]{24}$/;
export function isValidFriendRef(value) {
    return typeof value === 'string' && FRIEND_REF_PATTERN.test(value);
}
export function isValidFriendAddress(value) {
    return typeof value === 'string' && /^(?:[a-z0-9]{6}|[a-z0-9]{1,12}-[a-z0-9]{4})\.[a-z0-9.-]{3,240}$/.test(value);
}
export function isValidSavedWorldId(value) {
    return value === 'open' || (typeof value === 'string' && /^sw_[0-9a-f]{24}$/.test(value));
}
const shortText = (value, max) => typeof value === 'string' && value.length >= 1 && value.length <= max;
const FRIEND_ACTION_FIELDS = Object.freeze({
    nickname: { nickname: (v) => shortText(v, 40) },
    search: { query: (v) => shortText(v, 40) },
    request: { ref: isValidFriendRef },
    respond: { ref: isValidFriendRef, accept: (v) => typeof v === 'boolean' },
    remove: { ref: isValidFriendRef },
    invite: { ref: isValidFriendRef, world: (v) => shortText(v, 128), version: (v) => shortText(v, 32) },
    'invite/end': { id: (v) => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v) }
});
export function isValidFriendsAction(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) return false;
    const fields = Object.hasOwn(FRIEND_ACTION_FIELDS, value.route) ? FRIEND_ACTION_FIELDS[value.route] : null;
    const body = value.body;
    if (!fields || body === null || typeof body !== 'object' || Array.isArray(body)) return false;
    const keys = Object.keys(body);
    return keys.length === Object.keys(fields).length && keys.every((key) => Object.hasOwn(fields, key) && fields[key](body[key]));
}

// The age typed in the first-run age step: a whole number of years.
export function isValidAge(value) {
    return Number.isInteger(value) && value >= 1 && value <= 120;
}

function parseFileUrl(value) {
    if (typeof value !== 'string' || value.length === 0) {
        return null;
    }
    try {
        const url = new URL(value);
        return url.protocol === 'file:' ? url : null;
    } catch (_err) {
        return null;
    }
}

// True only when both URLs are file: URLs that match, ignoring hash and search.
export function isTrustedSenderUrl(senderUrl, rendererUrl) {
    const sender = parseFileUrl(senderUrl);
    const renderer = parseFileUrl(rendererUrl);
    if (!sender || !renderer) {
        return false;
    }
    sender.hash = '';
    sender.search = '';
    renderer.hash = '';
    renderer.search = '';
    return sender.href === renderer.href;
}
