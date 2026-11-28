// Application services: world discovery (Helper sessions and LAN), the companion session (the companion
// on this PC), accounts and chat. No electron import; main.js passes everything environment specific.

import { DEFAULT_THEME, isThemePreference } from '../core/appearance.js';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { companionNameProblem, DEFAULT_ARO_NAME, findMinecraftVersion, normalizeAroText, normalizeCallName, normalizeCompanionName, NEMESIS_MINECRAFT_NAME, PLAY_MODES } from '@companion/protocol';
import { LanDiscovery } from '@companion/minecraft-lan/lan-discovery.js';
import { pingServer, fetchRawStatus } from '@companion/minecraft-lan/status-ping.js';
import { checkHostNameConflict, checkHostNameHash, PLAYER_NAME_PATTERN } from '../core/host-name-guard.js';
import { createHash } from 'node:crypto';
import { isGatewayBaseUrl, resolveGatewayBaseUrl } from '../core/gateway-config.js';
import { GATEWAY_NOTICES } from '../core/gateway-errors.js';
import { createGatewayClient } from './gateway-client.js';
import { createAccountClient } from './account-client.js';
import { createCharacter } from './character.js';
import { createCloudConversation } from '../core/cloud-conversation.js';
import { chatAppState } from '../core/chat-app-state.js';
import { createUsageEvents } from '../core/usage-events.js';
import { createAppSteps } from '../core/app-steps.js';
import { createProblemReporter } from '../core/problem-report.js';
import { describeLimit } from '../core/limit-guidance.js';
import { isModdedJoinFailure, modLoaderOf } from '../core/join-failure.js';
import { createMemorySecureStore } from './secure-store.js';
import { SUPPORTED_VERSIONS_TEXT, worldPlaySupport } from '../core/play-support.js';
import { SessionSource } from '../core/session-source.js';
import { RELAY_GUARD_VERSION } from '../core/session-registry.js';
import { createFriendShare, removeShareConsent, writeShareConsent } from '../core/friend-share.js';
import { createRelayShare, devRelayFromEnv, devRelayTicket, RELAY_VIA } from '../core/friend-relay-share.js';
import { createAroGuests } from '../core/aro-guests.js';
import { friendWorldJoined, guestLeaveStep, readJoined } from '../core/friend-joined.js';
import { createSavedWorldsReader, gameDirs, officialGameDirs, savedWorldId } from '../core/saved-worlds.js';
import { openLauncher } from '../core/open-launcher.js';
import { createGuestConnector } from '../core/friend-guest.js';
import { createFriendsService, FRIEND_MESSAGES, guestJoinAnswer } from './friends-service.js';
import { guestWorldRoles } from '../core/friends-view.js';
import { ATTACH_RESULTS, HelperAttacher, listGameClients } from '../core/helper-attach.js';
import { readActiveGameProcess, realGameDirectory } from '../core/active-game.js';
import { joinsByRequest, requestWorldControl } from '../core/world-control.js';
import { addToServerList } from '../core/server-list.js';
import { carryAroItems } from '../core/aro-player-file.js';
import { BEDROCK_PORTS, ManualWorldSource, parseManualPort } from '../core/manual-world.js';
import { suggestLanWorldName } from '../core/world-key.js';
import {
    readHelperLock,
    bundledHelperJarPath,
    resolveInstallRoot,
    resolveSessionsDir,
    createWindowsAclTool,
    createHelperSetup
} from '../core/helper-install.js';
import { launcherProfilesPath, syncLauncherProfiles, removeHelperFromLauncherProfiles } from '../core/launcher-profiles.js';
import { isValidWorldId, isValidAge } from './ipc-contract.js';
import { DISCORD_INVITE, isDiscordInvite } from '../core/community.js';
import { siteOriginForGateway } from '../core/release-channel.js';
import { assertNoRealLocations } from '../core/real-location-guard.js';
import { featureGates } from './app-mode.js';
import { identifyLocalWorld } from '../core/local-world.js';
import { gameJarCandidates } from '../core/game-jar.js';
import { startHostPlayerFeed } from '../core/player-positions.js';
import { detectLauncher, createLauncherSync } from './launcher-guard.js';
import { UPDATE_MESSAGES } from './app-updater.js';
import { createSchematicFiles } from './schematic-files.js';
import { BLUEPRINT_MESSAGES, BLUEPRINT_OTHER_SITES, createBlueprintCatalog, isBlueprintSite } from './blueprint-catalog.js';

const UPDATE_DISABLED = Object.freeze({ state: 'disabled', version: null, urgent: false });

const PING_TIMEOUT_MS = 2000;
// Host-name guard: poll the raw status every interval; no new wait starts past the window.
export const HOST_GUARD_INTERVAL_MS = 2500;
export const HOST_GUARD_WINDOW_MS = 12000;
export const HOST_NAME_MESSAGES = Object.freeze({
    conflict: 'Aro has the same name as the host player of this world. '
        + 'It would join as the host\'s own profile and could disconnect the host. '
        + 'Play on a different Minecraft account, then try again.',
    unknown: 'Could not confirm the host\'s player name yet; try again in a few seconds.',
    // The host is listed as "Anonymous Player". Vanilla lists every player that way for about 5 s after
    // joining (seen on 1.20.1, 2026-11-10), and the host stayed hidden longer once without the setting
    // changing, so a retry comes first. Allow Server Listings off hides the host for good; in 1.20.1 that
    // switch is not on the Options screen inside a world, so the hint names no menu path.
    anonymous: 'Aro couldn\'t see the host\'s player name yet. Try again in a few seconds. '
        + 'If this keeps happening, turn on Allow Server Listings in Minecraft\'s online options.',
    checking: 'Checking the host\'s player name in this world...'
});
// The refusal for a host name the guard could not confirm: the hidden-names setting has its own fix.
function hostGuardRefusal(reason) {
    return reason === 'anonymous' ? HOST_NAME_MESSAGES.anonymous : HOST_NAME_MESSAGES.unknown;
}
export const AGE_MESSAGES = Object.freeze({
    required: 'Confirm your age to invite Aro.',
    underAge: 'Aro is only for people 16 and older.'
});
// The first-run age step (owner decision 2026-10-20): 16 and older, with 16-17 kept apart from 18+.
// The age itself stays in this process; only its band is used and saved with the account.
export const MINIMUM_AGE = 16;
export function ageBandFor(age) {
    return age >= 18 ? '18_plus' : age >= MINIMUM_AGE ? '16_17' : null;
}
// A 16-17 answer wins over an 18+ one, here and on the account.
const youngerBand = (a, b) => (a === '16_17' || b === '16_17' ? '16_17' : a ?? b ?? null);
// Shown once per account before the first invite (Terms section 5).
export const BACKUP_MESSAGE = 'Aro can break and place blocks, including in Survival. Changes cannot be undone. Back up your world first.';
// Adding a world by its "Open to LAN" port (src/core/manual-world.js).
// Play with friends through e4mc (F-discovery-friend-share): the answers to the window's start and stop calls.
export const FRIEND_SHARE_MESSAGES = Object.freeze({
    unavailable: 'Playing with friends isn’t available in this version.',
    changed: 'Your world changed. Try again.',
    startFailed: 'Couldn’t open your world to friends. Try again.',
    stopFailed: 'Couldn’t stop sharing. Close your world to stop.',
    // Play with friends through the friend relay (F-discovery-friend-relay): the ticket's refusals.
    signIn: 'Sign in to your Aro account first.',
    notAllowed: 'Your account can’t play with friends right now.',
    tryLater: 'Too many tries. Try again in a moment.',
    busy: 'Stop Aro first, then try again.'
});
// Ticket failures (gateway-client.js relayTicket) and their texts; anything else is startFailed.
const RELAY_START_MESSAGES = Object.freeze({
    'account-required': 'signIn', 'subscription-required': 'notAllowed', 'account-maintenance': 'notAllowed', 'age-restricted': 'notAllowed',
    'not-confirmed': 'notAllowed', 'rate-limited': 'tryLater', 'session-busy': 'busy', 'relay-unavailable': 'unavailable', 'not-configured': 'unavailable'
});

export const MANUAL_WORLD_MESSAGES = Object.freeze({
    invalid: 'Type the port number from the game chat, like 54321.',
    remote: 'Aro can only join worlds on this PC. Type just the port number.',
    busy: 'Still checking the last port. Try again in a moment.',
    unreachable: (port) => `No Minecraft world answered on port ${port}. Check the number in the game chat and keep the world open to LAN.`,
    // The port is Bedrock's own, or only Minecraft for Windows (Bedrock) runs on this PC: no number will work.
    bedrock: 'That’s Minecraft Bedrock. Aro joins Minecraft: Java Edition worlds only.'
});

const MAX_CONCURRENT_PINGS = 2;
// Games and worlds whose failed join this run remembers (the oldest goes first).
const MAX_JOIN_FAILURES = 32;
const STATUS_LOG_LINES = 50;
const STOP_GRACE_MS = 5000;
// How long a companion process prepared for the next invite waits without a listed world before it ends
// (services warmCompanion): long enough for the player to reopen a world, short enough to free its memory.
export const WARM_IDLE_MS = 10 * 60 * 1000;
// How long the play guide keeps saying "Finding your world" after the Helper was attached to a running game.
export const ATTACH_FINDING_MS = 30000;
// Session states (CompanionSession and @companion/protocol SESSION_STATES, plus 'idle').
const BUSY_STATES = new Set(['starting', 'in-game', 'stopping']);
// What the Name field in Customize your Aro says about a name the player cannot give Aro (protocol companionNameProblem).
const ARO_NAME_PROBLEMS = Object.freeze({ short: 'At least 3 characters', long: 'At most 16 characters',
    characters: 'Letters, numbers and _ only', blocked: 'Pick another name', player: 'That’s a player’s name' });
// Closes without rating that end the play rating window (the server's PLAY_RATING_DISMISSALS).
const PLAY_RATING_DISMISSALS = 3;
const HELPER_STATES = new Set([
    'disabled', 'checking', 'not-bundled', 'blocked', 'waiting-for-launcher', 'ready', 'no-launcher', 'error'
]);
const HELPER_DETAIL_DISABLED = 'Aro Helper is turned off.';
const HELPER_DETAIL_CHECKING = 'Checking the Aro Helper.';
// A permission read that ran out of time on a busy PC (each read may take 30 s) says nothing about the
// folder, so the start-up Helper check runs again by itself instead of asking for a restart. On the owner's
// PC (2026-11-12) one start-up check ran out after 30 s and a later start passed.
export const HELPER_BUSY_RETRY_MS = 10000;
export const HELPER_BUSY_RETRIES = 5;
const HELPER_DETAIL_READY = 'Aro Helper is ready. Start a world from the Minecraft Launcher and it appears here.';
const HELPER_DETAIL_WAITING = `${HELPER_DETAIL_READY} Setup finishes the next time the launcher closes.`;
// No launcher_profiles.json: the official Minecraft Launcher never ran for this Windows user (another launcher, or no
// Java Edition here). Not an error for the player: the attach still reaches a running Java game, and a game it
// cannot reach comes in through Open to LAN (Helper state `no-launcher`; 2026-11-24: accounts that saw "Could not
// connect to Minecraft" here were sent to this line and never played).
const HELPER_DETAIL_NO_PROFILES = 'Aro didn’t find the Minecraft Launcher on this PC. Start Minecraft: Java Edition '
    + 'and enter a singleplayer world. Aro looks for the running game.';

// What the player sees when the Helper's worlds cannot be checked (Windows did not answer the
// process query, the sessions folder could not be read). The raw error goes to the main log only.
const HELPER_UNAVAILABLE_NOTICE = 'Aro can’t see your running Minecraft right now. It will keep trying.';

function messageOf(err) {
    return err && typeof err.message === 'string' && err.message ? err.message : 'Unknown error.';
}

// The companion session when none is given (smoke runs and tests that never invite): always idle,
// and an invitation is refused.
function idleSession() {
    const notConfigured = 'Aro isn’t available in this version yet.';
    return Object.assign(new EventEmitter(), {
        state: 'idle',
        getStatus: () => ({ state: 'idle', detail: '', pid: null, logs: [] }),
        describe: () => Promise.reject(new Error(notConfigured)),
        start: () => Promise.resolve({ ok: false, error: notConfigured }),
        stop: () => Promise.resolve({ ok: true })
    });
}

// Case-insensitive environment lookup (Windows env names ignore case).
function envValue(env, name) {
    if (!env || typeof env !== 'object') {
        return null;
    }
    const wanted = name.toLowerCase();
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === wanted) {
            return typeof env[key] === 'string' ? env[key] : null;
        }
    }
    return null;
}

export function createServices({
    mode = { smoke: false, test: false, e2e: false },
    env = process.env,
    isPackaged = false,
    buildGatewayUrl,
    resourcesPath = null,
    socketFactory,
    ping = pingServer,
    // Raw status (players.sample intact) for the host-name guard.
    rawStatus = fetchRawStatus,
    // Only buildE2eServicesSetup kind 'server' passes the dedicated test server option (see the e2e docs in AGENTS.md).
    hostNameGuard: hostNameGuardOption = null,
    hostGuardTimers = {
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); })
    },
    // The companion session: CompanionSession in the app (start, describe, stop, getStatus, events).
    // Without one (smoke and tests that never invite) an idle session refuses invitations.
    session: givenSession = null,
    discoveryOptions = {},
    // Poll interval, failure limit and timers of the manual world source (tests).
    manualWorldOptions = {},
    // Wait before the start-up Helper check runs again after a busy timeout (tests shorten it).
    helperBusyRetryMs = HELPER_BUSY_RETRY_MS,
    lanDiscovery,
    // A boolean overrides the age step (tests; true reads as 18+); anything else follows the account.
    adultConfirmed: adultConfirmedOption,
    // A boolean overrides the world backup confirmation (tests); anything else follows the account.
    backupConfirmed: backupConfirmedOption,
    // For these three: an object is used as given, null turns the feature off,
    // undefined lets featureGates decide and builds the default.
    sessionSource: sessionSourceOption,
    helperSetup: helperSetupOption,
    launcherSync: launcherSyncOption,
    helperAttacher: helperAttacherOption,
    // Play with friends (F-discovery-friend-share, F-discovery-friend-relay, F-friends-tab): main.js passes true for every
    // player (friendShareEnabled in app-mode.js, owner decision 1). Off (tests), nothing about it reaches the window.
    friendShare: friendShareOption = false,
    // Staging's account reset (owner request 2026-11-18): main.js passes app-mode.js accountResetEnabled, true only in the
    // Aro Staging install (and a source smoke run). Off, the services have no resetAccount.
    accountReset = false,
    // Whether the friend's world this player's game is in is read from Helper's joined files (src/core/friend-joined.js):
    // true or false as given; undefined reads them outside smoke, test and e2e (the friend-play demo turns it on).
    friendJoinedWatch: friendJoinedWatchOption,
    // The Friends tab's own worlds (src/core/saved-worlds.js: it reads the launchers' save folders). A function
    // returning { worlds, folders } is used as given, null lists none, undefined reads them outside smoke, test and e2e.
    savedWorlds: savedWorldsOption,
    // World control for the Friends tab (src/core/world-control.js): { games: async () => [{ pid, gameDir }], request }
    // replaces the game list and the request (tests, smoke); undefined uses this PC's games outside smoke, test and e2e.
    gameControl: gameControlOption,
    // The friend's Multiplayer list (src/core/server-list.js): a function ({ name, address }) => { ok, added } replaces the
    // servers.dat write (tests, smoke); undefined writes this PC's list outside smoke, test and e2e.
    serverList: serverListOption,
    // Opening the official launcher after a join listed the friend's world in its Multiplayer list (src/core/open-launcher.js):
    // a function () => 'store' | 'legacy' | null replaces it (tests, smoke), null turns it off, undefined opens this PC's
    // launcher outside smoke, test and e2e.
    openLauncher: openLauncherOption,
    // How long Join with no game waits for a game to start, and how often it looks: { waitMs, pollMs } (tests).
    friendJoin: friendJoinOption,
    // Keeping a renamed Aro's items (src/core/aro-player-file.js): a function ({ worldDir, name, earlierNames }) replaces the
    // player file copy (tests, smoke); undefined copies in this PC's saves outside smoke, test and e2e.
    aroItems: aroItemsOption,
    // Problem reports (src/core/problem-report.js): an object { auto, manual } is used as given (tests, smoke), null turns
    // them off, undefined sends them with the device token outside smoke, test and e2e.
    problemReports: problemReportsOption,
    // How a LAN or port world's save is found (src/core/local-world.js: it reads netstat and the game
    // process). A function is used as given, null turns it off, undefined uses it outside smoke and test.
    identifyLocalWorld: identifyLocalWorldOption,
    // Reads where the hosting game says its players are while Aro is in a world (src/core/player-positions.js:
    // it reads netstat and the Helper's file in the sessions folder). A function is used as given, null turns
    // it off, undefined uses it outside smoke and test. Without a sessions folder nothing is read.
    hostPlayerFeed: hostPlayerFeedOption,
    // Three-state like sessionSource: an object is used as given, null turns gateway access off
    // (invites are refused), undefined builds the default client lazily.
    gatewayClient: gatewayClientOption,
    // Encrypted device-token store (main.js injects it outside smoke, test and e2e), or undefined.
    secureStore,
    openAccountBrowser = () => Promise.reject(new Error('Account services are unavailable in this mode.')),
    // Brings the window forward when the browser hands a sign-in back to this app.
    focusApp = () => {},
    accountsEnabled = false,
    // The installed app's updater (src/main/app-updater.js), or null when updates are off.
    updates = null,
    appVersion = '0.0.0',
    fetchImpl = (...args) => globalThis.fetch(...args),
    // Blueprints from Schemat.io (blueprint-catalog.js): an object is used as given, null turns the tab's list off,
    // undefined builds the real catalog outside smoke and test (they never reach the internet).
    blueprintCatalog: blueprintCatalogOption,
    // Counts a schematic's cells before Aro gets it (schematic-sizer.js measure); null leaves the count to the game.
    measureSchematic = null,
    syncProfiles = syncLauncherProfiles,
    removeProfiles = removeHelperFromLauncherProfiles,
    // Launcher process check of the default launcher sync (tests inject a fake; it spawns PowerShell).
    launcherDetect = detectLauncher
} = {}) {
    const session = givenSession ?? idleSession();
    const services = new EventEmitter();
    const discovery = new LanDiscovery({ ...discoveryOptions, socketFactory });
    // A world the player added by its port; pings only 127.0.0.1 and binds nothing.
    const manualSource = new ManualWorldSource({ ...manualWorldOptions, ping });
    // .litematic files the player dropped into the window, in memory only (schematic-files.js).
    const schematics = createSchematicFiles({ session, notice: (value) => services.emit('notice', value), measure: measureSchematic });
    const blueprints = blueprintCatalogOption !== undefined ? blueprintCatalogOption
        : (mode.smoke || mode.test ? null : createBlueprintCatalog({ fetchImpl }));
    // The update state for the renderer carries the version this app runs (current), which the title
    // bar shows next to the name.
    const updateState = (state) => Object.freeze({ ...(state ?? UPDATE_DISABLED), current: appVersion });
    const forwardUpdateState = (state) => services.emit('update-state', updateState(state));
    updates?.on('state', forwardUpdateState);
    // World id -> {versionStatus, version, modLoader?}. Kept apart from the discovery data.
    const versions = new Map();
    // World id -> world from the helper session source. Never stored in LanDiscovery
    // (it caps worlds and expires them after a few seconds).
    const sessionWorlds = new Map();
    // Why Aro could not join a modded world, or a world that checks accounts or keeps a whitelist (#249),
    // for this run ({ code, title, detail, error }, join-failure.js), so the same failure is not repeated
    // (owner, 2026-10-22). Mods belong to the game, so a Helper world is keyed by its game process
    // ('game:<gameId>') and every world that game opens shares the reason; any other world by its id
    // ('world:<id>') while it stays listed. Joining it again clears it.
    const joinFailures = new Map();
    // Preferences and confirmations live on the account (owner decision 2026-10-19): this PC keeps
    // only the encrypted sign-in token. Until the account answers, and while signed out, they are
    // kept in memory for this run and move to the account at sign-in.
    let theme = DEFAULT_THEME;
    let lanEnabled = typeof lanDiscovery === 'boolean' ? lanDiscovery : false;
    let adultOk = typeof adultConfirmedOption === 'boolean' ? adultConfirmedOption : false;
    // The age step's band. The test option is an 18+ answer.
    let ageBand = adultOk ? '18_plus' : null;
    // An answer under 16 holds for the rest of this run.
    let underAge = false;
    // The startup account read is on its way; the renderer holds the first-run screen for its answer.
    let accountReading = false;
    // Per account only: a signed-in account's confirmation, or this run's while accounts are off.
    let backupOk = typeof backupConfirmedOption === 'boolean' ? backupConfirmedOption : false;
    // What Aro calls the player (owner decision 2026-10-21), or null for no name. The signed-in
    // account's name wins, and a name cleared there stays cleared. callNameUnsaved: a name chosen
    // while signed out, which moves to an account without one at sign-in.
    let callName = null, callNameUnsaved = false;
    // The player's name for their Aro on the account (null: the default Aro) and its earlier names, newest first.
    let aroName = null, aroNamesBefore = [];
    // What the player wrote about their own Aro on the account (#530): { playStyle, about }, each a text or null.
    let aroTexts = { playStyle: null, about: null };
    // Aro reached a world in this run of the app for this account (the account's played may be older than this run).
    let aroJoined = false;
    const aroItems = typeof aroItemsOption === 'function' ? aroItemsOption
        : (aroItemsOption === null || mode.smoke || mode.test || mode.e2e ? null : carryAroItems);
    // Usage events (owner decision 2026-10-22): always on since 2026-10-26 (Settings has no switch), except for an
    // account that turned them off while the app still offered it; ratings always go.
    let shareUsage = true;
    // "Improve Aro for everyone" (owner decision 2026-10-25) and whether its one-time notice was answered; both
    // live on the account, so signed out there is no notice.
    let improveAro = true, dataNoticeSeen = true;
    // The Builds tab's first-visit tour: seen on the account, or signed out for this run only.
    let buildsTourSeen = false;
    let friendsTourSeen = false;
    // The live picture on the main window's view card (view-card.js, owner 2026-11-20): on unless the player turned it off.
    let livePreview = true;
    // "Had fun? Invite a friend" after the first play (owner decision 2026-11-02): once per account.
    let invitePromptSeen = false;
    // The play rating window ends for good once the account rated a play or closed it three times without rating
    // (owner 2026-11-10; the account keeps it, PLAY_RATING_DISMISSALS on the server). Signed out, this run counts.
    let playRatingDone = false, playRatingDismissals = 0, ratingEpoch = 0;
    let ratingSupported = false, ratingTimer = null, ratingFlight = null, ratingStopping = false;
    // A rating still owed from an earlier run (owner 2026-11-22): the account keeps when a play of 2+ minutes ended
    // without an answer (playRatingDue), and the next run asks once. This run's own owed rating is not carried.
    let ratingDueSupported = false, ratingDueCarried = false, ratingDueThisRun = false;
    const pendingRatings = new Map(), answeredRatings = new Set(), uncertainRatingWorlds = new Set();
    // The last public account summary seen (signed in or not), or null before the first answer.
    let accountSummary = null;

    let discoveryRunning = false;
    let started = false;
    let disposed = false;
    let inviting = false;
    let recheckingWorld = false;
    let routeInfo = null;
    let lastHostGuard = null;
    // Counts invitations, so a late result can tell that a newer invite or a stop began.
    let inviteGeneration = 0;
    let inviteAbort = null;
    // Only buildE2eServicesSetup kind 'server' passes it, because a dedicated test server has no
    // host player and its status always shows players.online 0 (CoS decision 2026-10-14).
    // Production (main.js passes nothing), smoke and test modes ignore it. It is never read
    // from env or settings.
    const hostGuardException = Boolean(mode && mode.e2e === true
        && hostNameGuardOption && typeof hostNameGuardOption === 'object'
        && hostNameGuardOption.dedicatedTestServer === true);

    // ---- The companion service. The app never calls a model provider directly. ----
    // Test and e2e runs keep the device token in memory (smoke wins over test and e2e, as in app-mode.js).
    const testLikeMode = Boolean(mode && mode.smoke !== true && (mode.test === true || mode.e2e === true));
    // The default gateway client is built at the first invite that needs it (nothing at startup).
    let gatewayClient = gatewayClientOption && typeof gatewayClientOption === 'object' ? gatewayClientOption : null;
    let gatewayBaseUrl = gatewayClient && typeof gatewayClient.baseUrl === 'string' && gatewayClient.baseUrl !== ''
        ? gatewayClient.baseUrl
        : null;
    let gatewayBuilt = gatewayClient !== null;

    // Builds the default client once. Resolves { client, baseUrl }; either may be null.
    function ensureGatewayClient() {
        if (!gatewayBuilt) {
            gatewayBuilt = true;
            if (gatewayClientOption !== null) {
                const resolved = resolveGatewayBaseUrl({ isPackaged, env, buildUrl: buildGatewayUrl });
                if (resolved.ok) {
                    gatewayBaseUrl = resolved.baseUrl;
                    const store = secureStore && typeof secureStore === 'object'
                        ? secureStore
                        : (testLikeMode ? createMemorySecureStore() : null);
                    gatewayClient = createGatewayClient({
                        baseUrl: resolved.baseUrl,
                        appVersion,
                        store,
                        fetchImpl,
                        // Before the age is known the device registers as 'unknown', enough to sign in and read the
                        // account, which carries the band of the birthday given at sign-up (owner decision 2026-11-03).
                        // An answer under 16 sends nothing.
                        ageBand: () => (adultOk ? ageBand : underAge ? null : 'unknown')
                    });
                }
            }
        }
        return { client: gatewayClient, baseUrl: gatewayBaseUrl };
    }

    const accountClient = accountsEnabled ? createAccountClient({ gateway: ensureGatewayClient, ageAllowed: () => !underAge,
        isBusy: () => inviting || BUSY_STATES.has(session.state) || Boolean(session.getStatus().pid),
        openExternal: openAccountBrowser, focusApp, fetchImpl }) : null;
    // The Aro look: in memory here, saved on the signed-in account. Never written to disk.
    const character = createCharacter({ accountClient, isClosing: () => disposed });

    const conversation = createCloudConversation({ fetchImpl, access: async ({ rejected = false } = {}) => {
        if (!adultOk) return { ok: false, error: 'Confirm your age to chat.' };
        if (disposed || mode.smoke || mode.test) return { ok: false, error: 'Chat is unavailable in this test session.' };
        const active = session.getAccess?.();
        if (active && !rejected) return { ok: true, ...active };
        const gateway = ensureGatewayClient();
        if (!gateway.client || !gateway.baseUrl) return { ok: false, error: 'Aro is not available right now.' };
        const credentials = await (rejected ? gateway.client.renewAfterRejection() : gateway.client.ensureToken());
        if (!credentials.ok) return { ok: false, error: gatewayReasonMessage(credentials.reason) };
        return { ok: true, baseUrl: gateway.baseUrl, token: credentials.token };
    } });
    // The app's usage events (usage-events.js), with the device token; none in smoke, test or e2e runs.
    const usageAccess = async () => {
        if (!adultOk || disposed || mode.smoke || mode.test || mode.e2e) return { ok: false };
        const active = session.getAccess?.();
        if (active) return { ok: true, ...active };
        const gateway = ensureGatewayClient();
        if (!gateway.client || !gateway.baseUrl) return { ok: false };
        const credentials = await gateway.client.ensureToken();
        return credentials.ok ? { ok: true, baseUrl: gateway.baseUrl, token: credentials.token } : { ok: false };
    };
    const usage = createUsageEvents({ fetchImpl, enabled: () => shareUsage, log: (line) => console.warn(line), access: usageAccess });
    // Problem reports (src/core/problem-report.js; owner decision 2026-11-22): when Aro cannot join a world or stops
    // unexpectedly, the mods, versions, error and cleaned log of that game go to the service by themselves while
    // "Improve Aro for everyone" is on; Send a report in Settings sends one whenever the player asks. None in smoke,
    // test or e2e, where only an injected reporter runs.
    const problemReporter = problemReportsOption !== undefined ? problemReportsOption
        : (mode.smoke || mode.test || mode.e2e ? null : createProblemReporter({ fetchImpl, enabled: () => improveAro, access: usageAccess }));
    // The game Aro was last invited into: its validated folder (read here, never sent), its versions and the name Aro has there.
    let problemContext = null;
    // The last lines of the app log (Connection help), for a report.
    const appLogLines = [];
    services.on('log-line', (line) => {
        if (typeof line !== 'string') return;
        appLogLines.push(line);
        if (appLogLines.length > STATUS_LOG_LINES) appLogLines.shift();
    });
    const reportLog = () => appLogLines.map((line) => redactSecrets(line)).slice(-STATUS_LOG_LINES);
    // The game folder a report reads its mods and log from, and how it was found (the report's `game.folder`): `world`
    // the invited world's own game, `game` the game listening on the invited port (its save not identified), `helper`
    // the last game seen with the Helper, `saves` the game folder of the newest saved world, `default` the official
    // launcher's. Owner 2026-11-27: a world added by its port (most players whose Helper published no world) still
    // sends its game's mods and log, so the guesses after `helper` are said as guesses.
    async function problemGameDir(context) {
        if (context?.gameDir) return { gameDir: context.gameDir, folder: context.folder };
        if (!lastGameDir) { try { await helperGames(); } catch { /* the next guess */ } }
        if (lastGameDir) return { gameDir: lastGameDir, folder: 'helper' };
        try { await refreshSavedWorlds(false); } catch { /* the next guess */ }
        const newest = [...savedWorlds.worlds].sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0))[0];
        const save = newest ? savedWorlds.folders.get(newest.id) : null;
        if (typeof save === 'string') return { gameDir: path.dirname(path.dirname(save)), folder: 'saves' };
        return env.APPDATA ? { gameDir: path.join(env.APPDATA, '.minecraft'), folder: 'default' } : { gameDir: null };
    }
    // What a report says of the game: the invite's game with how its folder was found.
    const reportGame = (game, folder) => (folder ? { ...(game ?? {}), folder } : game ?? null);
    function reportProblem(trigger, code, error = '') {
        if (!problemReporter || !problemContext || disposed) return;
        const invited = problemContext, appLog = reportLog();
        void problemGameDir(invited).catch(() => ({ gameDir: null }))
            .then((place) => (disposed ? null : problemReporter.auto({ key: `${trigger}:${code}:${invited.key}`, trigger, code, error, gameDir: place.gameDir ?? null,
                game: reportGame(invited.game, place.folder), keepNames: invited.keepNames, app: { version: appVersion }, appLog })))
            .then((result) => { if (result?.ok && !disposed) services.emit('log-line', `[problem-report] sent trigger=${trigger}`); }, () => {});
    }
    session.on('start-failed', ({ code, cause }) => reportProblem('join-failed', code ?? 'start-failed', cause));
    const PROBLEM_REPORT_ERRORS = { 'not-signed-in': 'Sign in to send a report.', 'daily-limit': 'That’s enough reports for today. Thank you!' };
    async function sendProblemReport() {
        if (!problemReporter) return { ok: false, error: 'Reports aren’t available in this version.' };
        const place = await problemGameDir(problemContext).catch(() => ({ gameDir: null }));
        const result = await problemReporter.manual({ gameDir: place.gameDir ?? null, game: reportGame(problemContext?.game, place.folder),
            keepNames: problemContext?.keepNames ?? [], app: { version: appVersion }, appLog: reportLog() });
        return result?.ok ? { ok: true } : { ok: false, error: PROBLEM_REPORT_ERRORS[result?.reason] ?? 'Couldn’t send the report. Try again later.' };
    }
    // Before this PC ever signed in (app-steps.js, owner 2026-11-24): the app started, and Sign in was pressed. Only the
    // step and the version; none in smoke, test or e2e runs, or without accounts.
    const appSteps = createAppSteps({ fetchImpl, version: appVersion, log: (line) => console.warn(line),
        baseUrl: () => (!accountsEnabled || disposed || mode.smoke || mode.test || mode.e2e ? null : ensureGatewayClient().baseUrl ?? null) });
    // Decided once, before anything this run can register the PC: the first-run screen reads the account before its Sign
    // in action, and that read already stores a device token, so a later look would miss the press.
    let neverSignedInAtStart = null;
    const neverSignedIn = () => (neverSignedInAtStart ??= !ensureGatewayClient().client?.getInfo?.().hasToken);
    const helperStatesSeen = new Set(), worldsSeen = new Set();
    // For the app chat (chat-app-state.js): why the last play of this run ended, and why the last Play together did
    // not start. Codes only; a Play together that starts clears the second.
    let lastStopReason = null, lastInviteFailure = null;
    // Why an invite failed, as a short code (the messages are for people).
    function inviteFailureCode(result) {
        if (typeof result?.code === 'string') return result.code.toLowerCase().replace(/[^a-z0-9_.:-]/g, '_').slice(0, 48);
        const text = String(result?.error ?? '').toLowerCase();
        const kinds = [['age', /age/], ['closing', /closing/], ['stopped', /stopped|cancel/], ['busy', /finish|wait for|already/], ['world', /world/],
            ['version', /version|supported/], ['service', /service|connect|sign in|account/]];
        return kinds.find(([, pattern]) => pattern.test(text))?.[0] ?? 'other';
    }
    // Why play ended, whether its memories were saved and, when not, why (companion-session.js saveFailure), how
    // long the stop took and how many memory uploads it had to send again: codes and counts only (#497).
    session.on('stopped', ({ reason, saved, saveFailure, stopMs, uploadRetries }) => {
        lastStopReason = reason;
        usage.track('play_stopped', { reason, saved, ...(saveFailure ? { save_failure: saveFailure } : {}), stop_ms: stopMs, upload_retries: uploadRetries });
        // The companion process ended by itself while Aro played: a problem report (above). While the invite is still
        // starting, start-failed follows with the join's code and cause, so that report goes instead (review 2026-11-27:
        // this one came first and the minute between automatic reports dropped the better one).
        if (reason === 'companion_failed' && !inviting) reportProblem('play-stopped', reason);
    });
    // While Aro is in a world: the Helper's report of where that world's players are goes to the engine, so
    // Aro can go to a player it cannot see on every Minecraft version. Only read where the session source
    // reads the same folder; positions are never logged, kept or sent anywhere else.
    let hostPlayers = null;
    function stopHostPlayers() {
        const feed = hostPlayers;
        hostPlayers = null;
        try { feed?.close(); } catch { /* Already closed. */ }
    }
    function startHostPlayers(port) {
        stopHostPlayers();
        const dir = sessionSource && typeof sessionSource.dir === 'string' ? sessionSource.dir : null;
        const start = hostPlayerFeedOption === undefined ? (mode.smoke || mode.test ? null : startHostPlayerFeed)
            : (typeof hostPlayerFeedOption === 'function' ? hostPlayerFeedOption : null);
        if (!dir || !start || typeof session.setHostPlayers !== 'function') return;
        try { hostPlayers = start({ dir, port, onReport: (report) => session.setHostPlayers(report) }); } catch { hostPlayers = null; }
    }
    session.on('stopped', stopHostPlayers);
    // How long each step of an invite took (usage event invite_timing, companion-session.js startTiming): the
    // session's steps, and before them the app's own checks from the press (checksMs, set just before the start).
    let invitePressedAt = null, checksMs = null;
    session.on('start-timing', (timing) => {
        usage.track('invite_timing', { ...timing, ...(Number.isSafeInteger(checksMs) ? { checks_ms: checksMs } : {}) });
        checksMs = null; invitePressedAt = null;
    });
    session.on('game-chat-reply-timing', (timing) => usage.track('game_chat_reply_timing', timing));
    // The start's steps for the game dialog's progress bar.
    session.on('start-progress', ({ stage } = {}) => { if (typeof stage === 'string') services.emit('invite-progress', { phase: 'joining', step: stage }); });
    // A companion process prepared before the invite (CompanionSession.warm): while a world is listed and Aro is not
    // playing, so the invite finds the process started and the engine read (2026-11-23: a player's first invite waited
    // 26-141 s while this ran after the press). It ends after WARM_IDLE_MS without a listed world, and when the app quits.
    let warmIdleTimer = null;
    function warmCompanion(listed) {
        if (disposed || typeof session.warm !== 'function') return;
        if (listed) {
            clearTimeout(warmIdleTimer); warmIdleTimer = null;
            session.warm();
        } else if (!warmIdleTimer && session.spare) {
            warmIdleTimer = setTimeout(() => { warmIdleTimer = null; void session.coolDown?.(); }, WARM_IDLE_MS);
            warmIdleTimer.unref?.();
        }
    }
    session.on('stopped', () => { setTimeout(() => warmCompanion(listWorlds().length > 0), 0).unref?.(); });
    // Who is who in the world Aro is in (multiplayer roles, owner decision 2026-11-14): the Helper's hash of the name of
    // the player who opened it, never the name, and the friends' Aro this app let in through its relay. The engine
    // names them among the online players (engine/multiplayer). Sent when Aro is in, and again when a friend's Aro comes.
    // That player is also the one who invited Aro (inviter_sha256): Play together brings Aro into the world this PC's own
    // game opened, so the Aro's play style is theirs (observation.invited_by, owner 2026-11-18).
    let rolesWorld = null;
    function sendWorldRoles() {
        if (!rolesWorld || typeof session.setWorldRoles !== 'function') return;
        const owner = typeof rolesWorld.hostNameSha256 === 'string' && /^[0-9a-f]{64}$/.test(rolesWorld.hostNameSha256) ? rolesWorld.hostNameSha256 : null;
        const aros = Number.isSafeInteger(rolesWorld.pid) && aroGuests ? aroGuests.names(rolesWorld.pid) : [];
        if (owner || aros.length) session.setWorldRoles({ owner_sha256: owner, aros, inviter_sha256: owner });
    }
    session.on('stopped', () => { rolesWorld = null; });
    // Configuration only: no client construction, token storage or network calls.
    // A configured address does not prove that the service is reachable or signed in.
    // The Discord community in the browser: the website's invitation (its public /api/config) when it
    // names a valid one, else the built-in invitation. Nothing about the player is sent.
    async function openDiscord() {
        let invite = DISCORD_INVITE;
        const resolved = resolveGatewayBaseUrl({ isPackaged, env, buildUrl: buildGatewayUrl });
        if (resolved.ok) {
            try {
                const response = await fetchImpl(`${siteOriginForGateway(resolved.baseUrl)}/api/config`,
                    { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(5000) });
                const text = response.ok ? await response.text() : '';
                const named = text.length <= 16384 ? JSON.parse(text || 'null')?.discordInvite : null;
                if (isDiscordInvite(named)) invite = named;
            } catch { /* The built-in invitation. */ }
        }
        try {
            await openAccountBrowser(invite);
            return { ok: true };
        } catch {
            return { ok: false, error: 'Couldn’t open Discord. Try again.' };
        }
    }

    // The Blueprints tab (F-blueprint-browser): browse Schemat.io, then hand a build to Aro the way a dropped file goes.
    async function browseBlueprints(request) {
        if (!blueprints) return { ok: false, error: BLUEPRINT_MESSAGES.unavailable };
        try { return await blueprints.browse(request); } catch { return { ok: false, error: BLUEPRINT_MESSAGES.offline }; }
    }
    async function addBlueprint(id) {
        if (!blueprints) return { ok: false, error: BLUEPRINT_MESSAGES.unavailable };
        let file;
        try { file = await blueprints.download(id); } catch { file = { ok: false, error: BLUEPRINT_MESSAGES.offline }; }
        if (!file.ok) return file;
        const result = await schematics.add(file.name, file.bytes);
        return { ...result, title: file.title, name: file.name };
    }
    // id: a listed build, null for Schemat.io, or one of the other sites (BLUEPRINT_OTHER_SITES), which open without a catalog.
    async function openBlueprintPage(id) {
        const url = isBlueprintSite(id) ? BLUEPRINT_OTHER_SITES[id] : blueprints?.pageUrl(id) ?? null;
        if (!url) return { ok: false, error: id === null ? BLUEPRINT_MESSAGES.unavailable : BLUEPRINT_MESSAGES.unknown };
        try {
            await openAccountBrowser(url);
            return { ok: true };
        } catch {
            return { ok: false, error: 'Couldn’t open the page. Try again.' };
        }
    }

    function getPlaySupport() {
        const serviceConfigured = gatewayClientOption === null ? false
            : gatewayClient ? isGatewayBaseUrl(gatewayBaseUrl, { allowLoopbackHttp: !isPackaged })
                : resolveGatewayBaseUrl({ isPackaged, env, buildUrl: buildGatewayUrl }).ok;
        return { mode: 'cloud', serviceConfigured, versions: SUPPORTED_VERSIONS_TEXT };
    }

    // Removes the device token and install id from any text that leaves the services.
    function redactSecrets(text) {
        const client = gatewayClient;
        if (!client || typeof client.redact !== 'function') {
            return text;
        }
        try {
            return client.redact(text);
        } catch {
            return text;
        }
    }

    // The plain-English text for a gateway client failure reason (invite and token renewal).
    function gatewayReasonMessage(reason) {
        if (reason === 'not-confirmed') {
            return AGE_MESSAGES.required;
        }
        return typeof reason === 'string' && Object.hasOwn(GATEWAY_NOTICES, reason)
            ? GATEWAY_NOTICES[reason]
            : GATEWAY_NOTICES['service-unavailable'];
    }

    // ---- Companion Helper wiring: what runs in this mode, and where it lives. ----
    // Fail closed: in smoke, test and e2e mode no override may point at the real install
    // folder. This runs before any path is resolved or any file is touched and throws out of
    // createServices. Production mode is not checked.
    const guardResult = assertNoRealLocations({
        mode,
        installRoot: envValue(env, 'COMPANION_HELPER_ROOT') || null,
        sessionsDir: envValue(env, 'COMPANION_SESSIONS_DIR') || null
    });
    const gates = featureGates({ mode, helperRootOverride: envValue(env, 'COMPANION_HELPER_ROOT') });
    const findLocalWorld = identifyLocalWorldOption === undefined ? (mode.smoke || mode.test ? null : identifyLocalWorld)
        : (typeof identifyLocalWorldOption === 'function' ? identifyLocalWorldOption : null);
    let helperSetup = null;
    let sessionSource = null;
    let launcherSync = null;
    let helperState = { state: 'disabled', detail: HELPER_DETAIL_DISABLED, root: null, jarPath: null, sessionsDir: null };
    let helperInfo = { root: null, jarPath: null, sessionsDir: null };
    // The newest world the Helper left closed because of a world-sharing mod, while its game runs.
    let helperRefusal = null;
    // With friend share on: the consents this run wrote (src/core/friend-share.js) and the newest shared world's
    // share block for the window ({ pid, startedAt, world, mcVersion, via, state, address }).
    let friendShare = null;
    let helperShare = null;
    // With friend share on: the friend relay share (src/core/friend-relay-share.js, one at a time) and the listed Helper
    // worlds it may open ({ id, pid, startedAt }: validated, published, no e4mc share block).
    let relayShare = null;
    let relayWorlds = [];
    // With friend share on: friends' Aro names listed for the Helper (aro-guests.js), the friends list with its minute
    // presence beat (friends-service.js), and this player's Aro in a friend's world (Bring my Aro, friend-guest.js).
    let aroGuests = null;
    let friends = null;
    // The friend relays the games are on (scheduleJoinedWatch); declared here because the watch starts with friends.
    const JOINED_WATCH_MS = 3000;
    let joinedNow = [], joinedSeen = '[]', joinedTimer = null;
    // The friend relay address this player's Aro went to as a guest, and the last guestLeaveStep answer for it.
    let guestConnector = null, guestAddress = null, guestNickname = null, guestStep = null;

    {
        const buildSetup = helperSetupOption === undefined && gates.helperSetup;
        const buildSessions = sessionSourceOption === undefined && gates.sessions;
        try {
            if (buildSetup || buildSessions) {
                const root = resolveInstallRoot({ env, mode });
                const sessionsDir = resolveSessionsDir({ env, mode, root });
                if (buildSetup) {
                    helperSetup = createHelperSetup({
                        root,
                        lock: readHelperLock(),
                        bundledJarPath: bundledHelperJarPath({ isPackaged, resourcesPath }),
                        aclTool: createWindowsAclTool(),
                        sessionsDir
                    });
                }
                if (buildSessions) {
                    sessionSource = new SessionSource({ dir: sessionsDir });
                }
            }
        } catch (err) {
            helperSetup = null;
            sessionSource = null;
            helperState = {
                state: 'error',
                detail: `Aro Helper could not be set up: ${messageOf(err)}`,
                root: null,
                jarPath: null,
                sessionsDir: null
            };
        }
        if (helperSetupOption && typeof helperSetupOption === 'object') {
            helperSetup = helperSetupOption;
        }
        if (sessionSourceOption && typeof sessionSourceOption === 'object') {
            sessionSource = sessionSourceOption;
        }
        if (launcherSyncOption && typeof launcherSyncOption === 'object') {
            launcherSync = launcherSyncOption;
        }
    }
    const helperPathsInfo = helperSetup && helperSetup.paths ? helperSetup.paths : null;
    if (helperPathsInfo) {
        helperInfo = {
            root: helperPathsInfo.root ?? null,
            jarPath: helperPathsInfo.jarPath ?? null,
            sessionsDir: helperPathsInfo.sessionsDir ?? null
        };
        helperState = { ...helperState, ...helperInfo };
    }
    if (friendShareOption === true && sessionSource && typeof sessionSource.dir === 'string') {
        friendShare = createFriendShare({ dir: sessionSource.dir });
        const sharesDir = sessionSource.dir;
        // Development only: COMPANION_DEV_RELAY and COMPANION_DEV_RELAY_SECRET name a relay on this PC or the LAN and
        // the ticket is minted here. A packaged app never reads them.
        const devRelay = isPackaged === false ? devRelayFromEnv(env) : null;
        // Friends' Aro in the shared world (src/core/aro-guests.js): listed for the Helper before their connection
        // opens, and the list goes with the consent when sharing ends.
        // The names the player gave their own Aro are reserved in the same file from the moment sharing starts.
        aroGuests = createAroGuests({ dir: sharesDir, protect: () => [aroName, ...aroNamesBefore].filter(Boolean) });
        relayShare = createRelayShare({
            fetchTicket: () => fetchRelayTicket(devRelay),
            consent: {
                // The host's Aro names are reserved before the consent lets the Helper open the guard.
                write: async (pid, startedAt, requestId) => {
                    await aroGuests.reserve(pid);
                    return writeShareConsent({ dir: sharesDir, pid, startedAt, via: RELAY_VIA, requestId });
                },
                remove: async (pid) => {
                    await aroGuests.clear(pid).catch(() => {});
                    return removeShareConsent({ dir: sharesDir, pid });
                }
            },
            guardReady: (target, requestId) => {
                const world = relayWorldOf(target.pid);
                return world?.startedAt === target.startedAt && world.port === target.port
                    && world.relay.guarded === true && world.relay.requestId === requestId;
            },
            admitGuest: async (target, name) => {
                const admitted = await aroGuests.admit(target.pid, name);
                if (admitted && rolesWorld?.pid === target.pid) sendWorldRoles();
                return admitted;
            },
            // The host's Minecraft name arrives with the guard acknowledgement (Helper 0.16.0).
            worldFacts: (target) => ({ owner: relayWorldOf(target.pid)?.owner ?? null }),
            onChange: (shown) => {
                if (disposed) return;
                trackShare(shown);
                services.emit('helper-state', getHelperState());
                // Friends see the share at once, not at the next minute's beat.
                void friends?.beat();
                emitFriendsTab();
            },
            log: (line) => { console.log(line); }
        });
        // Aro friends (src/main/friends-service.js): behind the same switch as playing with friends for now.
        friends = createFriendsService({
            client: () => ensureGatewayClient().client,
            active: () => inviting || BUSY_STATES.has(session.state) || Boolean(session.getStatus().pid),
            presence: friendsPresence,
            onChange: () => { emitFriendsTab(); },
            log: (line) => { console.log(line); }
        });
        if (friendJoinedWatchOption ?? (!mode.smoke && !mode.test && !mode.e2e)) scheduleJoinedWatch(0);
    }
    // The folders that will really be used (an injected setup or session source may carry its own).
    assertNoRealLocations({
        mode,
        installRoot: helperInfo.root || null,
        sessionsDir: helperInfo.sessionsDir
            || (sessionSource && typeof sessionSource.dir === 'string' ? sessionSource.dir : null)
    });
    // The default launcher sync is built last: it needs the helper jar path, known only after setup ran.
    let lastSyncCode = null;
    async function syncLauncher() {
        lastSyncCode = null;
        const profilesFile = launcherProfilesPath({ env });
        // Smoke, test and e2e mode never write the real launcher_profiles.json (checked before any IO).
        assertNoRealLocations({ mode, launcherProfiles: profilesFile });
        const result = await syncProfiles({
            filePath: profilesFile,
            jarPath: helperInfo.jarPath,
            root: helperInfo.root
        });
        lastSyncCode = result && typeof result.code === 'string' ? result.code : null;
        if (result && result.ok && helperSetup) {
            try {
                helperSetup.prune(Array.isArray(result.referencedJars) ? result.referencedJars : []);
            } catch (err) {
                console.warn(`Pruning old helper files failed: ${messageOf(err)}`);
            }
        }
        return result;
    }
    // Removal of OUR token, used when the install folder or the jar is no longer trusted. Same guard
    // and same backup as the sync. A launcher_profiles.json that does not exist has nothing to remove.
    async function removeLauncherToken() {
        const profilesFile = launcherProfilesPath({ env });
        assertNoRealLocations({ mode, launcherProfiles: profilesFile });
        const result = await removeProfiles({ filePath: profilesFile, root: helperInfo.root });
        if (result && result.ok === false && result.code === 'missing') {
            return { ok: true, changed: false };
        }
        return result;
    }
    if (launcherSyncOption === undefined && gates.launcherSync && helperSetup) {
        launcherSync = createLauncherSync({ detectLauncher: launcherDetect, sync: syncLauncher, remove: removeLauncherToken });
    }
    // A game that started without the Helper (already running when the launcher profile was set up, or from a
    // launcher the profile token cannot reach) gets it by attach (src/core/helper-attach.js). Production only, like
    // the launcher sync: e2e, test and smoke mode never attach to a game on this PC.
    let helperAttacher = null;
    if (helperAttacherOption && typeof helperAttacherOption === 'object') {
        helperAttacher = helperAttacherOption;
    } else if (helperAttacherOption === undefined && gates.launcherSync && helperSetup && sessionSource) {
        helperAttacher = new HelperAttacher({
            hasHelper: (pid) => sessionSource.hasSessionFor(pid),
            jarPath: () => helperInfo.jarPath,
            log: (line) => console.log(line),
            report: ({ code }) => usage.track('helper_attach', { result: ATTACH_RESULTS[code] ?? 'failed' })
        });
    }
    if (helperAttacher instanceof HelperAttacher) {
        helperAttacher.onPhase = onAttachPhase;
        helperAttacher.onBedrock = onBedrock;
    }

    // The game the attach is working on (Helper state `connecting`, the play guide's "Finding your world"):
    // from the first try until its world is listed, at most ATTACH_FINDING_MS after a loaded attach (a game on
    // its title screen has no world to list yet), and never after the last failed try. Games the attach gave up
    // on are `attachFailed`: only those need the launcher closed, so the token reaches their next start.
    let attachFinding = null;
    const attachFailed = new Set();
    let attachView = 'false/false';
    function publishAttachView() {
        const view = `${Boolean(attachFinding)}/${attachFailed.size > 0}`;
        if (view !== attachView && !disposed) {
            attachView = view;
            services.emit('helper-state', getHelperState());
        }
    }
    function setAttachFinding(next) {
        if (attachFinding?.timer) clearTimeout(attachFinding.timer);
        attachFinding = next;
        publishAttachView();
    }
    function onAttachPhase({ pid, phase, final }) {
        if (disposed) return;
        if (phase === 'failed' && final) {
            attachFailed.add(pid);
        } else if (phase !== 'failed') {
            attachFailed.delete(pid);
        }
        if (phase === 'attaching') {
            setAttachFinding({ pid, timer: null });
        } else if (phase === 'loaded') {
            const timer = setTimeout(() => { if (attachFinding?.pid === pid) setAttachFinding(null); }, ATTACH_FINDING_MS);
            timer.unref?.();
            setAttachFinding({ pid, timer });
        } else if (attachFinding?.pid === pid && (phase === 'gone' || final)) {
            setAttachFinding(null);
        } else {
            publishAttachView();
        }
    }

    // Minecraft for Windows (Bedrock) runs and no Java game does (the attach watcher's process list): the play guide
    // then says Aro needs Java Edition.
    let bedrockOnly = false;
    function onBedrock(value) {
        if (disposed || bedrockOnly === Boolean(value)) return;
        bedrockOnly = Boolean(value);
        services.emit('helper-state', getHelperState());
    }

    function getHelperState() {
        const state = { ...helperState, connecting: Boolean(attachFinding), attachFailed: attachFailed.size > 0, ...(bedrockOnly ? { bedrock: true } : {}) };
        const withRefusal = helperRefusal ? { ...state, refusal: { ...helperRefusal, mods: [...helperRefusal.mods] } } : state;
        // Friend share adds its flag and the shared world only while it is on.
        // The relay share, while there is one, is the share the window shows; otherwise the e4mc share block.
        const share = relayShare?.view() ?? helperShare;
        return friendShare ? { ...withRefusal, friendShare: true, relayWorlds: relayWorlds.map((entry) => ({ ...entry })),
            ...(share ? { share: { ...share } } : {}) } : withRefusal;
    }

    // The play guide says why no world shows: reason, mod ids and world name only, no paths. With friend share on
    // it also names the game (pid), its session file's startedAt and version, which the window passes back to share,
    // and whether this run's consent for it is in place.
    function refusalView(newest) {
        if (!newest) return null;
        const view = { reason: newest.reason, mods: [...newest.mods], world: newest.world ?? null };
        return friendShare ? { ...view, pid: newest.pid, startedAt: newest.startedAt, mcVersion: newest.mcVersion ?? null,
            shareRequested: friendShare.requested(newest.pid, newest.startedAt) } : view;
    }

    function setHelperRefusal(refusals) {
        const newest = Array.isArray(refusals) && refusals.length > 0 ? refusals[0] : null;
        const next = refusalView(newest);
        if (JSON.stringify(next) === JSON.stringify(helperRefusal)) {
            return;
        }
        helperRefusal = next;
        if (!disposed) {
            services.emit('helper-state', getHelperState());
        }
    }

    // Friend share: adopt a world an earlier run left shared, and send the window the newest shared world and the
    // refusal's consent flag when either changed. Only validated worlds count (shares() lists listed worlds only).
    function syncFriendShare() {
        if (!friendShare || !sessionSource || disposed) return;
        const shares = typeof sessionSource.shares === 'function' ? sessionSource.shares() : [];
        for (const shown of shares) if (shown.share.state !== 'stopped') friendShare.adopt(shown.pid, shown.startedAt);
        const newest = shares[0] ?? null;
        const nextShare = newest ? { pid: newest.pid, startedAt: newest.startedAt, world: newest.world ?? null, mcVersion: newest.mcVersion ?? null,
            via: newest.share.via, state: newest.share.state, address: newest.share.address } : null;
        const refusals = typeof sessionSource.refusals === 'function' ? sessionSource.refusals() : [];
        const nextRefusal = refusalView(refusals[0] ?? null);
        const nextRelayWorlds = listRelayWorlds();
        // A relay share whose world left the list (or became another session) stops and its consent goes.
        void relayShare?.reconcile(relayWorldOf);
        if (JSON.stringify(nextShare) === JSON.stringify(helperShare) && JSON.stringify(nextRefusal) === JSON.stringify(helperRefusal)
            && JSON.stringify(nextRelayWorlds) === JSON.stringify(relayWorlds)) return;
        helperShare = nextShare; helperRefusal = nextRefusal; relayWorlds = nextRelayWorlds;
        services.emit('helper-state', getHelperState());
    }

    // ---- Play with friends through the friend relay (F-discovery-friend-relay) ----
    // A listed Helper world the relay may open: the session the source shows for its pid is published and carries no
    // e4mc share block. { startedAt, port, world, mcVersion, protocol, relay } or null. protocol is the world's own,
    // from the source's status ping, so the relay can tell a friend on another version which version it runs.
    function relayWorldOf(pid) {
        if (!sessionSource || typeof sessionSource.shownSession !== 'function') return null;
        const listed = Array.from(sessionWorlds.values()).find((world) => world.pid === pid);
        const shown = listed ? sessionSource.shownSession(pid) : null;
        const protocol = Number.isSafeInteger(listed?.version?.protocol) && listed.version.protocol > 0 ? listed.version.protocol : null;
        return shown?.state === 'published' && !shown.share && shown.relay?.version === RELAY_GUARD_VERSION
            ? { startedAt: shown.startedAt, port: listed.port, world: shown.world ?? null, mcVersion: shown.mcVersion ?? null, protocol,
                owner: shown.relay.hostName ?? null, relay: shown.relay } : null;
    }
    function listRelayWorlds() {
        if (!relayShare) return [];
        const rows = [];
        for (const world of sessionWorlds.values()) {
            const target = relayWorldOf(world.pid);
            if (target) rows.push({ id: world.id, pid: world.pid, startedAt: target.startedAt });
        }
        return rows;
    }
    // The ticket: from the Aro server with the device token (never refreshed while an Aro session runs), or minted
    // here for the development relay.
    function fetchRelayTicket(devRelay) {
        if (devRelay) return Promise.resolve(devRelayTicket(devRelay));
        const { client } = ensureGatewayClient();
        if (!client || typeof client.relayTicket !== 'function') return Promise.resolve({ ok: false, reason: 'not-configured' });
        const companionActive = inviting || BUSY_STATES.has(session.state) || Boolean(session.getStatus().pid);
        return client.relayTicket({ renew: !companionActive });
    }
    async function startRelayShare(target) {
        if (!relayShare || disposed) return { ok: false, error: FRIEND_SHARE_MESSAGES.unavailable };
        const world = relayWorldOf(target.pid);
        if (!world || world.startedAt !== target.startedAt) return { ok: false, error: FRIEND_SHARE_MESSAGES.changed };
        const result = await relayShare.start({ pid: target.pid, startedAt: world.startedAt, world: world.world, mcVersion: world.mcVersion,
            protocol: world.protocol, owner: world.owner, port: world.port });
        if (result.ok) return { ok: true };
        if (result.reason === 'cancelled') return { ok: false, error: FRIEND_SHARE_MESSAGES.changed };
        return { ok: false, error: FRIEND_SHARE_MESSAGES[RELAY_START_MESSAGES[result.reason] ?? 'startFailed'] };
    }
    async function stopRelayShare(target) {
        if (!relayShare || disposed) return { ok: false, error: FRIEND_SHARE_MESSAGES.unavailable };
        const shown = relayShare.view();
        if (!shown || shown.pid !== target.pid || shown.startedAt !== target.startedAt) return { ok: false, error: FRIEND_SHARE_MESSAGES.changed };
        const result = await relayShare.stop();
        return result.ok ? { ok: true } : { ok: false, error: FRIEND_SHARE_MESSAGES.stopFailed };
    }

    // Usage events for sharing (docs/multiplayer-launch-plan.md 2.9): share_started when a relay share goes live,
    // share_stopped with how long it was live and the most friends connected at once. Never names or addresses.
    let shareStats = null; // { key, since } while a relay share is live or reconnecting
    function trackShare(shown) {
        const key = shown ? `${shown.pid}:${shown.startedAt}` : null;
        if (shareStats && (!shown || shown.state === 'stopped' || shareStats.key !== key)) {
            const stats = shareStats.key === key ? relayShare?.stats?.() : null;
            usage.track('share_stopped', { reason: shown?.state === 'stopped' && shareStats.key === key ? 'stopped' : 'closed',
                share_ms: Date.now() - shareStats.since, ...(stats ? { max_friends: stats.maxFriends } : {}) });
            shareStats = null;
        }
        if (!shareStats && shown?.state === 'live') {
            shareStats = { key, since: Date.now() };
            usage.track('share_started', { via: 'relay', ...(shown.mcVersion ? { version: shown.mcVersion } : {}) });
        }
    }

    // ---- Aro friends: presence and Bring my Aro (friends-service.js, friend-guest.js) ----
    // What this player is doing, for friends' lists: playing while a Helper world is listed or Aro runs, sharing while
    // the relay share is live, with that world's version and protocol (never its name).
    function friendsPresence() {
        const share = relayShare?.view();
        const live = share?.state === 'live';
        const world = live ? relayWorldOf(share.pid) : null;
        return { playing: sessionWorlds.size > 0 || BUSY_STATES.has(session.state), sharing: live,
            ...(world ? { version: world.mcVersion ?? undefined, protocol: world.protocol ?? undefined, hostName: world.owner ?? undefined } : {}) };
    }
    async function stopGuest() {
        const connector = guestConnector;
        guestConnector = null;
        const was = guestAddress;
        guestAddress = null;
        guestNickname = null;
        guestStep = null;
        if (was) emitFriendsTab();
        await connector?.stop().catch(() => {});
    }
    session.on('stopped', () => { void stopGuest(); });

    // ---- The Friends tab (docs/multiplayer-launch-plan.md 2.1): my worlds, the open one and its share, friends ----
    const SAVED_WORLDS_TTL_MS = 20000;
    let savedWorlds = { at: 0, worlds: [], folders: new Map() };
    let savedWorldsReading = null; // the listing in flight, shared by every caller meanwhile
    const savedWorldsReader = createSavedWorldsReader();
    // pid:startedAt -> the open save folder of that Helper world (SessionSource.identifyWorld), found once per session.
    const openFolders = new Map();
    function readSavedWorlds() { // the listing or a promise of it; its one caller awaits it inside a try
        if (savedWorldsOption === null) return { worlds: [], folders: new Map() };
        if (typeof savedWorldsOption === 'function') return savedWorldsOption();
        if (mode.smoke || mode.test || mode.e2e) return { worlds: [], folders: new Map() };
        return savedWorldsReader.list(gameDirs({ env }));
    }
    // My saved worlds, listed again after SAVED_WORLDS_TTL_MS or on refresh; overlapping callers share one listing.
    function refreshSavedWorlds(refresh) {
        if (!refresh && Date.now() - savedWorlds.at <= SAVED_WORLDS_TTL_MS) return savedWorlds;
        savedWorldsReading ??= (async () => {
            try { savedWorlds = { at: Date.now(), ...(await readSavedWorlds()) }; } catch { savedWorlds = { at: Date.now(), worlds: [], folders: new Map() }; }
            return savedWorlds;
        })().finally(() => { savedWorldsReading = null; });
        return savedWorldsReading;
    }
    async function openWorldFolder(world) {
        const key = `${world.pid}:${world.startedAt}`;
        if (openFolders.has(key)) return openFolders.get(key);
        let folder = null;
        if (sessionSource && typeof sessionSource.identifyWorld === 'function') {
            const listed = Array.from(sessionWorlds.values()).find((entry) => entry.pid === world.pid);
            const found = listed ? await sessionSource.identifyWorld(listed.id).catch(() => ({ ok: false })) : { ok: false };
            if (found?.ok) folder = path.join(found.gameDir, 'saves', found.folder);
        }
        if (openFolders.size > 20) openFolders.clear();
        openFolders.set(key, folder);
        return folder;
    }
    // The window's whole Friends tab: whether the player is signed in, the friends list, my worlds newest first with
    // the open one marked and its relay share, and the player's own invite link (Copy friend link).
    async function getFriendsTab({ refresh = false } = {}) {
        await refreshSavedWorlds(refresh);
        const share = relayShare?.view() ?? null;
        let open = null;
        for (const row of listRelayWorlds()) {
            const world = relayWorldOf(row.pid);
            if (!world) continue;
            const folder = await openWorldFolder({ pid: row.pid, startedAt: world.startedAt });
            const id = folder ? savedWorldId(folder) : null;
            open = { worldId: id && savedWorlds.folders.has(id) ? id : null, pid: row.pid, startedAt: world.startedAt, name: world.world ?? null,
                version: world.mcVersion ?? null, share: share && share.pid === row.pid && share.startedAt === world.startedAt
                    ? { state: share.state, address: share.address, page: share.page ?? null } : null };
            break;
        }
        const friendsState = friends ? friends.state() : { view: null, reachable: false };
        return { enabled: Boolean(friends), signedIn: accountSummary?.signedIn === true, ...friendsState,
            joined: friendWorldJoined(joinedNow, friendsState.view),
            // The friend's world this player's Aro is in as a guest, for the sidebar's Send Aro home.
            guest: guestConnector && guestAddress ? { address: guestAddress, nickname: guestNickname } : null,
            worlds: savedWorlds.worlds.map((world) => ({ ...world, open: world.id === open?.worldId })), open,
            friendLink: typeof accountSummary?.invite?.url === 'string' ? accountSummary.invite.url : null };
    }
    // The friend relay each game is on (Helper 0.17.0 joined-<pid>.json, src/core/friend-joined.js), read every few
    // seconds; a change sends the tab again so the window can bring this player's Aro along after a Direct Connection,
    // and a game that left the world Aro was brought into sends Aro home (guestLeaveStep).
    function scheduleJoinedWatch(delay = JOINED_WATCH_MS) {
        clearTimeout(joinedTimer);
        joinedTimer = setTimeout(async () => {
            if (disposed) return;
            const dir = sessionSource && typeof sessionSource.dir === 'string' ? sessionSource.dir : null;
            const next = await readJoined(dir).catch(() => []);
            const seen = JSON.stringify(next);
            if (seen !== joinedSeen) { joinedNow = next; joinedSeen = seen; emitFriendsTab(); }
            // This player left the friend's world Aro was brought into: Aro leaves too (owner 2026-11-16).
            guestStep = guestLeaveStep(guestConnector ? guestAddress : null, next, guestStep);
            if (guestStep.leave) {
                guestStep = null;
                console.info('Bring my Aro: the player left the friend’s world, so Aro leaves too');
                await stop().catch(() => {});
            }
            if (!disposed) scheduleJoinedWatch();
        }, delay);
        joinedTimer.unref?.();
    }
    function emitFriendsTab() {
        if (disposed || !friends) return;
        void getFriendsTab().then((state) => { if (!disposed) services.emit('friends-tab', state); }).catch(() => {});
    }
    // Games on this PC whose Helper can take a world control request (Helper 0.16.0): each running client with the agent
    // loaded or a session file, and its game folder. Smoke, test and e2e use the injected gameControl only.
    const gameFolders = new Map(); // pid@createdAt -> game folder
    let lastGameDir = null; // the folder of the last game seen with the Helper (where this player plays)
    let lastClientPids = []; // every Minecraft client the last look found, with the Helper or not
    async function helperGames() {
        if (gameControlOption?.games) return gameControlOption.games();
        if (mode.smoke || mode.test || mode.e2e) return [];
        let clients = [];
        try { clients = await listGameClients(); } catch { clients = []; }
        lastClientPids = clients.map((client) => client.pid);
        const games = [];
        for (const client of clients) {
            if (!client.hasAgent && !sessionSource?.hasSessionFor?.(client.pid)) continue;
            const key = `${client.pid}@${client.createdAt}`;
            if (!gameFolders.has(key)) {
                let dir = null;
                try { const proc = await readActiveGameProcess(client.pid); dir = proc?.source ? realGameDirectory(proc.source) : null; } catch { dir = null; }
                gameFolders.set(key, dir);
            }
            games.push({ pid: client.pid, gameDir: gameFolders.get(key) });
            if (gameFolders.get(key)) lastGameDir = gameFolders.get(key);
        }
        return games;
    }
    const askGame = (pid, request) => (gameControlOption?.request ?? requestWorldControl)({ dir: sessionSource.dir, pid, request });
    const sameFolder = (a, b) => typeof a === 'string' && typeof b === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    async function untilOpen(pid, folder, timeoutMs = 45000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && !disposed) {
            const tab = await getFriendsTab();
            if (tab.open?.pid === pid && (!folder || tab.worlds.some((world) => world.open && sameFolder(savedWorlds.folders.get(world.id), folder)))) return tab.open;
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return null;
    }
    // Invite friends on a world row (2.1, decision 18): the open world opens to friends through the relay; another world
    // is opened in its game first (save and quit of the open one after the player's yes, code 'confirm'); with no game
    // that can do it, the player is asked to open it.
    async function openWorldToFriends(worldId, { confirm = false } = {}) {
        const tab = await getFriendsTab();
        const row = tab.worlds.find((world) => world.id === worldId) ?? null;
        if (row?.open || (!row && worldId === 'open' && tab.open)) {
            if (tab.open.share?.state === 'live' || tab.open.share?.state === 'starting') return { ok: true };
            return startRelayShare({ pid: tab.open.pid, startedAt: tab.open.startedAt });
        }
        const folder = row ? savedWorlds.folders.get(row.id) : null;
        const askToOpen = { ok: false, code: 'not-open', error: row ? `Open ${row.name} in Minecraft first.` : 'Open a world in Minecraft first.' };
        if (!folder || !sessionSource || typeof sessionSource.dir !== 'string') return askToOpen;
        const gameDir = path.dirname(path.dirname(folder));
        const game = (await helperGames()).find((entry) => sameFolder(entry.gameDir, gameDir));
        if (!game) return askToOpen;
        if (tab.open?.pid === game.pid && !confirm) {
            const leaving = tab.worlds.find((world) => world.open)?.name ?? tab.open.name ?? 'this world';
            const joined = (tab.view?.friends ?? []).length > 0;
            return { ok: false, code: 'confirm', error: `Leave ${leaving} and open ${row.name}?`, detail: joined ? 'Friends in it leave too.' : '' };
        }
        const asked = await askGame(game.pid, { action: 'open', world: path.basename(folder) });
        if (!asked.ok) return asked.code === 'no-answer' ? askToOpen : { ok: false, code: asked.code, error: `Couldn’t open ${row.name}.` };
        const opened = await untilOpen(game.pid, folder);
        if (!opened) return { ok: false, code: 'not-open', error: `${row.name} didn’t open. Try again.` };
        return startRelayShare({ pid: opened.pid, startedAt: opened.startedAt });
    }
    // Join a friend's world (2.5): a running game with the Helper joins it now. Otherwise the world goes first in this
    // player's Multiplayer list (servers.dat of the folder they play in) and the answer is code 'listed'; when that
    // folder is the official launcher's, the launcher opens too (launcher: 'store' or 'legacy'). On a version whose
    // game takes join requests (1.20.5 and later), the app then waits for the game the player starts and has it join
    // (waiting: true), so the player only presses Play; else they pick the world in Multiplayer. A running game with a
    // world open that cannot leave it (before 1.21.9) answers in_world: the app waits for that game to be back at the
    // menu (inWorld: true). With no list either, the window copies the address (code 'no-game').
    async function joinFriendWorld(address) {
        stopFriendJoinWait();
        const byRequest = joinsByRequest(friendWorldOf(address));
        const games = sessionSource && typeof sessionSource.dir === 'string' && byRequest ? await helperGames() : [];
        let inWorld = false;
        if (games.length) {
            const asked = await askGame(games[0].pid, { action: 'join', address });
            if (asked.ok) return { ok: true };
            inWorld = asked.code === 'in_world';
            if (asked.code !== 'no-answer' && !inWorld) return { ok: false, code: asked.code, error: 'Couldn’t join. Try again.' };
        }
        const listed = listFriendServer(address);
        if (!listed.ok) return { ok: false, code: 'no-game' };
        if (inWorld) {
            const waiting = waitForGameToJoin(address, []);
            return { ok: true, code: 'listed', name: listed.name, inWorld: true, ...(waiting ? { waiting: true } : {}) };
        }
        const launcher = listed.official === true ? openOfficialLauncher() : null;
        const waiting = byRequest && waitForGameToJoin(address, [...games.map((game) => game.pid), ...lastClientPids]);
        return { ok: true, code: 'listed', name: listed.name, ...(launcher ? { launcher } : {}), ...(waiting ? { waiting: true } : {}) };
    }
    // Join that waits for the game (2.5): within FRIEND_JOIN_WAIT_MS, the first game with the Helper that is not one of
    // `running` (the games at the click, so the one the player starts with Play; none after in_world) is asked to join
    // the friend's world. A game still loading keeps the request unanswered until it has loaded and one in a world it
    // cannot leave answers in_world (Helper world control), so both are asked again; a failed one a few times. Another
    // Join or the app closing ends the wait; the Multiplayer entry stays either way.
    const FRIEND_JOIN_WAIT_MS = friendJoinOption?.waitMs ?? 10 * 60 * 1000;
    const FRIEND_JOIN_POLL_MS = friendJoinOption?.pollMs ?? 5000;
    const FRIEND_JOIN_FAILED_TRIES = 5;
    let friendJoinWait = null;
    function stopFriendJoinWait() {
        if (!friendJoinWait) return;
        friendJoinWait.stopped = true;
        clearTimeout(friendJoinWait.timer);
        friendJoinWait = null;
    }
    function waitForGameToJoin(address, running) {
        if (disposed || !sessionSource || typeof sessionSource.dir !== 'string') return false;
        const wait = { until: Date.now() + FRIEND_JOIN_WAIT_MS, running: new Set(running), timer: null, stopped: false, failed: 0 };
        friendJoinWait = wait;
        const end = (line) => {
            console.log(`friend join: ${line}`);
            if (friendJoinWait === wait) stopFriendJoinWait();
        };
        const later = () => { if (!wait.stopped) wait.timer = setTimeout(() => { void look(); }, FRIEND_JOIN_POLL_MS); };
        async function look() {
            wait.timer = null;
            if (wait.stopped || disposed) return;
            if (Date.now() > wait.until) { end('no game started in time'); return; }
            const game = (await helperGames().catch(() => [])).find((entry) => !wait.running.has(entry.pid));
            if (wait.stopped || disposed) return;
            if (!game) { later(); return; }
            const asked = await askGame(game.pid, { action: 'join', address }).catch(() => ({ ok: false, code: 'io-error' }));
            if (wait.stopped || disposed) return;
            if (asked.ok) { end('the game the player started is joining'); return; }
            if (['no-answer', 'in_world'].includes(asked.code) || (asked.code === 'failed' && ++wait.failed < FRIEND_JOIN_FAILED_TRIES)) { later(); return; }
            end(`the game the player started did not join (${asked.code})`);
        }
        later();
        return true;
    }
    function openOfficialLauncher() {
        if (typeof openLauncherOption === 'function') { try { return openLauncherOption() ?? null; } catch { return null; } }
        if (openLauncherOption === null || mode.smoke || mode.test || mode.e2e) return null;
        return openLauncher({ env });
    }
    // The friend entry or incoming invite that shares this address: { nickname, version, protocol } (any may be missing).
    function friendWorldOf(address) {
        const view = friends?.state().view;
        const friend = view?.friends.find((entry) => entry.sharing?.address === address);
        if (friend) return { nickname: friend.nickname, version: friend.sharing.version, protocol: friend.sharing.protocol };
        const invite = view?.invites?.incoming.find((entry) => entry.address === address);
        return invite ? { nickname: invite.nickname, version: invite.version, protocol: null } : null;
    }
    function friendServerName(address) {
        const nickname = friendWorldOf(address)?.nickname;
        return nickname ? `${nickname}’s world` : 'Friend’s world';
    }
    // The folder this player plays in: the last game seen with the Helper, else the newest saved world's game folder,
    // else the official launcher's.
    function friendServerDir() {
        if (lastGameDir) return lastGameDir;
        const newest = [...savedWorlds.worlds].sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0))[0];
        const folder = newest ? savedWorlds.folders.get(newest.id) : null;
        if (folder) return path.dirname(path.dirname(folder));
        return env.APPDATA ? path.join(env.APPDATA, '.minecraft') : null;
    }
    function listFriendServer(address) {
        const name = friendServerName(address);
        if (typeof serverListOption === 'function') return { ...serverListOption({ name, address }), name };
        if (serverListOption === null || mode.smoke || mode.test || mode.e2e) return { ok: false, code: 'off' };
        const gameDir = friendServerDir();
        return { ...addToServerList({ gameDir, name, address }), name, official: officialGameDirs({ env }).some((dir) => sameFolder(dir, gameDir)) };
    }
    // Bring my Aro (2.6): this player's Aro enters the friend's shared world through the relay as aro2, aro3, ...
    // (the Aro server's guest proof), joining a loopback port here as if the world were local. Its memories of that
    // world stay on this account, keyed by the friend's fixed address.
    async function bringAro(ref) {
        if (!friends) return { ok: false, error: FRIEND_MESSAGES.unavailable };
        const friend = friends.state().view?.friends.find((entry) => entry.ref === ref) ?? null;
        if (!friend?.sharing) return { ok: false, error: FRIEND_MESSAGES.world_closed };
        const { address, version, protocol } = friend.sharing;
        if (!version || !protocol || findMinecraftVersion(version, protocol) === null) {
            return { ok: false, error: `Aro doesn’t support Java ${version || 'this version'} yet.` };
        }
        if (!adultOk) return { ok: false, error: AGE_MESSAGES.required };
        if (BUSY_STATES.has(session.state)) return { ok: false, error: 'Aro is already running. Stop it first.' };
        if (inviting) return { ok: false, error: 'Aro is already starting. Please wait.' };
        if (disposed) return { ok: false, error: 'The app is closing.' };
        inviting = true;
        const abort = new AbortController();
        inviteAbort = abort;
        inviteGeneration += 1;
        const generation = inviteGeneration;
        const cancelled = () => disposed || generation !== inviteGeneration;
        try {
            routeInfo = null;
            lastHostGuard = null;
            const gateway = ensureGatewayClient();
            if (!gateway.client || !gateway.baseUrl) return { ok: false, error: GATEWAY_NOTICES['not-configured'] };
            services.emit('invite-progress', { phase: 'connecting' });
            let access = await gateway.client.ensureToken({ signal: abort.signal });
            if (cancelled()) return { ok: false, error: 'The invitation was cancelled.' };
            if (!access?.ok) return { ok: false, error: gatewayReasonMessage(access?.reason) };
            let credentials = { baseUrl: gateway.baseUrl, token: access.token }, companion, renewed = false;
            if (accountClient) {
                let account = await accountClient.checkAccess(access.token);
                if (account.authRejected) {
                    renewed = true;
                    access = await gateway.client.renewAfterRejection({ signal: abort.signal });
                    if (!access?.ok) return { ok: false, error: gatewayReasonMessage(access?.reason) };
                    credentials = { baseUrl: gateway.baseUrl, token: access.token };
                    account = await accountClient.checkAccess(access.token);
                }
                if (cancelled()) return { ok: false, error: 'The invitation was cancelled.' };
                if (!account.ok) return account;
                await applyAccount(account.account);
                if (account.account.enabled && !account.account.signedIn) return { ok: false, error: 'Sign in to your Aro account before inviting.' };
                if (account.account.enabled && !account.account.allowed) return accountRefusal(account.account);
            }
            try { companion = await session.describe(credentials, { signal: abort.signal }); }
            catch (error) {
                if (cancelled()) return { ok: false, error: 'The invitation was cancelled.' };
                if (error?.status !== 401 || renewed) throw error;
                access = await gateway.client.renewAfterRejection({ signal: abort.signal });
                if (!access?.ok) return { ok: false, error: gatewayReasonMessage(access?.reason) };
                credentials = { baseUrl: gateway.baseUrl, token: access.token };
                companion = await session.describe(credentials, { signal: abort.signal });
            }
            if (cancelled()) return { ok: false, error: 'The invitation was cancelled.' };
            if (!findMinecraftVersion(version, protocol, companion.versions)) {
                return { ok: false, error: `Aro doesn’t support Java ${version} yet. Update the app, or open a world on a supported version.` };
            }
            const first = await friends.guestProof(ref);
            if (cancelled()) return { ok: false, error: 'The invitation was cancelled.' };
            if (!first.ok) return first;
            // The first proof is used at once; a later reconnect asks the server again.
            let primed = first;
            const connector = createGuestConnector({ status: { version, protocol }, getProof: async () => {
                if (primed) { const proof = primed; primed = null; return proof; }
                const next = await friends.guestProof(ref);
                return next.ok ? next : null;
            } });
            // Why the relay turned Aro away, for the answer when the join fails. A connector error is logged, never thrown.
            let refusal = null;
            connector.events.on('refused', ({ reason } = {}) => { refusal = typeof reason === 'string' ? reason : null; });
            connector.events.on('error', (error) => { console.warn(`Bring my Aro: the friend relay connector failed (${error?.code ?? 'error'})`); });
            const { port } = await connector.start();
            await stopGuest();
            guestConnector = connector;
            guestAddress = address;
            guestNickname = typeof friend.nickname === 'string' ? friend.nickname : null;
            routeInfo = { route: 'native', protocol, cloud: true };
            services.emit('invite-progress', { phase: 'joining' });
            const worldName = friend.nickname ? `${friend.nickname}’s world` : 'A friend’s world';
            const started = await session.start({ ...credentials, measureResponse: shareUsage, checkReconnectWorld: () => connector.canReconnect() ? 'open' : 'closed',
                world: { host: '127.0.0.1', port, protocol, gameVersion: version,
                name: worldName, keyName: `friend:${address.split('.')[0]}`, username: first.name } });
            if (!started?.ok) await stopGuest();
            // Who is who in the friend's world (multiplayer roles): the host is the world owner and the other Aros there are
            // other people's, as for the host's own Aro (sendWorldRoles). The host's name goes only as its hash.
            else { sendGuestRoles(friend.sharing, first.name); emitFriendsTab(); }
            const answer = guestJoinAnswer(started, refusal);
            return !answer?.ok && answer?.limit ? limitRefusal(answer.limit) : answer;
        } catch (err) {
            await stopGuest();
            if (abort.signal.aborted) return { ok: false, error: 'The invitation was cancelled.' };
            return { ok: false, error: messageOf(err) };
        } finally {
            if (inviteAbort === abort) inviteAbort = null;
            inviting = false;
        }
    }

    function sendGuestRoles(sharing, ownName) {
        const roles = guestWorldRoles(sharing, ownName);
        if (roles && typeof session.setWorldRoles === 'function') session.setWorldRoles(roles);
    }

    // What the player may share, or stop sharing: exactly the session the window shows for that pid (the same
    // startedAt). Start takes a refusal for e4mc alone, or a shared world whose sharing stopped (Share again).
    function shownShareTarget(target) {
        const shown = typeof sessionSource?.shownSession === 'function' ? sessionSource.shownSession(target?.pid) : null;
        return shown && shown.startedAt === target.startedAt ? shown : null;
    }

    async function startFriendShare(target) {
        if (target?.via === RELAY_VIA) return startRelayShare(target);
        if (!friendShare || !sessionSource || disposed) return { ok: false, error: FRIEND_SHARE_MESSAGES.unavailable };
        const shown = shownShareTarget(target);
        const shareable = shown && (shown.state === 'refused'
            ? shown.reason === 'tunnel-mod' && shown.mods.length === 1 && shown.mods[0] === 'e4mc'
            : shown.state === 'published' && Boolean(shown.share));
        if (!shareable) return { ok: false, error: FRIEND_SHARE_MESSAGES.changed };
        try {
            await friendShare.start(shown.pid, shown.startedAt);
        } catch (err) {
            console.warn(`Writing the friend share consent failed: ${err?.code ?? messageOf(err)}`);
            return { ok: false, error: FRIEND_SHARE_MESSAGES.startFailed };
        }
        syncFriendShare();
        return { ok: true };
    }

    async function stopFriendShare(target) {
        if (target?.via === RELAY_VIA) return stopRelayShare(target);
        if (!friendShare || !sessionSource || disposed) return { ok: false, error: FRIEND_SHARE_MESSAGES.unavailable };
        const shown = shownShareTarget(target);
        if (!shown) return { ok: false, error: FRIEND_SHARE_MESSAGES.changed };
        try {
            await friendShare.stop(shown.pid, shown.startedAt);
        } catch (err) {
            console.warn(`Removing the friend share consent failed: ${err?.code ?? messageOf(err)}`);
            return { ok: false, error: FRIEND_SHARE_MESSAGES.stopFailed };
        }
        syncFriendShare();
        return { ok: true };
    }

    function setHelperState(state, detail) {
        const next = { ...helperState, ...helperInfo, state, detail };
        if (next.state === helperState.state && next.detail === helperState.detail
            && next.jarPath === helperState.jarPath && next.sessionsDir === helperState.sessionsDir) {
            return;
        }
        helperState = next;
        if (state !== 'checking' && !helperStatesSeen.has(state)) {
            helperStatesSeen.add(state);
            usage.track('helper_ready', { result: state });
        }
        if (!disposed) {
            services.emit('helper-state', getHelperState());
        }
    }

    function joinFailureKey(world, source = world.source) {
        return source === 'session' && typeof world.gameId === 'string' ? `game:${world.gameId}` : `world:${world.id}`;
    }

    function rowOf(world, source) {
        const info = versions.get(world.id);
        const row = {
            id: world.id,
            host: world.host,
            port: world.port,
            motd: world.motd,
            version: info ? info.version : null,
            versionStatus: info ? info.versionStatus : 'pending',
            source,
            ...(world.nemesisSpawn ? { nemesisSpawn: true } : {})
        };
        row.playSupport = worldPlaySupport(row);
        const failure = joinFailures.get(joinFailureKey(world, source));
        if (failure) row.joinFailure = { ...failure };
        return row;
    }

    function lanHas(id) {
        return discovery.list().some((entry) => entry.id === id);
    }

    // Session worlds first, then LAN adverts, then the world added by its port. One row per id:
    // the earlier source wins.
    function listWorlds() {
        const rows = Array.from(sessionWorlds.values()).map((world) => rowOf(world, 'session'));
        for (const world of discovery.list()) {
            if (!sessionWorlds.has(world.id)) {
                rows.push(rowOf(world, 'lan'));
            }
        }
        for (const world of manualSource.list()) {
            if (!sessionWorlds.has(world.id) && !lanHas(world.id)) {
                rows.push(rowOf(world, 'manual'));
            }
        }
        return rows;
    }

    function emitWorlds() {
        if (!disposed) {
            // A world that left the list may come back as another game on the same port: forget its reason.
            for (const key of joinFailures.keys()) {
                if (key.startsWith('world:') && !sessionWorlds.has(key.slice(6)) && !lanHas(key.slice(6)) && !manualSource.has(key.slice(6))) {
                    joinFailures.delete(key);
                }
            }
            const rows = listWorlds();
            // A world found and read, once per world and run (usage events): where it came from and its version.
            for (const row of rows) {
                if (row.version && !worldsSeen.has(row.id)) {
                    worldsSeen.add(row.id);
                    // A Helper world also says which Helper and mod loader its game runs (vanilla without one), so a
                    // player whose Aro misses items can be told apart from an old Helper or an untested loader (#591).
                    const helped = row.source === 'session' ? sessionWorlds.get(row.id) : null;
                    usage.track('world_found', { source: row.source, version: row.version.name,
                        ...(helped ? { loader: modLoaderOf(helped.loader) ?? 'vanilla', ...(helped.agentVersion ? { helper: helped.agentVersion } : {}) } : {}) });
                    // A world without the Helper: why its game has none (#591), as codes and counts.
                    if (row.source !== 'session' && helperSetup) usage.track('helper_missing', helperAttacher ? helperAttacher.whyMissing() : { reason: 'attach-off' });
                }
            }
            services.emit('worlds-changed', rows);
            warmCompanion(rows.length > 0);
        }
    }

    // Status pings are capped: a LAN full of adverts must not open a burst of sockets.
    // Worlds wait in pingQueue; inFlight holds the host:port keys being pinged now.
    const pingQueue = [];
    const inFlight = new Set();

    function pingKey(world) {
        return `${world.host}:${world.port}`;
    }

    // One status ping. Never rejects; a failure becomes a 'failed' entry. modLoader is the loader the
    // status names (NeoForge, Forge); it only explains a failed join, never refuses one.
    function readVersion(world) {
        return Promise.resolve()
            .then(() => ping({ host: world.host, port: world.port, timeoutMs: PING_TIMEOUT_MS }))
            .then(
                (result) => ({
                    versionStatus: 'ok',
                    version: { name: result.versionName, protocol: result.protocol },
                    ...(modLoaderOf(result.modLoader) ? { modLoader: modLoaderOf(result.modLoader) } : {})
                }),
                (err) => {
                    // Codes only (ETIMEDOUT, EBADRESPONSE, ...): a big modpack's world can answer slowly or oddly.
                    services.emit('log-line', `[version-read] failed code=${typeof err?.code === 'string' && /^[A-Z_]{1,32}$/.test(err.code) ? err.code : 'other'}`);
                    return { versionStatus: 'failed', version: null };
                }
            );
    }

    // The world may have expired, or services been disposed, while the ping was running.
    function storeVersion(world, info) {
        if (!disposed && versions.has(world.id)) {
            versions.set(world.id, info);
            emitWorlds();
        }
    }

    function runPing(world, key) {
        inFlight.add(key);
        readVersion(world).then((info) => {
            inFlight.delete(key);
            try {
                storeVersion(world, info);
            } catch (err) {
                // A throwing listener must not stall the queue or become an unhandled rejection.
                console.warn(`A worlds-changed listener failed: ${messageOf(err)}`);
            } finally {
                pumpPings();
            }
        });
    }

    function pumpPings() {
        let index = 0;
        while (!disposed && inFlight.size < MAX_CONCURRENT_PINGS && index < pingQueue.length) {
            const world = pingQueue[index];
            const key = pingKey(world);
            if (inFlight.has(key)) {
                // Same host:port is still being pinged; keep this entry queued.
                index += 1;
                continue;
            }
            pingQueue.splice(index, 1);
            runPing(world, key);
        }
    }

    function dropQueuedPings(worldId) {
        for (let i = pingQueue.length - 1; i >= 0; i -= 1) {
            if (pingQueue[i].id === worldId) {
                pingQueue.splice(i, 1);
            }
        }
    }

    function checkVersion(world) {
        versions.set(world.id, { versionStatus: 'pending', version: null });
        dropQueuedPings(world.id);
        pingQueue.push({ id: world.id, host: world.host, port: world.port });
        pumpPings();
    }

    discovery.on('world-added', (world) => {
        if (sessionWorlds.has(world.id) || manualSource.has(world.id)) {
            // The session or manual world with this id already has its version info.
            emitWorlds();
            return;
        }
        if (mode.smoke) {
            versions.set(world.id, { versionStatus: 'skipped', version: null });
        } else {
            checkVersion(world);
        }
        emitWorlds();
    });
    discovery.on('world-updated', emitWorlds);
    discovery.on('world-expired', (world) => {
        // A session or manual world with the same id still owns the version info.
        if (!sessionWorlds.has(world.id) && !manualSource.has(world.id)) {
            versions.delete(world.id);
            dropQueuedPings(world.id);
        }
        emitWorlds();
    });
    discovery.on('error', (err) => {
        services.emit('notice', {
            level: 'warn',
            message: `LAN discovery problem: ${messageOf(err)}`
        });
    });

    function startDiscovery() {
        if (!discoveryRunning && !disposed) {
            discoveryRunning = true;
            discovery.start();
        }
    }

    // LanDiscovery.stop clears its worlds without events, so the LAN-only version
    // data and queued pings are dropped here.
    function stopDiscovery() {
        if (!discoveryRunning) {
            return;
        }
        discoveryRunning = false;
        discovery.stop();
        for (const id of Array.from(versions.keys())) {
            if (!sessionWorlds.has(id) && !manualSource.has(id)) {
                versions.delete(id);
            }
        }
        for (let i = pingQueue.length - 1; i >= 0; i -= 1) {
            if (!sessionWorlds.has(pingQueue[i].id) && !manualSource.has(pingQueue[i].id)) {
                pingQueue.splice(i, 1);
            }
        }
    }

    // ---- Session worlds (Companion Helper) ----
    function storeSessionWorld(world) {
        sessionWorlds.set(world.id, world);
        attachFailed.delete(world.pid);
        if (attachFinding && attachFinding.pid === world.pid) {
            setAttachFinding(null);
        } else {
            publishAttachView();
        }
        const version = world.version;
        if (version && Number.isInteger(version.protocol)) {
            // The helper already knows the version; no ping needed.
            dropQueuedPings(world.id);
            versions.set(world.id, {
                versionStatus: 'ok',
                version: { name: version.name, protocol: version.protocol }
            });
        } else if (mode.smoke) {
            versions.set(world.id, { versionStatus: 'skipped', version: null });
        } else {
            checkVersion(world);
        }
    }

    function dropSessionWorld(id) {
        sessionWorlds.delete(id);
        // Keep the version info when a LAN or manual world with the same id exists.
        if (!lanHas(id) && !manualSource.has(id)) {
            versions.delete(id);
            dropQueuedPings(id);
        }
    }

    function helperProblem(err) {
        console.warn(`Aro Helper problem: ${messageOf(err)}`);
        services.emit('notice', { level: 'warn', message: HELPER_UNAVAILABLE_NOTICE });
    }

    function wireSessionSource(source) {
        source.on('world-added', (world) => {
            uncertainRatingWorlds.delete(world.id);
            storeSessionWorld(world);
            emitWorlds();
        });
        source.on('world-updated', (world, meta) => {
            uncertainRatingWorlds.delete(world.id);
            if (meta && typeof meta.previousId === 'string' && meta.previousId !== world.id) {
                uncertainRatingWorlds.delete(meta.previousId);
                dropSessionWorld(meta.previousId);
            }
            storeSessionWorld(world);
            emitWorlds();
        });
        source.on('world-expired', (world) => {
            let closed = world.reason === 'closed';
            if (!closed && world.reason === 'pid-missing') {
                try { closed = source.pidAlive?.(world.pid) === false; } catch { /* An unavailable probe does not prove game exit. */ }
            }
            if (closed) uncertainRatingWorlds.delete(world.id);
            else uncertainRatingWorlds.add(world.id);
            dropSessionWorld(world.id);
            emitWorlds();
        });
        source.on('refusals-changed', () => {
            setHelperRefusal(typeof source.refusals === 'function' ? source.refusals() : []);
        });
        if (friendShare) {
            // After every poll: a consent whose session file went away, closed or turned to another world is deleted.
            source.on('polled', () => {
                syncFriendShare();
                void friendShare.reconcile((pid) => (typeof source.heldSession === 'function' ? source.heldSession(pid) : null))
                    .then((changed) => { if (changed) syncFriendShare(); });
            });
        }
        source.on('error', (err) => {
            helperProblem(err);
        });
    }

    if (sessionSource) {
        wireSessionSource(sessionSource);
    }

    // ---- The world added by its "Open to LAN" port ----
    // The source pinged it before listing it, so no queued ping is needed. A session world with
    // the same id owns its version info; a LAN advert for it reads the same server.
    function storeManualWorld(world) {
        if (sessionWorlds.has(world.id)) {
            return;
        }
        dropQueuedPings(world.id);
        versions.set(world.id, {
            versionStatus: 'ok',
            version: { name: world.version.name, protocol: world.version.protocol }
        });
    }

    manualSource.on('world-added', (world) => {
        storeManualWorld(world);
        emitWorlds();
    });
    manualSource.on('world-updated', (world) => {
        storeManualWorld(world);
        emitWorlds();
    });
    manualSource.on('world-expired', (world) => {
        if (!sessionWorlds.has(world.id) && !lanHas(world.id)) {
            versions.delete(world.id);
            dropQueuedPings(world.id);
        }
        emitWorlds();
    });

    // Why a typed port listed no world, as the usage event setup_blocked, once per reason each run like the play
    // guide's own blocks (2026-11-24: accounts that never played typed a port 20 times and more, and nothing said why).
    const portBlocksSeen = new Set();
    function portBlocked(reason) {
        if (portBlocksSeen.has(reason)) return;
        portBlocksSeen.add(reason);
        usage.track('setup_blocked', { reason });
    }

    // Lists the world whose "Open to LAN" port the player typed. Only this PC is accepted and
    // nothing is pinged before the text parses. Resolves { ok: true, worldId, worlds } or { ok: false, error }.
    async function addManualWorld(value) {
        if (disposed) {
            return { ok: false, error: 'The app is closing.' };
        }
        const parsed = parseManualPort(value);
        if (!parsed.ok) {
            portBlocked(parsed.reason === 'remote' ? 'port-remote' : 'port-invalid');
            return { ok: false, error: parsed.reason === 'remote' ? MANUAL_WORLD_MESSAGES.remote : MANUAL_WORLD_MESSAGES.invalid };
        }
        const result = await manualSource.add(parsed.port);
        if (disposed || result.reason === 'stopped') {
            return { ok: false, error: 'The app is closing.' };
        }
        if (!result.ok) {
            if (result.reason === 'busy') return { ok: false, error: MANUAL_WORLD_MESSAGES.busy };
            // Nothing answered as a Java world. Bedrock's own port, or a PC where only Bedrock runs, gets the reason.
            const bedrock = BEDROCK_PORTS.includes(parsed.port) || bedrockOnly;
            portBlocked(bedrock ? 'port-bedrock' : 'port-unreachable');
            return { ok: false, error: bedrock ? MANUAL_WORLD_MESSAGES.bedrock : MANUAL_WORLD_MESSAGES.unreachable(parsed.port) };
        }
        return { ok: true, worldId: result.world.id, worlds: listWorlds() };
    }

    // A cloud session that a limit ended carries its guidance: what happened and what to do next.
    function withGuidance(status) {
        const guidance = status?.limit ? describeLimit(status.limit, { account: accountSummary, ended: true }) : null;
        if (!guidance) return status;
        const rest = { ...status };
        delete rest.limit;
        return { ...rest, detail: guidance.detail, guidance };
    }

    session.on('state', (raw) => {
        if (session.state === 'in-game') aroJoined = true;
        const payload = withGuidance(raw);
        if (raw?.limit) void accountClient?.get().then(withAccount).catch(() => {});
        services.emit('status-changed', payload && typeof payload.detail === 'string'
            ? { ...payload, detail: redactSecrets(payload.detail) }
            : payload);
    });

    function getStatus() {
        const status = withGuidance(session.getStatus());
        return {
            state: status.state,
            pid: status.pid ?? null,
            detail: typeof status.detail === 'string' ? redactSecrets(status.detail) : status.detail,
            ...(status.guidance ? { guidance: status.guidance } : {}),
            ...(status.mode ? { mode: status.mode } : {}),
            ...(status.reconnecting === true ? { reconnecting: true } : {}),
            logs: status.logs.slice(-STATUS_LOG_LINES).map((line) => (typeof line === 'string' ? redactSecrets(line) : line))
        };
    }

    // A port or an advertised world name can be reused. Check the original Helper publication or
    // the original open save as well as a fresh status ping before the utility process rejoins.
    function worldReconnectCheck(world, identity, protocol) {
        const shown = world.source === 'session' ? sessionSource?.heldSession?.(world.pid) : null;
        if (!shown && (!identity || !findLocalWorld)) return null;
        const samePublication = () => {
            const current = sessionSource?.heldSession?.(world.pid);
            return current?.state === 'published' && current.startedAt === shown.startedAt;
        };
        return async ({ signal }) => {
            if (signal?.aborted || disposed || (shown && !samePublication())) return 'closed';
            const status = await ping({ host: world.host, port: world.port, timeoutMs: 1000 }).catch(() => null);
            if (!status) return 'retry';
            if (status.protocol !== protocol || signal?.aborted || disposed) return 'closed';
            if (shown) {
                // A ping timeout hides a world from the list without closing its Helper publication.
                // Once the game answers again, require the list's PID and listener checks before rejoining.
                await sessionSource.poll();
                if (signal?.aborted || disposed || !samePublication()) return 'closed';
                return sessionSource.list().some(entry => entry.gameId === world.gameId && entry.port === world.port) ? 'open' : 'retry';
            }
            const found = await findLocalWorld(world.port, { signal });
            if (signal?.aborted || disposed) return 'closed';
            if (!found.ok) return 'retry';
            return sameFolder(identity.gameDir, found.gameDir) && sameFolder(identity.folder, found.folder) ? 'open' : 'closed';
        };
    }

    // Every invite reads the version again. Resolves { versionName, protocol }, or null when the
    // version cannot be read.
    async function readWorldVersion(world) {
        const entry = await readVersion(world);
        try {
            storeVersion(world, entry);
        } catch (err) {
            console.warn(`A worlds-changed listener failed: ${messageOf(err)}`);
        }
        return entry.versionStatus === 'ok' && entry.version
            ? { versionName: entry.version.name, protocol: entry.version.protocol }
            : null;
    }

    // Polls the raw status until the host-name check is conclusive or the window ends.
    // The raw status stays in local scope: it is never stored or logged.
    async function runHostNameGuard(world, companionName, { signal } = {}) {
        const startedAt = hostGuardTimers.now();
        let polls = 0;
        let result;
        for (;;) {
            if (disposed || signal?.aborted) return { aborted: true };
            polls += 1;
            let status = null;
            try {
                status = await rawStatus({ host: world.host, port: world.port, timeoutMs: PING_TIMEOUT_MS });
            } catch {
                status = null;
            }
            if (disposed || signal?.aborted) {
                return { aborted: true };
            }
            try {
                result = checkHostNameConflict(status, companionName);
            } catch {
                result = { kind: 'unknown', reason: 'no-status' };
            }
            // The status names nobody (Allow Server Listings off, or a modpack hides names): a Helper world's
            // session file carries the host's name hash, which decides instead. Never with no status at all.
            if (result.kind === 'unknown' && result.reason !== 'no-status' && world.source === 'session' && world.hostNameSha256) {
                result = checkHostNameHash(world.hostNameSha256,
                    createHash('sha256').update(companionName.toLowerCase(), 'utf8').digest('hex')) ?? result;
            }
            if (result.kind !== 'unknown') {
                break;
            }
            if (hostGuardTimers.now() - startedAt + HOST_GUARD_INTERVAL_MS > HOST_GUARD_WINDOW_MS) {
                break;
            }
            if (polls === 1) {
                services.emit('notice', { level: 'info', message: HOST_NAME_MESSAGES.checking });
            }
            await hostGuardTimers.sleep(HOST_GUARD_INTERVAL_MS);
            if (disposed || signal?.aborted) {
                return { aborted: true };
            }
        }
        let outcome;
        if (result.kind === 'clear') {
            outcome = 'clear';
        } else if (result.kind === 'conflict') {
            outcome = 'conflict';
        } else {
            outcome = hostGuardException && result.reason !== 'no-status'
                ? 'unknown-allowed-e2e-server'
                : 'unknown-refused';
        }
        return {
            outcome,
            reason: result.reason ?? null,
            polls,
            elapsedMs: Math.max(0, hostGuardTimers.now() - startedAt)
        };
    }

    // Stores the frozen diagnostic. Log-line: codes and numbers only (no name, path or status);
    // a clear outcome stays silent so existing log assertions stay stable.
    function recordHostGuard(outcome, reason, polls, elapsedMs) {
        lastHostGuard = Object.freeze({ outcome, reason, polls, elapsedMs });
        if (outcome !== 'clear') {
            services.emit('log-line', `[host-name-guard] outcome=${outcome} reason=${reason ?? 'none'} polls=${polls}`);
        }
    }

    async function recheckWorld(worldId) {
        if (!isValidWorldId(worldId)) return { ok: false, error: 'Invalid world.' };
        if (disposed || recheckingWorld || inviting || BUSY_STATES.has(session.state) || session.getStatus().pid) {
            return { ok: false, error: 'Finish the current operation before checking this world again.' };
        }
        const sessionWorld = sessionWorlds.get(worldId);
        const world = sessionWorld ?? discovery.list().find((entry) => entry.id === worldId) ?? manualSource.get(worldId);
        if (!world) return { ok: false, error: 'That world is no longer on the list.' };
        if (world.host !== '127.0.0.1') return { ok: false, error: worldPlaySupport(world).detail };
        const previousVersion = versions.get(worldId), generation = inviteGeneration;
        recheckingWorld = true;
        try {
            const next = await readVersion(world);
            if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The world check was cancelled.' };
            // A new Helper session, expired advert or manual world, or a newer poll owns its own version.
            if (sessionWorlds.get(worldId) !== sessionWorld || versions.get(worldId) !== previousVersion
                || (!sessionWorld && !lanHas(worldId) && !manualSource.has(worldId))) {
                return { ok: false, error: 'The world changed while checking. Choose the open world again.' };
            }
            storeVersion(world, next);
            return { ok: true, worlds: listWorlds() };
        } finally { recheckingWorld = false; }
    }

    // A limit refusal, worded with its next step for the player.
    function limitRefusal(limit) {
        const guidance = describeLimit(limit, { account: accountSummary });
        return guidance ? { ok: false, error: guidance.detail, limit: guidance } : { ok: false, error: 'Aro couldn’t accept the invitation. Try again later.' };
    }
    // A world Aro cannot join for a reason that repeats (join-failure.js): remember why for its game or world,
    // put the world's own words in the log (Connection help), and answer with the reason only, never "try again".
    function rememberJoinFailure(world, started) {
        const { code, title, detail, error, loader, said } = started.joinFailure;
        const key = joinFailureKey(world);
        joinFailures.delete(key);
        joinFailures.set(key, Object.freeze({ code, title, detail, error }));
        while (joinFailures.size > MAX_JOIN_FAILURES) joinFailures.delete(joinFailures.keys().next().value);
        services.emit('log-line', `[invite] join-failure=${code} loader=${loader ?? 'unknown'}${said ? ` said="${said}"` : ''}`);
        emitWorlds();
        return { ok: false, code, error, joinFailure: { code, title, detail, error } };
    }
    function forgetJoinFailure(world) {
        if (joinFailures.delete(joinFailureKey(world))) emitWorlds();
    }
    function accountRefusal(summary) {
        const used = summary.usage && summary.usage.includedSeconds > 0 && summary.usage.usedSeconds >= summary.usage.includedSeconds;
        return limitRefusal({ code: summary.status === 'active' && used ? 'account_usage_exhausted' : 'subscription_required', resetAt: null });
    }

    async function invite(worldId, mode = PLAY_MODES.NORMAL) {
        const nemesis = mode === PLAY_MODES.NEMESIS;
        if (recheckingWorld) return { ok: false, error: 'Wait for the world check to finish before inviting.' };
        if (!isValidWorldId(worldId)) {
            return { ok: false, error: 'Invalid world.' };
        }
        if (!adultOk) {
            return { ok: false, error: AGE_MESSAGES.required };
        }
        const sessionWorld = sessionWorlds.get(worldId);
        const lanWorld = sessionWorld ? null : discovery.list().find((entry) => entry.id === worldId);
        // A world added by its port is an "Open to LAN" world too; only its row source differs.
        const manualWorld = sessionWorld || lanWorld ? null : manualSource.get(worldId);
        const world = sessionWorld ? { ...sessionWorld, source: 'session' }
            : (lanWorld ? { ...lanWorld, source: 'lan' } : (manualWorld ? { ...manualWorld, source: 'manual' } : null));
        if (!world) {
            return { ok: false, error: 'That world is no longer on the list.' };
        }
        if (nemesis && (world.source !== 'session' || !world.nemesisSpawn)) {
            return { ok: false, error: 'Rival Mode needs a singleplayer world opened by a compatible Aro Helper.' };
        }
        if (BUSY_STATES.has(session.state)) {
            return { ok: false, error: 'Aro is already running. Stop it first.' };
        }
        if (inviting) {
            return { ok: false, error: 'Aro is already starting. Please wait.' };
        }
        if (disposed) {
            return { ok: false, error: 'The app is closing.' };
        }
        // Set before the first await so a second call cannot slip in.
        inviting = true;
        const abort = new AbortController();
        inviteAbort = abort;
        try {
            routeInfo = null;
            lastHostGuard = null;
            inviteGeneration += 1;
            const generation = inviteGeneration;
            if (world.source === 'session' && helperSetup) {
                // AC2: the helper jar must still match the lock before a session world is used.
                // A permission read that ran out of time on a busy PC is tried once more.
                let check = await helperSetup.verify();
                if (check?.busy === true && !abort.signal.aborted && !disposed) {
                    check = await helperSetup.verify();
                }
                if (!check || check.ok !== true) {
                    const detail = check && check.detail ? check.detail : 'unknown problem';
                    if (check && check.untrusted === true) {
                        onUntrustedInstall(`Aro Helper check failed: ${detail}`);
                    }
                    return { ok: false, error: `Aro Helper check failed: ${detail}` };
                }
                if (check.reinstalled) {
                    services.emit('notice', {
                        level: 'warn',
                        message: 'The Aro Helper file was changed and has been restored.'
                    });
                }
            }
            const decision = await readWorldVersion(world);
            if (disposed || generation !== inviteGeneration) {
                return { ok: false, error: 'The invitation was cancelled.' };
            }
            if (!decision) {
                return {
                    ok: false,
                    error: 'Could not read the version of this world. Make sure it is still open, then try again.'
                };
            }
            const support = worldPlaySupport({ ...world, versionStatus: 'ok', version: { name: decision.versionName, protocol: decision.protocol } });
            if (!support.available) return { ok: false, error: support.detail };
            if (disposed) {
                return { ok: false, error: 'The app is closing.' };
            }
            const gateway = ensureGatewayClient();
            if (!gateway.client || !gateway.baseUrl) return { ok: false, error: GATEWAY_NOTICES['not-configured'] };
            services.emit('invite-progress', { phase: 'connecting' });
            let access = await gateway.client.ensureToken({ signal: abort.signal });
            if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The invitation was cancelled.' };
            if (!access?.ok) return { ok: false, error: gatewayReasonMessage(access?.reason) };
            let credentials = { baseUrl: gateway.baseUrl, token: access.token }, companion, renewedForAccount = false;
            if (accountClient) {
                let account = await accountClient.checkAccess(access.token);
                if (account.authRejected) {
                    renewedForAccount = true;
                    access = await gateway.client.renewAfterRejection({ signal: abort.signal });
                    if (!access?.ok) return { ok: false, error: gatewayReasonMessage(access?.reason) };
                    credentials = { baseUrl: gateway.baseUrl, token: access.token };
                    account = await accountClient.checkAccess(access.token);
                }
                if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The invitation was cancelled.' };
                if (!account.ok) return account;
                await applyAccount(account.account);
                if (account.account.enabled && !account.account.signedIn) return { ok: false, error: 'Sign in to your Aro account before inviting.' };
                if (account.account.enabled && !account.account.allowed) return accountRefusal(account.account);
            }
            // Once per account, before the first invitation (the account keeps the answer).
            if (!backupOk) return { ok: false, code: 'backup-confirmation-required', error: BACKUP_MESSAGE };
            try { companion = await session.describe(credentials, { signal: abort.signal }); }
            catch (error) {
                if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The invitation was cancelled.' };
                // A locally unexpired token can have been invalidated on the server.
                // Renew once before creating a game session; never loop on a refusal.
                if (error?.status !== 401 || renewedForAccount) throw error;
                access = await gateway.client.renewAfterRejection({ signal: abort.signal });
                if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The invitation was cancelled.' };
                if (!access?.ok) return { ok: false, error: gatewayReasonMessage(access?.reason) };
                credentials = { baseUrl: gateway.baseUrl, token: access.token };
                companion = await session.describe(credentials, { signal: abort.signal });
            }
            if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The invitation was cancelled.' };
            // The service is the authority on what its companion joins; this app's table may be older or newer.
            if (!findMinecraftVersion(decision.versionName, decision.protocol, companion.versions)) {
                return { ok: false, error: `Aro doesn’t support Java ${decision.versionName || 'this version'} yet. Update the app, or open a world on a supported version.` };
            }
            // A name the game would not accept cannot be checked against the host: refuse it at once
            // instead of polling the world's status for the whole guard window.
            if (typeof companion.name !== 'string' || !PLAYER_NAME_PATTERN.test(companion.name)) return { ok: false, error: GATEWAY_NOTICES['bad-response'] };
            if (nemesis && companion.nemesis !== NEMESIS_MINECRAFT_NAME) {
                return { ok: false, error: 'Rival Mode is not available with this version of Aro.' };
            }
            const guard = await runHostNameGuard(world, nemesis ? companion.nemesis : companion.name, { signal: abort.signal });
            if (disposed || generation !== inviteGeneration || guard.aborted) return { ok: false, error: 'The invitation was cancelled.' };
            recordHostGuard(guard.outcome, guard.reason, guard.polls, guard.elapsedMs);
            if (guard.outcome === 'conflict') return { ok: false, error: HOST_NAME_MESSAGES.conflict };
            if (guard.outcome === 'unknown-refused') return { ok: false, error: hostGuardRefusal(guard.reason) };
            if (disposed || generation !== inviteGeneration || guard.aborted) return { ok: false, error: 'The invitation was cancelled.' };
            routeInfo = { route: 'native', protocol: decision.protocol, cloud: true };
            // The companion keys the world from its game folder and open save folder (an HMAC with the
            // account's secret; neither leaves this PC): a Helper world through its session file, a LAN or
            // port world through the game listening on its port. Without either it is keyed by its name.
            // The same read of the game process tells Aro's view where that game's client jar lies
            // (src/core/game-jar.js); without it the view tries the official launcher's folder only.
            let identity = null, gameJars = [], portGameDir = null;
            if (session.wantsWorldIdentity) {
                let found = { ok: false };
                if (world.source === 'session' && sessionSource) found = await sessionSource.identifyWorld(world.id, { signal: abort.signal });
                else if (world.source !== 'session' && findLocalWorld) found = await findLocalWorld(world.port, { signal: abort.signal });
                if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The invitation was cancelled.' };
                if (found.ok) identity = { gameDir: found.gameDir, folder: found.folder, levelName: found.levelName };
                else if (typeof found.gameDir === 'string') portGameDir = found.gameDir; // its save unknown, its game folder known
                gameJars = gameJarCandidates(found.gameJars, decision.versionName);
            }
            // A renamed Aro keeps its items in this save (owner decision 27, #530): an earlier name's player file is copied first. Nemesis Aro has its own name.
            if (identity && aroItems && !nemesis) {
                try {
                    await aroItems({ worldDir: path.join(identity.gameDir, 'saves', identity.folder), name: companion.name,
                        earlierNames: [DEFAULT_ARO_NAME, ...aroNamesBefore] });
                } catch { /* Aro starts this world without them */ }
            }
            const worldName = identity?.levelName || suggestLanWorldName(world.motd) || undefined;
            // Hints that only explain a failed join (join-failure.js), never refuse one: the loader the status
            // ping (fresh above) or the Helper named, and whether Aro already failed to join this game or world
            // as a modded one (a world that checks accounts or keeps a whitelist says nothing about mods).
            const loader = versions.get(world.id)?.modLoader ?? modLoaderOf(world.loader);
            const knownModded = isModdedJoinFailure(joinFailures.get(joinFailureKey(world))?.code);
            // A Helper bridge on a modded world asks the companion to prove it is Aro (aro:hello); the secret
            // goes to the companion process for this invitation only (docs/modpack-stage2-design.md 4.1).
            const hello = world.source === 'session' && world.bridge === 'ready' && sessionSource
                ? await sessionSource.helloSecret(world.id) : null;
            if (disposed || generation !== inviteGeneration) return { ok: false, error: 'The invitation was cancelled.' };
            services.emit('invite-progress', { phase: 'joining' });
            // What a problem report says of this game, should Aro fail in it (reportProblem).
            // The folder is found here when this invite knows it, else when a report is sent (problemGameDir).
            const inviteFolder = identity ? { gameDir: identity.gameDir, folder: 'world' } : portGameDir ? { gameDir: portGameDir, folder: 'game' }
                : world.source === 'session' && lastGameDir ? { gameDir: lastGameDir, folder: 'helper' } : { gameDir: null };
            problemContext = { key: joinFailureKey(world), ...inviteFolder,
                game: { version: decision.versionName, protocol: decision.protocol, loader: loader ?? (world.source === 'session' ? 'vanilla' : 'unknown'),
                    source: world.source, ...(world.bridge ? { bridge: world.bridge } : {}),
                    ...(sessionWorlds.get(world.id)?.agentVersion ? { helper: sessionWorlds.get(world.id).agentVersion } : {}) },
                keepNames: [nemesis ? companion.nemesis : companion.name] };
            if (nemesis && !identity) return { ok: false, error: 'Aro couldn’t identify this world’s save for Rival Mode.' };
            checksMs = invitePressedAt === null ? null : Math.max(0, Date.now() - invitePressedAt);
            const checkReconnectWorld = !nemesis ? worldReconnectCheck(world, identity, decision.protocol) : null;
            const started = await session.start({ ...credentials, measureResponse: shareUsage,
                ...(checkReconnectWorld ? { checkReconnectWorld } : {}),
                ...(nemesis ? { mode, prepareNemesis: () => sessionSource.prepareNemesis(world.id, { signal: abort.signal }) }
                    : { renameAro: renameAroInGame }), world: { host: world.host, port: world.port, protocol: decision.protocol,
                gameVersion: decision.versionName,
                ...(session.wantsWorldIdentity ? { identity, ...(worldName ? { name: worldName } : {}) } : {}),
                ...(gameJars.length ? { gameJars } : {}),
                ...(loader ? { loader } : {}), ...(knownModded ? { knownModded } : {}), ...(world.source !== 'session' ? { noHelper: true } : {}),
                ...(hello ? { hello } : {}) } });
            if (started?.ok) { forgetJoinFailure(world); startHostPlayers(world.port); rolesWorld = world; sendWorldRoles(); }
            else if (started?.joinFailure && !started.limit) return rememberJoinFailure(world, started);
            return !started?.ok && started?.limit ? limitRefusal(started.limit) : started;
        } catch (err) {
            if (abort.signal.aborted) return { ok: false, error: 'The invitation was cancelled.' };
            return { ok: false, error: messageOf(err) };
        } finally {
            if (inviteAbort === abort) inviteAbort = null;
            inviting = false;
        }
    }

    async function stop() {
        inviteGeneration += 1;
        inviteAbort?.abort();
        await session.stop({ graceMs: STOP_GRACE_MS });
        // A failed stop leaves the session in error with the companion process still alive; do not claim success then.
        const status = session.getStatus();
        if (status.pid) {
            return { ok: false, error: status.detail || 'Could not stop Aro.' };
        }
        if (status.state === 'error') return { ok: false, error: status.detail };
        return { ok: true };
    }

    async function dispose() {
        ratingStopping = true;
        resetPlayRating();
        // A last send of the usage events, briefly.
        await Promise.race([usage.dispose(), new Promise((resolve) => setTimeout(resolve, 3000).unref?.())]).catch(() => {});
        problemReporter?.dispose?.();
        conversation.dispose();
        schematics.dispose();
        accountClient?.dispose();
        updates?.removeListener('state', forwardUpdateState);
        disposed = true;
        stopFriendJoinWait();
        clearTimeout(joinedTimer);
        clearTimeout(helperRetryTimer);
        inviteGeneration += 1;
        inviteAbort?.abort();
        if (BUSY_STATES.has(session.state) || session.getStatus().pid) {
            try {
                await session.stop({ graceMs: STOP_GRACE_MS });
            } catch (err) {
                console.warn(`Stopping the companion failed: ${messageOf(err)}`);
            }
        }
        stopHostPlayers();
        clearTimeout(warmIdleTimer);
        await session.coolDown?.();
        discovery.stop();
        discoveryRunning = false;
        manualSource.stop();
        stopHelperAttacher();
        if (attachFinding?.timer) clearTimeout(attachFinding.timer);
        // The app quits: no consent outlives it (best effort; each failure is only logged).
        if (friendShare) await friendShare.dispose();
        if (relayShare) await relayShare.dispose();
        friends?.stop();
        await stopGuest();
        if (aroGuests) await aroGuests.dispose();
        if (sessionSource) {
            try {
                sessionSource.stop();
            } catch (err) {
                console.warn(`Stopping the helper session source failed: ${messageOf(err)}`);
            }
        }
        if (launcherSync) {
            try {
                launcherSync.stop();
            } catch (err) {
                console.warn(`Stopping the launcher sync failed: ${messageOf(err)}`);
            }
        }
        versions.clear();
        sessionWorlds.clear();
        pingQueue.length = 0;
    }

    function getSettings() {
        return { lanDiscovery: lanEnabled, adultConfirmed: adultOk, ageBand: adultOk ? ageBand : null, theme, backupConfirmed: backupOk, callName, shareUsage, improveAro,
            dataNoticeSeen: dataNoticeSeen || !signedIn(), buildsTourSeen, friendsTourSeen, invitePromptSeen, livePreview, playRatingDone, ...(accountReading ? { accountReading } : {}) };
    }

    const signedIn = () => accountClient !== null && accountSummary?.signedIn === true;
    function emitSettings() { services.emit('settings-changed', getSettings()); }

    // Saves a change to the signed-in account. Signed out, the change lives in memory for this run.
    async function saveToAccount(patch) {
        if (!signedIn()) return;
        const result = await accountClient.saveSettings(patch);
        if (!result?.ok) throw new Error(result?.error || 'Couldn’t save to your account.');
        applySettings(result.settings);
    }

    function applyLan(enabled, { emit = true } = {}) {
        if (lanEnabled === enabled) return;
        lanEnabled = enabled;
        if (started) {
            if (enabled) startDiscovery();
            else stopDiscovery();
        }
        if (emit) emitWorlds();
    }

    // The account's values win; a confirmation is never withdrawn on this PC by an older account answer.
    function applySettings(settings) {
        if (!settings) return;
        if (typeof adultConfirmedOption !== 'boolean' && !underAge && settings.adultConfirmed) {
            adultOk = true;
            ageBand = youngerBand(ageBand, settings.ageBand);
        }
        if (typeof backupConfirmedOption !== 'boolean') backupOk = settings.backupConfirmed;
        if (isThemePreference(settings.theme) && settings.theme !== theme) {
            theme = settings.theme;
            services.emit('theme-changed', theme);
        }
        if (typeof settings.lanDiscovery === 'boolean' && typeof lanDiscovery !== 'boolean') applyLan(settings.lanDiscovery);
        if (typeof settings.shareUsage === 'boolean') shareUsage = settings.shareUsage;
        if (typeof settings.improveAro === 'boolean') improveAro = settings.improveAro;
        if (typeof settings.dataNoticeSeen === 'boolean') dataNoticeSeen = settings.dataNoticeSeen;
        if (settings.buildsTourSeen === true) buildsTourSeen = true;
        if (settings.friendsTourSeen === true) friendsTourSeen = true;
        if (typeof settings.livePreview === 'boolean') livePreview = settings.livePreview;
        if (settings.invitePromptSeen === true) invitePromptSeen = true;
        if (settings.playRatingDone === true) playRatingDone = true;
        ratingSupported = settings.playRatingSupported === true;
        ratingDueSupported = settings.playRatingDueSupported === true;
        if (!ratingDueThisRun) ratingDueCarried = settings.playRatingDue === true;
        const namesBefore = JSON.stringify([aroName, aroNamesBefore]);
        if (settings.companionName !== undefined) aroName = normalizeCompanionName(settings.companionName) ?? null;
        if (Array.isArray(settings.companionNamesBefore)) aroNamesBefore = [...settings.companionNamesBefore];
        // A world shared now reserves the new names for the host's Aro at once (aro-guests.js).
        if (JSON.stringify([aroName, aroNamesBefore]) !== namesBefore) void aroGuests?.refresh();
        if (settings.aroPlayStyle !== undefined || settings.aroAbout !== undefined) {
            aroTexts = { playStyle: normalizeAroText(settings.aroPlayStyle) ?? null, about: normalizeAroText(settings.aroAbout) ?? null };
        }
        // The account's name, or none; a name this run chose while signed out waits for an account without one.
        if (!callNameUnsaved || normalizeCallName(settings.callName) !== null) {
            callName = normalizeCallName(settings.callName);
            callNameUnsaved = false;
        }
    }

    // Every account answer passes here. At sign-in, values the account does not have yet (this run's
    // age step answer, a theme or LAN choice) move to the account.
    async function applyAccount(summary) {
        if (!summary || typeof summary !== 'object') return;
        const wasSignedIn = accountSummary?.signedIn === true;
        if (accountSummary?.email !== summary.email || wasSignedIn !== (summary.signedIn === true)) {
            resetPlayRating(); aroJoined = false;
            // A relay share belongs to the account that got its ticket: another account or signing out ends it.
            if (accountSummary !== null) void relayShare?.clear('account changed');
        }
        accountSummary = summary;
        // The friends list and its presence beat follow the signed-in account.
        if (summary.signedIn === true) friends?.start(); else friends?.stop();
        const accountEpoch = ratingEpoch;
        if (summary.signedIn !== true || !summary.settings) {
            // Signed out: the world backup confirmation, the age and the name belonged to that account.
            if (wasSignedIn && typeof backupConfirmedOption !== 'boolean') backupOk = false;
            if (wasSignedIn && typeof adultConfirmedOption !== 'boolean') { adultOk = false; ageBand = null; }
            if (wasSignedIn && !callNameUnsaved) callName = null;
            emitSettings();
            return;
        }
        const remote = summary.settings, patch = {};
        if (adultOk && (!remote.adultConfirmed || youngerBand(ageBand, remote.ageBand) !== remote.ageBand)) {
            patch.adultConfirmed = true;
            patch.ageBand = ageBand;
        }
        if (remote.theme === null && theme !== DEFAULT_THEME) patch.theme = theme;
        if (remote.lanDiscovery === null && lanEnabled && typeof lanDiscovery !== 'boolean') patch.lanDiscovery = true;
        let settings = remote;
        if (Object.keys(patch).length > 0) {
            const result = await accountClient.saveSettings(patch).catch(() => null);
            if (result?.ok) settings = result.settings;
        }
        // A name chosen while signed out goes to an account without one in its own request, so a
        // service from before names still takes the rest.
        if (callNameUnsaved && callName !== null && normalizeCallName(settings.callName) === null) {
            const result = await accountClient.saveSettings({ callName }).catch(() => null);
            if (result?.ok) settings = result.settings;
        }
        if (accountEpoch !== ratingEpoch) return;
        applySettings(settings);
        emitSettings();
        void flushPlayRatings();
    }
    // Account answers that the renderer asked for also update the settings.
    async function withAccount(result) {
        // The Aro look reconciles with every account read and applies before the read returns.
        character.observeAccount(result);
        if (result?.ok && result.account) await applyAccount(result.account).catch(() => {});
        return result;
    }
    // Startup: the account's saved settings through the token an earlier run stored, if any.
    async function loadAccountSettings() {
        if (!accountClient) return;
        accountReading = true;
        try {
            const result = await accountClient.load();
            // Only an answer counts here; a failed startup read leaves the decision to the next read.
            if (result?.ok) character.observeAccount(result);
            if (result?.ok && result.account) await applyAccount(result.account);
        } finally {
            accountReading = false;
            emitSettings();
        }
    }

    async function setTheme(value) {
        if (!isThemePreference(value)) return { ok: false, error: 'Invalid appearance.' };
        if (disposed) return { ok: false, error: 'The app is closing.' };
        try { await saveToAccount({ theme: value }); }
        catch { return { ok: false, error: 'Couldn’t save appearance. Try again.' }; }
        if (theme !== value) {
            theme = value;
            services.emit('theme-changed', theme);
        }
        return { ok: true, settings: getSettings() };
    }

    // The age step. Idempotent. Its band is kept on the account once signed in; until then for this run.
    // An age under 16 is never sent anywhere and turns the confirmation off for the rest of this run.
    async function confirmAdult(age) {
        if (disposed) {
            return { ok: false, error: 'The app is closing.' };
        }
        if (!isValidAge(age)) return { ok: false, error: 'Enter your age.' };
        const band = underAge ? null : ageBandFor(age);
        if (band === null) {
            underAge = true;
            adultOk = false;
            ageBand = null;
            emitSettings();
            return { ok: false, code: 'under-age', error: AGE_MESSAGES.underAge };
        }
        adultOk = true;
        ageBand = youngerBand(ageBand, band);
        // The account copy is a convenience for the next start; this run already has the answer.
        await saveToAccount({ adultConfirmed: true, ageBand }).catch(() => {});
        return { ok: true, settings: getSettings() };
    }

    // The world backup warning, once per account (Terms section 5). Resolves { ok, settings }.
    async function confirmBackup() {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        if (accountClient && !signedIn()) return { ok: false, error: 'Sign in to your Aro account first.' };
        try { await saveToAccount({ backupConfirmed: true }); }
        catch { return { ok: false, error: 'Couldn’t save your choice. Try again.' }; }
        backupOk = true;
        usage.track('backup_confirmed');
        emitSettings();
        return { ok: true, settings: getSettings() };
    }

    // What Aro calls the player: kept on the account, or for this run while signed out; '' clears it.
    // The IPC handler has checked the value. Resolves { ok, settings } or { ok: false, error }.
    // The player's name for their Aro (owner decisions 24 and 26, docs/multiplayer-launch-plan.md 2.7), saved on the account
    // so the next game on every PC joins under it. A name the Helper saw as a world's host on this PC is a player's
    // name: Aro could not join that world.
    async function saveAroName(value) {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        const problem = companionNameProblem(value);
        if (problem) return { ok: false, code: problem, error: ARO_NAME_PROBLEMS[problem] };
        const hash = createHash('sha256').update(value.toLowerCase(), 'utf8').digest('hex');
        if (value.toLowerCase() !== DEFAULT_ARO_NAME && listWorlds().some((world) => world.hostNameSha256 === hash)) {
            return { ok: false, code: 'player', error: ARO_NAME_PROBLEMS.player };
        }
        if (!signedIn()) return { ok: false, error: 'Sign in to name Aro.' };
        try { await saveToAccount({ companionName: value }); }
        catch { return { ok: false, error: 'Couldn’t save the name. Try again.' }; }
        return { ok: true, name: aroName };
    }

    // A name the inviting player gave Aro in game chat (Aro's set_my_name, first meeting 2026-11-21): the Name field's own
    // checks and account save, so the next game joins under it and its items move as after a rename in the app. The open
    // windows hear of it (settings-changed), so the chat shows the new name at once. Answers the companion with
    // { ok, name } or { ok: false, code }; the code names the Name field's problem, or signed_out / save_failed.
    async function renameAroInGame(value) {
        if (typeof value !== 'string') return { ok: false, code: 'characters' };
        if (!signedIn()) return { ok: false, code: 'signed_out' };
        const result = await saveAroName(value);
        if (!result.ok) return { ok: false, code: typeof result.code === 'string' ? result.code : 'save_failed' };
        emitSettings();
        return { ok: true, name: result.name ?? null };
    }

    // What the player wrote about their own Aro (#530): { playStyle, about }, each a text, empty or null to clear it. Saved on
    // the account, so Aro plays that way from its next decision on every PC; signed out it cannot be saved.
    async function saveAroTexts(texts) {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        const playStyle = normalizeAroText(texts?.playStyle), about = normalizeAroText(texts?.about);
        if (playStyle === undefined || about === undefined) return { ok: false, error: 'Use at most 1,000 characters and no hidden characters.' };
        if (!signedIn()) return { ok: false, error: 'Sign in to save your Aro.' };
        try { await saveToAccount({ aroPlayStyle: playStyle, aroAbout: about }); }
        catch { return { ok: false, error: 'Couldn’t save. Try again.' }; }
        return { ok: true, playStyle: aroTexts.playStyle, about: aroTexts.about };
    }

    async function setCallName(value) {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        const name = value === '' ? null : normalizeCallName(value);
        if (name === null && value !== '') return { ok: false, error: 'Invalid name.' };
        const toAccount = signedIn();
        try { await saveToAccount({ callName: name }); }
        catch { return { ok: false, error: 'Couldn’t save the name. Try again.' }; }
        callName = name;
        callNameUnsaved = !toAccount && name !== null;
        emitSettings();
        return { ok: true, settings: getSettings() };
    }

    // "Improve Aro for everyone": saved on the account; for this run while signed out.
    async function setImproveAro(enabled) {
        if (typeof enabled !== 'boolean') return { ok: false, error: 'Invalid setting.' };
        if (disposed) return { ok: false, error: 'The app is closing.' };
        try { await saveToAccount({ improveAro: enabled }); }
        catch { return { ok: false, error: 'Couldn’t save the setting to your account. Try again.' }; }
        improveAro = enabled;
        emitSettings();
        return { ok: true, settings: getSettings() };
    }

    // The view card's live picture: saved on the account; for this run while signed out, or when a server cannot keep it
    // yet (saved false), so the player's choice always takes effect.
    async function setLivePreview(enabled) {
        if (typeof enabled !== 'boolean') return { ok: false, error: 'Invalid setting.' };
        if (disposed) return { ok: false, error: 'The app is closing.' };
        let saved = true;
        try { await saveToAccount({ livePreview: enabled }); } catch { saved = false; }
        livePreview = enabled;
        emitSettings();
        return { ok: true, saved, settings: getSettings() };
    }

    // The one-time notice of that switch, answered on the account with the switch's new value.
    async function answerDataNotice(enabled) {
        if (typeof enabled !== 'boolean') return { ok: false, error: 'Invalid setting.' };
        if (disposed) return { ok: false, error: 'The app is closing.' };
        try { await saveToAccount({ improveAro: enabled, dataNoticeSeen: true }); }
        catch { return { ok: false, error: 'Couldn’t save your choice. Try again.' }; }
        improveAro = enabled; dataNoticeSeen = true;
        emitSettings();
        return { ok: true, settings: getSettings() };
    }

    // The player finished or skipped the Builds tour. A server that cannot keep it yet still leaves it seen for this run.
    async function markBuildsTourSeen() {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        buildsTourSeen = true;
        let saved = true;
        try { await saveToAccount({ buildsTourSeen: true }); } catch { saved = false; }
        emitSettings();
        return { ok: true, saved, settings: getSettings() };
    }

    // The player finished or skipped the Friends tour; as with the Builds tour, an older server leaves it seen for this run.
    async function markFriendsTourSeen() {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        friendsTourSeen = true;
        let saved = true;
        try { await saveToAccount({ friendsTourSeen: true }); } catch { saved = false; }
        emitSettings();
        return { ok: true, saved, settings: getSettings() };
    }

    function resetPlayRating() {
        ratingEpoch += 1;
        clearTimeout(ratingTimer); ratingTimer = null;
        pendingRatings.clear(); answeredRatings.clear();
        playRatingDone = false; playRatingDismissals = 0; ratingSupported = false;
        ratingDueSupported = false; ratingDueCarried = false; ratingDueThisRun = false;
        // rating-window.js tells a quit from an account change (its rating_closed usage event).
        services.emit('rating-invalidated', ratingStopping ? 'app_quit' : 'account');
    }
    function validRatingContext(context) {
        return !ratingStopping && !disposed && context?.epoch === ratingEpoch
            && context.email === (accountSummary?.email ?? null);
    }
    // Whether the rating may show now, and how: 'world_closed' once the played world left the world list (the title
    // screen, or Minecraft closed) with no world that expired without proof the game closed; 'in_app' while the world
    // stays open but the player is in Aro's window (inApp, rating-window.js: Aro left, the daily limit or an error ended
    // the play, owner 2026-11-22); otherwise null, so it never shows over the game.
    function playRatingMoment({ inApp = false } = {}) {
        if (ratingStopping || disposed || playRatingDone || inviting || BUSY_STATES.has(session.state)) return null;
        if (accountClient && !(signedIn() && ratingSupported)) return null;
        if (listWorlds().length === 0 && uncertainRatingWorlds.size === 0) return 'world_closed';
        return inApp ? 'in_app' : null;
    }
    function canShowPlayRating(context, moment) {
        return validRatingContext(context) && playRatingMoment(moment) !== null;
    }
    async function preparePlayRating(moment) {
        const epoch = ratingEpoch;
        if (accountClient) {
            const result = await accountClient.get();
            if (epoch !== ratingEpoch || !result.ok || !result.account?.signedIn) return null;
            await applyAccount(result.account);
        }
        const context = { epoch: ratingEpoch, email: accountSummary?.email ?? null, eventId: randomUUID() };
        return canShowPlayRating(context, moment) ? context : null;
    }
    // Only RAM holds unanswered writes. The server deduplicates the window's event id after a lost response.
    // Closing the app before acknowledgement can cause another question on the next run (owner 2026-11-11), and so does
    // closing it before answering at all (the account's playRatingDue, owner 2026-11-22).
    function flushPlayRatings() {
        if (ratingFlight || ratingStopping || disposed || !ratingSupported || !pendingRatings.size) return ratingFlight;
        clearTimeout(ratingTimer); ratingTimer = null;
        ratingFlight = (async () => {
            for (const [id, entry] of pendingRatings) {
                const result = await accountClient.savePlayRating({ email: entry.email, eventId: id, action: entry.action });
                if (!validRatingContext(entry)) return;
                if (!result.ok) {
                    if (['not_found', 'account_changed', 'account_required', 'account_maintenance'].includes(result.code)) ratingSupported = false;
                    // A note the server cannot take never holds back the answers queued behind it.
                    if (result.code === 'invalid_request' && ['due', 'shown'].includes(entry.action)) { pendingRatings.delete(id); continue; }
                    return;
                }
                pendingRatings.delete(id);
                applySettings(result.settings);
                emitSettings();
            }
        })().catch(() => {}).finally(() => {
            ratingFlight = null;
            if (!ratingStopping && !disposed && ratingSupported && pendingRatings.size) {
                ratingTimer = setTimeout(() => { void flushPlayRatings(); }, 30000);
                ratingTimer.unref?.();
            }
        });
        return ratingFlight;
    }
    async function recordPlayRating(context, action) {
        if (!validRatingContext(context)) return { ok: false };
        if (answeredRatings.has(context.eventId)) return { ok: true, saved: !pendingRatings.has(context.eventId) };
        answeredRatings.add(context.eventId);
        if (action === 'rated') playRatingDone = true;
        else if (!pendingRatings.has(context.eventId)) {
            playRatingDismissals += 1;
            if (playRatingDismissals >= PLAY_RATING_DISMISSALS) playRatingDone = true;
        }
        if (signedIn() && ratingSupported) pendingRatings.set(context.eventId, { ...context, action });
        emitSettings();
        await flushPlayRatings();
        return { ok: true, saved: !pendingRatings.has(context.eventId), settings: getSettings() };
    }
    const markPlayRated = (context) => recordPlayRating(context, 'rated');
    const markPlayRatingDismissed = (context) => recordPlayRating(context, 'dismissed');
    // The account's note of an owed rating: 'due' when a play of 2+ minutes ended, 'shown' when a rating an earlier run
    // owed was asked (once). A rating or a dismissal clears it on the server. Only a server that reads it gets it.
    function noteRatingDue(action) {
        if (!accountClient || !signedIn() || !ratingSupported || !ratingDueSupported || playRatingDone) return;
        pendingRatings.set(randomUUID(), { epoch: ratingEpoch, email: accountSummary?.email ?? null, action });
        void flushPlayRatings();
    }
    function notePlayRatingDue() {
        ratingDueThisRun = true; ratingDueCarried = false;
        noteRatingDue('due');
    }
    function markPlayRatingShown() {
        ratingDueCarried = false;
        noteRatingDue('shown');
    }

    // The app showed "Had fun? Invite a friend". A server that cannot keep it yet still leaves it seen for this run.
    async function markInvitePromptSeen() {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        invitePromptSeen = true;
        let saved = true;
        try { await saveToAccount({ invitePromptSeen: true }); } catch { saved = false; }
        emitSettings();
        return { ok: true, saved, settings: getSettings() };
    }

    // Staging's account reset (owner request 2026-11-18): the account this app is signed in to goes back to a new one on
    // the server (account-client.js reset: Aro's memory, the app chat, the play log and what the player chose about Aro),
    // and this run's copies of it go too, so the window can start the first run again (renderer.js). The sign-in stays.
    // Aro playing from this PC refuses it; a session on another PC is stopped by the server, or refuses it. Without account
    // services (smoke) only this run's copies go. Resolves { ok, settings } or { ok: false, error }.
    async function resetAccount() {
        if (disposed) return { ok: false, error: 'The app is closing.' };
        if (inviting || BUSY_STATES.has(session.state)) return { ok: false, error: 'Stop Aro first, then reset.' };
        if (accountClient) {
            if (!signedIn()) return { ok: false, error: 'Sign in to reset your account.' };
            const result = await accountClient.reset(accountSummary.email);
            if (!result.ok) return { ok: false, error: result.error || 'Couldn’t reset the account. Try again.' };
        }
        resetPlayRating(); aroJoined = false;
        callName = null; callNameUnsaved = false; aroName = null; aroNamesBefore = []; aroTexts = { playStyle: null, about: null };
        buildsTourSeen = false; friendsTourSeen = false; invitePromptSeen = false; livePreview = true;
        if (typeof backupConfirmedOption !== 'boolean') backupOk = false;
        shareUsage = true; improveAro = true; dataNoticeSeen = true;
        // Before the next account read, or it would save this run's theme and LAN choice back to the account (applyAccount).
        if (theme !== DEFAULT_THEME) { theme = DEFAULT_THEME; services.emit('theme-changed', theme); }
        if (typeof lanDiscovery !== 'boolean') applyLan(false);
        character.reset();
        if (accountClient) await accountClient.get().then(withAccount).catch(() => {});
        emitSettings();
        return { ok: true, settings: getSettings() };
    }

    // Turns LAN discovery on or off at runtime. Resolves { ok, settings } or { ok: false, error }.
    async function setLanDiscovery(enabled) {
        if (typeof enabled !== 'boolean') {
            return { ok: false, error: 'Invalid setting.' };
        }
        if (disposed) {
            return { ok: false, error: 'The app is closing.' };
        }
        try {
            await saveToAccount({ lanDiscovery: enabled });
        } catch {
            // Keep the old value when it cannot be saved.
            return { ok: false, error: 'Couldn’t save the setting to your account. Try again.' };
        }
        applyLan(enabled, { emit: false });
        emitWorlds();
        return { ok: true, settings: getSettings() };
    }

    function startHelperAttacher() {
        if (!helperAttacher || disposed || untrustedInstall) {
            return;
        }
        try {
            helperAttacher.start();
        } catch (err) {
            console.warn(`Starting the Helper attach failed: ${messageOf(err)}`);
        }
    }

    function stopHelperAttacher() {
        if (!helperAttacher) {
            return;
        }
        try {
            helperAttacher.stop();
        } catch (err) {
            console.warn(`Stopping the Helper attach failed: ${messageOf(err)}`);
        }
    }

    function startSessionSource() {
        if (!sessionSource || disposed) {
            return;
        }
        try {
            sessionSource.start();
        } catch (err) {
            helperProblem(err);
        }
    }

    // Set once the helper install is refused as untrusted: the launcher states no longer touch the
    // helper state, which keeps the refusal message.
    let untrustedInstall = false;

    // The install folder or the jar is not the one this app made (a foreign owner, a broad write
    // right, a swapped jar). The launcher profiles must not keep pointing at it: the watch mode that
    // re-applies our token ends, and our token is removed from every profile (deferred while the
    // launcher runs, with a backup). Production only: with no launcher sync (test, e2e and smoke
    // modes) there is nothing to remove.
    function onUntrustedInstall(detail) {
        const first = !untrustedInstall;
        untrustedInstall = true;
        stopHelperAttacher();
        if (disposed) {
            return;
        }
        if (detail) {
            setHelperState('blocked', String(detail));
        }
        if (launcherSync && typeof launcherSync.requestRemoval === 'function') {
            try {
                launcherSync.requestRemoval();
            } catch (err) {
                console.warn(`Removing Companion Helper from the launcher failed: ${messageOf(err)}`);
            }
            if (first) {
                services.emit('notice', {
                    level: 'warn',
                    message: 'The Aro Helper folder is not trusted, so Aro Helper is being removed from the launcher profiles.'
                });
            }
        }
    }

    function onLauncherState(payload) {
        const launcherState = payload && payload.state;
        if (disposed || untrustedInstall || helperState.state === 'disabled') {
            return;
        }
        if (launcherState === 'waiting-for-launcher') {
            setHelperState('waiting-for-launcher', HELPER_DETAIL_WAITING);
        } else if (launcherState === 'applied') {
            setHelperState('ready', HELPER_DETAIL_READY);
        } else if (launcherState === 'error') {
            if (lastSyncCode === 'missing') setHelperState('no-launcher', HELPER_DETAIL_NO_PROFILES);
            else setHelperState('error', payload.detail || 'Could not update the launcher profile.');
        }
    }

    if (launcherSync) {
        launcherSync.on('state', onLauncherState);
    }

    // Installs the helper, then starts the session source and the launcher sync. Never rejects.
    let helperRetryTimer = null;
    async function runHelperSetup(attempt = 0) {
        let result;
        try {
            result = await helperSetup.run();
        } catch (err) {
            result = { ok: false, state: 'error', detail: `Helper setup failed: ${messageOf(err)}` };
        }
        if (disposed) {
            return;
        }
        if (result?.busy === true && attempt < HELPER_BUSY_RETRIES) {
            // Still "checking": the play guide keeps saying the one-time setup is in progress.
            helperRetryTimer = setTimeout(() => {
                helperRetryTimer = null;
                if (!disposed) runHelperSetup(attempt + 1).catch((err) => console.warn(`Companion Helper setup failed: ${messageOf(err)}`));
            }, helperBusyRetryMs);
            helperRetryTimer.unref?.();
            return;
        }
        if (!result || result.ok !== true) {
            const state = result && HELPER_STATES.has(result.state) && result.state !== 'ready'
                ? result.state
                : 'error';
            setHelperState(state, result && result.detail ? String(result.detail) : 'Aro Helper setup failed.');
            if (result && result.untrusted === true) {
                onUntrustedInstall(null);
            }
            return;
        }
        helperInfo = {
            root: result.root ?? helperInfo.root,
            jarPath: result.jarPath ?? helperInfo.jarPath,
            sessionsDir: result.sessionsDir ?? helperInfo.sessionsDir
        };
        startSessionSource();
        startHelperAttacher();
        if (!launcherSync) {
            setHelperState('ready', HELPER_DETAIL_READY);
            return;
        }
        try {
            launcherSync.request();
        } catch (err) {
            setHelperState('error', `Could not start the launcher setup: ${messageOf(err)}`);
        }
    }

    return Object.assign(services, {
        discovery,
        session,
        start() {
            started = true;
            usage.track('app_started', { version: appVersion });
            usage.start();
            if (neverSignedIn()) appSteps.send('opened');
            // Recovery reports a safe user-facing status and gates invitations until verified.
            void session.initialize?.().catch(() => {});
            void loadAccountSettings().catch(() => {});
            if (lanEnabled) {
                startDiscovery();
            }
            if (helperSetup) {
                setHelperState('checking', HELPER_DETAIL_CHECKING);
                runHelperSetup().catch((err) => {
                    console.warn(`Companion Helper setup failed: ${messageOf(err)}`);
                });
            } else {
                startSessionSource();
            }
            return services;
        },
        getSettings,
        getAccount: () => accountClient ? accountClient.get().then(withAccount) : Promise.resolve({ ok: true, account: { enabled: false, signedIn: false } }),
        accountAction: (action) => {
            // As the PC was when the run started (start() decides it): pressing Sign in registers this PC, and so may the
            // account read before it.
            if (accountClient && (action === 'signin' || action === 'reopen') && neverSignedIn()) appSteps.send('signin');
            return accountClient ? accountClient.action(action).then(withAccount) : Promise.resolve({ ok: false, error: 'Account services are unavailable in this mode.' });
        },
        openDiscord,
        // name: the account's name for Aro (null: Aro); played: Aro has played on this account (a rename then asks first);
        // inGame: Aro is in a world now (the new name starts next game).
        getCharacter: async () => ({ ...(await character.get()), name: aroName, nameEditable: signedIn(), playStyle: aroTexts.playStyle, about: aroTexts.about,
            played: accountSummary?.played === true || aroJoined || (accountSummary?.usage?.usedSeconds ?? 0) > 0, inGame: session.state === 'in-game' || session.state === 'starting' }),
        saveAroName: (name) => saveAroName(name),
        saveAroTexts: (texts) => saveAroTexts(texts),
        saveCharacter: (appearance) => character.save(appearance),
        skipCharacter: () => character.skip(),
        getPlaySupport,
        recheckWorld,
        // True while an invitation runs or a companion session is active; the updater never restarts then.
        isCompanionActive: () => inviting || BUSY_STATES.has(session.state) || Boolean(session.getStatus().pid),
        getUpdateState: () => updateState(updates?.getState()),
        updateAction: async (action) => {
            if (action === 'retry') {
                if (!updates || updates.getState().state === 'disabled') return { ok: false, error: UPDATE_MESSAGES.disabled };
                await updates.check();
                return { ok: true };
            }
            if (action !== 'download') return { ok: false, error: 'Invalid update action.' };
            try { await openAccountBrowser('https://heyaro.app/'); return { ok: true }; }
            catch { return { ok: false, error: 'Couldn’t open heyaro.app. Open it in your browser to download Aro.' }; }
        },
        restartToUpdate: () => (updates ? updates.restartToUpdate() : { ok: false, error: UPDATE_MESSAGES.disabled }),
        getConversation: (before) => conversation.history(before),
        // Each message carries what the app shows now (chat-app-state.js), replacing anything the window sent as `app`.
        sendMessage: (input) => {
            if (input === null || typeof input !== 'object') return conversation.send(input);
            const app = chatAppState({ version: appVersion, helper: helperState.state, bedrock: bedrockOnly, worlds: listWorlds(), session: session.state,
                rival: session.getStatus().mode === PLAY_MODES.NEMESIS, lastStop: lastStopReason, inviteFailure: lastInviteFailure });
            const message = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'app'));
            return conversation.send(app ? { ...message, app } : message);
        },
        addSchematic: (name, bytes) => schematics.add(name, bytes),
        browseBlueprints,
        addBlueprint,
        openBlueprintPage,
        setLanDiscovery,
        setLivePreview,
        setImproveAro,
        sendProblemReport,
        answerDataNotice,
        markBuildsTourSeen,
        markFriendsTourSeen,
        markInvitePromptSeen,
        ...(accountReset === true ? { resetAccount } : {}),
        preparePlayRating,
        canShowPlayRating,
        playRatingMoment,
        validRatingContext,
        markPlayRated,
        markPlayRatingDismissed,
        notePlayRatingDue,
        markPlayRatingShown,
        carriedPlayRating: () => ratingDueCarried && !ratingDueThisRun && !playRatingDone,
        isPlayRatingDone: () => playRatingDone,
        // A usage event from the window or the main process (the IPC handler allows the renderer's own few).
        trackUsage: (type, fields) => usage.track(type, fields),
        setCallName,
        setTheme,
        confirmAdult,
        confirmBackup,
        getHelperState,
        // The Friends tab (friends-service.js, saved-worlds.js): its whole state, Invite friends on a world row, the
        // window's friend actions, and Bring my Aro.
        getFriendsTab,
        openWorldToFriends,
        joinFriendWorld,
        friendsAction: (route, body) => friends ? friends.action(route, body) : Promise.resolve({ ok: false, error: FRIEND_MESSAGES.unavailable }),
        bringAro,
        startFriendShare,
        stopFriendShare,
        listWorlds,
        addManualWorld,
        // Read-only diagnostic: how many status pings are still waiting for a slot.
        pendingPings: () => pingQueue.length,
        // Read-only diagnostic: the route of the last successful invite, or null.
        getRouteInfo: () => routeInfo,
        // Read-only diagnostic: the host-name guard result of the last invite, or null.
        getHostNameGuard: () => lastHostGuard,
        // Read-only diagnostic: the service address and the client's counts. Never the token or install id.
        getGatewayInfo: () => {
            let info = { configured: false, hasToken: false, registrations: 0, refreshes: 0, renewals: 0, lastReason: null };
            if (gatewayClient && typeof gatewayClient.getInfo === 'function') {
                try {
                    info = { ...info, ...gatewayClient.getInfo() };
                } catch {
                    // Keep the zero counts.
                }
            }
            return { route: 'gateway', baseUrl: gatewayBaseUrl, ...info };
        },
        // True when the text holds the device token or install id (the e2e harness scans its output).
        containsDeviceSecret: (text) => {
            if (!gatewayClient || typeof gatewayClient.containsSecret !== 'function') {
                return false;
            }
            try {
                return gatewayClient.containsSecret(text) === true;
            } catch {
                return false;
            }
        },
        // Read-only diagnostic: what these services were really built with (the e2e harness records
        // it, so the verdict checks the services that ran and not the plan).
        getGates: () => ({
            mode: { smoke: Boolean(mode.smoke), test: Boolean(mode.test), e2e: Boolean(mode.e2e) },
            helperSetup: Boolean(helperSetup),
            sessionSource: Boolean(sessionSource),
            launcherSync: Boolean(launcherSync),
            lanDiscovery: lanEnabled,
            configuredRoot: envValue(env, 'COMPANION_HELPER_ROOT') || null,
            configuredSessionsDir: envValue(env, 'COMPANION_SESSIONS_DIR') || null,
            helperRoot: helperInfo.root || null,
            helperSessionsDir: helperInfo.sessionsDir || null,
            guardChecked: guardResult.checked === true,
            hostNameGuardException: hostGuardException,
            // The companion these services run: the one on this PC (a session that keys worlds).
            companionSession: session.wantsWorldIdentity === true ? 'player-app' : 'unknown'
        }),
        invite: async (...args) => {
            // Whose Aro was asked in: the player's own (mine) or the Rival (2026-11-24, to count Rival games).
            usage.track('invite_pressed', { mode: args[1] === PLAY_MODES.NEMESIS ? 'rival' : 'mine' });
            invitePressedAt = Date.now();
            const result = await invite(...args);
            lastInviteFailure = result && result.ok === false ? inviteFailureCode(result) : null;
            if (lastInviteFailure) usage.track('invite_failed', { code: lastInviteFailure });
            return result;
        },
        stop,
        getStatus,
        dispose
    });
}
