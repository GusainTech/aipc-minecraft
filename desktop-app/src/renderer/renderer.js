(() => {
    'use strict';
    // This label identifies the installed app, not the character. It changes no service settings.
    if (window.location?.search === '?staging=1') {
        document.title = 'Aro Staging';
        document.querySelectorAll('.wordmark, .first-run-wordmark').forEach(node => { node.textContent = 'Aro Staging'; });
    }
    const api = window.companion;
    const el = (id) => document.getElementById(id);
    const state = { theme: 'system', themeSaving: false, themePending: null, adult: false, name: 'Aro', callName: '', messages: [], before: null, worlds: [], selected: null,
        status: 'idle', reconnecting: false, logs: [], sending: false, loading: false, historyReady: false, retryEarlier: false,
        gamePending: false, gameEpoch: 0, retry: null, pid: null, portBusy: false,
        inputFocused: false, chatProblem: false, gameProblem: false,
        // The live picture on the Aro's view card (view-card.js): the account's choice, on until it answers.
        livePreview: true,
        playSupport: { mode: 'loading', serviceConfigured: false }, inviteWorldId: null, inviteProgress: '',
        helper: null, rechecking: false, playError: '', inviteStage: '', playOutcome: '', inWorld: false, inWorldSince: 0,
        // The backup warning and limit guidance (the main process decides each).
        backupConfirmed: false, limit: null, ageBand: null,
        // Play with friends (F-discovery-friend-share): the refusal the player answered Just me for, and a start or
        // stop call on its way.
        shareDeclined: '', shareBusy: false,
        // Whether the game under way is the Rival's (true), the player's own Aro's (false), or none is (null). The My Aro /
        // Rival switch is the next game's choice and may differ from it (owner 2026-11-24).
        sessionNemesis: null,
    };
    let guideCommand = null, guideAltCommand = null;
    let pendingTimer = null, pendingChecks = 0, reactionTimer = null, reaction = null, reactionRevision = 0;
    // Bumped when the signed-in account changes; answers for the previous account are dropped.
    let conversationEpoch = 0;
    let update = null, updateRestarting = false, updateRetrying = false;
    const miniApi = window.aroMini;
    let miniOpen = false, miniFace = '';

    // Aro Mini shows the sidebar's play button (its words and state) and Aro's face.
    function miniState() {
        const phase = state.status === 'in-game' ? 'playing' : state.status === 'stopping' ? 'stopping'
            : gameBusy() ? 'joining' : state.status === 'error' ? 'error' : 'idle';
        const report = { phase, sessionState: state.status, disabled: el('invite').disabled, label: el('play-label').textContent, usage: el('invite').dataset.usage, name: state.name, update: update?.state === 'ready',
            restart: update?.state === 'ready' && !gameBusy() && !updateRestarting };
        if (face && face !== miniFace) { report.face = face; miniFace = face; }
        return report;
    }

    function reportMini() {
        if (miniOpen) void miniApi.action('report', miniState()).catch(() => {});
    }
    const busyStates = new Set(['starting', 'in-game', 'stopping']);
    const input = el('message-input');
    const messageRows = new Map();
    const imageFields = value => value.attachments?.length ? { attachments: value.attachments.map(image => ({ ...image })) } : {};
    const attachments = window.createImageAttachments({ onChange: () => { controls(); resizeInput(); if (followBottom) bottom(); },
        onSchematics: (files) => giveSchematics(files) });
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const avatarVisits = {};
    const avatarVariations = { thinking: ['ponder', 'side-eye', 'buffering'], reply: ['nod', 'tilt', 'soft-smile'] };
    const dialogOpen = () => ['age-confirm', 'backup-confirm', 'creator-dialog', 'shot-dialog', 'settings-dialog', 'game-dialog', 'account-dialog', 'blueprints-sites-dialog'].some(id => el(id).open);
    // The Aro creator (aro-creator.js) runs once before the first conversation and on the sidebar's Customize page;
    // the sidebar figure (companion-avatar.js) shows the saved look and follows avatarState().
    const creator = window.AroCreator, figure = window.CompanionAvatar, onboarding = window.AroOnboarding;
    // A new player meets the creator, then How to play (onboarding.js, a checklist at the top of the
    // conversation); a returning one skips both.
    // Once per run: the account's answer (applySettings) and startup (init) can both reach it.
    let firstRunFlow = null;
    function firstRunSteps() {
        firstRunFlow ??= (async () => {
            const created = await creator?.firstRun();
            if (created === true) await onboarding?.open();
            void figure?.refresh(); void refreshName();
            dataNotice.ready = true; showDataNotice();
        })();
        return firstRunFlow;
    }
    // The one-time banner about "Improve Aro for everyone" (owner decision 2026-10-25: a frosted card at the top
    // of the chat, not a dialog), for a signed-in account that has not answered it, once the first-run steps are done.
    const dataNotice = { ready: false, pending: false };
    function showDataNotice() {
        el('data-notice').hidden = !(dataNotice.ready && dataNotice.pending && state.adult);
    }
    // A problem shows the sorry face for a moment, not for as long as its notice stays up: a game
    // that ended with an error kept Aro glum until the next invite (owner, 2026-10-22: "Aro가 너무
    // 시무룩한 표정을 많이 지어"). A different problem shows it again.
    const ERROR_FACE_MS = 3500;
    let errorFace = { key: '', shown: false, timer: null };
    function problemFace() {
        // While a message is sending, state.retry is that request, not a problem.
        const problem = !state.sending && (state.chatProblem || (state.retry && !state.retry.pending) || state.gameProblem || state.status === 'error');
        const key = problem ? [state.chatProblem, Boolean(state.retry && !state.retry.pending), state.gameProblem, state.status, state.playError,
            el('chat-error-text').textContent].join('|') : '';
        if (key !== errorFace.key) {
            clearTimeout(errorFace.timer);
            errorFace = { key, shown: false, timer: key ? setTimeout(() => { errorFace.shown = true; errorFace.timer = null; avatarState(); }, ERROR_FACE_MS) : null };
        }
        return Boolean(key) && !errorFace.shown;
    }
    // Status is derived each time: a reply timeout cannot overwrite a newer send,
    // connection, failure or game state. Historical messages never trigger speech.
    // The server's crisis referral (products/server/src/runtime/safety.js, CRISIS_REPLY) as the newest
    // message keeps Aro calm and still: no wave, nod or celebration beside it.
    const CRISIS_START = 'It sounds like you’re going through something really hard';
    const caring = () => { const last = state.messages.at(-1); return last?.role === 'assistant' && typeof last.text === 'string' && last.text.startsWith(CRISIS_START); };
    function avatarState() {
        const sorry = problemFace();
        const phase = !state.adult ? 'still'
            : state.sending ? 'thinking'
            : state.status === 'stopping' ? 'leaving'
            : state.gamePending || state.status === 'starting' ? 'connecting'
            : sorry ? 'error'
            : state.retry?.pending ? 'thinking'
            : caring() ? 'caring'
            : reaction || (state.inputFocused && input.value.trim() ? 'listening'
                : state.status === 'in-game' ? 'playing' : 'idle');
        const avatar = el('companion-avatar');
        // The figure shows who plays: the running game's Aro (state.sessionNemesis) until it ends, then the switch's choice.
        if (!gameBusy()) state.sessionNemesis = null;
        const selected = String(state.sessionNemesis ?? el('nemesis-mode').checked === true);
        if (avatar.dataset.nemesis !== selected) avatar.dataset.nemesis = selected;
        showMode();
        if (avatar.dataset.state !== phase) {
            const choices = avatarVariations[phase] || [phase];
            avatar.dataset.gesture = choices[(avatarVisits[phase] || 0) % choices.length];
            avatarVisits[phase] = (avatarVisits[phase] || 0) + 1;
            avatar.dataset.state = phase;
        }
    }
    function react(value, duration = 2600) {
        const revision = ++reactionRevision;
        clearTimeout(reactionTimer); reactionTimer = null;
        const suppressCelebration = value === 'celebrating' && (state.sending || state.retry || state.chatProblem
            || (state.inputFocused && input.value.trim())
            || dialogOpen());
        reaction = document.hidden || reducedMotion.matches || suppressCelebration ? null : value;
        if (reaction) reactionTimer = setTimeout(() => {
            if (revision !== reactionRevision) return;
            reaction = null; reactionTimer = null; avatarState();
        }, duration);
        avatarState();
    }
    const motionChanged = () => { if (reducedMotion.matches) { reveal.finish(); react(null); } };
    reducedMotion.addEventListener?.('change', motionChanged);
    document.addEventListener('visibilitychange', () => {
        document.documentElement.dataset.motionPaused = String(document.hidden);
        if (document.hidden) { reveal.finish(); react(null); }
    });
    // Which button the player pressed (owner request 2026-11-19, usage events): the button's fixed id, a legal link's
    // page, or for a button made in code its first class name. Never its label or anything the player typed. A button
    // that does different things by state names what it did now in data-usage (#invite, controls()), set only from code.
    const USAGE_TARGET = /^[a-z0-9][a-z0-9_-]{0,47}$/;
    document.addEventListener('click', event => {
        const button = event.target instanceof Element ? event.target.closest('button') : null;
        if (!button) return;
        const target = button.dataset.usage || button.id || (button.dataset.legal ? `legal-${button.dataset.legal}` : button.classList[0]);
        if (target && USAGE_TARGET.test(target)) void api.trackUsage?.('ui_pressed', { target })?.catch(() => {});
    }, true);
    function notice(text = '') { el('notice').textContent = text; el('notice').hidden = !text; }
    // Files dropped into the conversation: Litematica schematics go to Aro (the main process keeps
    // them in memory while the app runs, schematic-files.js), photos to the message's attachments.
    const conversation = el('conversation');
    const SCHEMATIC = /\.litematic$/i, PHOTO = /^image\/(png|jpeg|webp)$/;
    let dragDepth = 0;
    const carriesFiles = event => [...(event.dataTransfer?.types ?? [])].includes('Files');
    const dropHint = on => { el('drop-hint').hidden = !on; };
    // Anywhere else in the window a dropped file does nothing.
    for (const type of ['dragover', 'drop']) document.addEventListener(type, event => { if (carriesFiles(event)) event.preventDefault(); });
    conversation.addEventListener('dragenter', event => { if (!carriesFiles(event) || dialogOpen()) return; dragDepth++; dropHint(true); });
    conversation.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropHint(false); });
    conversation.addEventListener('dragover', event => { if (carriesFiles(event) && !dialogOpen()) event.dataTransfer.dropEffect = 'copy'; });
    conversation.addEventListener('drop', event => {
        dragDepth = 0; dropHint(false);
        if (!carriesFiles(event) || dialogOpen()) return;
        const files = [...event.dataTransfer.files];
        const schematics = files.filter(file => SCHEMATIC.test(file.name)), photos = files.filter(file => PHOTO.test(file.type));
        if (photos.length) attachments.drop(photos);
        if (!schematics.length) { if (!photos.length) notice('Aro can take Litematica schematics (.litematic) and PNG, JPG or WebP photos.'); return; }
        giveSchematics(schematics);
    });
    // Schematics dropped onto the chat or chosen with its + button (a .litematic from any site).
    function giveSchematics(schematics) {
        void (async () => {
            for (const file of schematics) {
                if (file.size > 16 * 1024 * 1024) { notice(`“${file.name}” is too large (16 MB at most).`); continue; }
                try {
                    const result = await api.addSchematic(file.name.split(/[\\/]/).at(-1), await file.arrayBuffer());
                    notice(result?.ok ? result.message : result?.error || `Aro couldn’t take “${file.name}”.`);
                } catch { notice(`Aro couldn’t take “${file.name}”.`); }
            }
        })();
    }
    let chatFeedback = null;
    function chatError(text = '', waiting = false) {
        state.chatProblem = Boolean(text) && !waiting;
        if (chatFeedback?.text === text && chatFeedback.waiting === waiting) return;
        chatFeedback = { text, waiting };
        el('chat-error').setAttribute('role', waiting ? 'status' : 'alert');
        el('chat-error').setAttribute('aria-live', waiting ? 'polite' : 'assertive');
        el('chat-error-text').textContent = text; el('chat-error').hidden = !text;
        el('chat-retry').textContent = waiting ? 'Check reply' : 'Try again';
        placeRetry();
    }
    // A reply that failed shows Try again under its own message; the bar above the composer then
    // stays only for screen readers (it is still the alert), so the error is not shown twice.
    let inlineRetry = false;
    // The empty conversation greets the player by the name Aro calls them, when there is one.
    function greet() {
        const greeting = state.callName ? `Hi ${state.callName}, what’s on your mind?` : 'What’s on your mind?';
        if (el('welcome-title').textContent !== greeting) el('welcome-title').textContent = greeting;
    }
    function placeRetry() {
        const className = [chatFeedback?.waiting ? 'chat-error waiting' : 'chat-error', inlineRetry && chatFeedback?.text && 'visually-hidden'].filter(Boolean).join(' ');
        if (el('chat-error').className !== className) el('chat-error').className = className;
    }
    function open(id) {
        if (miniOpen) void miniApi.action('expand').catch(() => {});
        reveal.finish();
        if (reaction === 'celebrating') react(null);
        if (!el(id).open) el(id).showModal();
    }
    // The cloud verdict (the companion's version list) comes from the main process.
    function supported(world) { return world?.host === '127.0.0.1' && world.versionStatus === 'ok'
        && state.playSupport.mode === 'cloud' && world.playSupport?.available === true; }
    function eligible(world) { return supported(world) && state.playSupport.serviceConfigured; }
    function clearInviteContext() { state.inviteProgress = ''; state.inviteStage = ''; state.inviteStep = ''; }
    // The game dialog's progress bar while Aro gets ready (F-invite-progress): each step the main process reports moves
    // it to the step's start, and from there a long CSS transition creeps it most of the way to the next step's start,
    // so the bar keeps moving without promising a time and no timer runs while it waits. [start, next step's start,
    // seconds the creep takes].
    const INVITE_STEPS = Object.freeze({ press: [0, .12, 6], checks: [.04, .2, 9], joining: [.2, .3, 6], created: [.3, .4, 6], files: [.4, .62, 12],
        loaded: [.62, .72, 9], configured: [.72, .82, 9], connecting: [.82, .97, 12], ready: [.97, 1, 3], in_game: [1, 1, 1] });
    // After this long the guide says the wait is normal.
    const INVITE_SLOW_MS = 15000;
    let inviteStartedAt = 0, progressShown = '', slowTimer = null;
    function inviteStep(step) {
        if (!INVITE_STEPS[step] || step === state.inviteStep) return;
        // A step reported late never moves the bar back.
        if (state.inviteStep && INVITE_STEPS[step][0] < INVITE_STEPS[state.inviteStep][0]) return;
        state.inviteStep = step;
    }
    function renderProgress(show) {
        el('play-progress').hidden = !show;
        if (!show) { progressShown = ''; clearTimeout(slowTimer); slowTimer = null; return; }
        // The guide's "can take a minute" line: one render when the wait passes INVITE_SLOW_MS.
        const left = INVITE_SLOW_MS - (Date.now() - inviteStartedAt);
        if (!slowTimer && left > 0) slowTimer = setTimeout(() => renderGuide(), left);
        const step = state.inviteStep || 'press', fill = el('play-progress-fill');
        if (step === progressShown || !fill.style) return;
        progressShown = step;
        const [start, next, seconds] = INVITE_STEPS[step];
        fill.style.transition = 'transform 200ms ease-out';
        fill.style.transform = `scaleX(${start})`;
        setTimeout(() => {
            if (progressShown !== step) return;
            fill.style.transition = `transform ${seconds}s cubic-bezier(.2, .7, .3, 1)`;
            fill.style.transform = `scaleX(${(start + (next - start) * 0.9).toFixed(3)})`;
        }, 220);
    }
    function selectedWorldIdentity() {
        const world = state.worlds.find(value => value.id === state.selected);
        return world ? JSON.stringify([world.id, world.host, world.port, world.version?.protocol, world.source]) : '';
    }
    // Play together reads the same updater state as the title icon and Restart now banner (#285).
    const needsUpdate = () => update?.required === true || update?.state === 'ready';
    function updateGuide() {
        const title = update?.required ? 'Update Aro to keep playing' : 'An update is ready';
        if (update?.state === 'ready') return { title, detail: 'Restart Aro to install the update, then play together.', label: 'Restart now', command: 'update-restart' };
        if (update?.state === 'downloading') return { title, detail: `Downloading the update…${Number.isFinite(update.percent) ? ` ${update.percent}%` : ''}` };
        if (update?.state === 'checking') return { title, detail: 'Checking for the update…' };
        if (update?.state === 'disabled') return { title, detail: 'Download the latest Aro from heyaro.app to keep playing.', label: 'Download from heyaro.app', command: 'update-download' };
        return { title, detail: update?.state === 'error' ? 'Couldn’t download the update. Try again, or download Aro from heyaro.app.'
            : 'The update isn’t available yet. Check again in a moment, or download Aro from heyaro.app.',
        label: 'Try downloading again', command: 'update-retry', alt: 'Download from heyaro.app', altCommand: 'update-download' };
    }
    // What keeps a world from being ready ({ code, title, detail, help }), or null: the guide's own words, for the
    // How to play checklist (syncGuide). help: the guide has a next step of its own, so the checklist links to it.
    let setupBlock = null;
    const setupBlocksSeen = new Set();
    function renderGuide() {
        const share = friendShareView();
        const selected = state.worlds.find(world => world.id === state.selected);
        const active = gameBusy() || state.rechecking;
        const playing = state.status === 'in-game';
        const connecting = !playing && state.status !== 'stopping' && (state.gamePending || state.status === 'starting');
        const updating = !active && needsUpdate();
        let title = '', detail = '', label = '', command = null, alt = '', altCommand = null, failureShown = false, otherVersion = false, blockCode = '', lanWay = false;
        if (playing) {
            title = `${state.name} is in Minecraft`;
            detail = 'In Minecraft, press T to open the chat, type your message, then press Enter.';
        } else if (state.status === 'stopping') {
            title = 'Leaving Minecraft…';
        } else if (state.status === 'error' && state.pid) {
            title = 'The game client is still open'; detail = 'Stop it below before trying another invite.';
        } else if (connecting) {
            title = state.inviteStage === 'joining' ? `${state.name} is joining…` : `Getting ${state.name} ready…`;
            if (state.gamePending && Date.now() - inviteStartedAt >= INVITE_SLOW_MS) detail = 'This can take up to a minute.';
        } else if (active) {
            title = state.rechecking ? 'Checking your world…' : state.gamePending && state.inviteProgress ? state.inviteProgress
                : el('status').textContent;
        } else if (updating) {
            ({ title, detail, label = '', command = null, alt = '', altCommand = null } = updateGuide());
        } else if (state.playSupport.mode === 'loading') {
            title = 'Getting ready…';
        } else if (state.playSupport.mode === 'unavailable') {
            title = 'Could not get ready'; detail = 'Reopen the app to retry. You can keep chatting.';
        } else if (state.playSupport.mode === 'cloud' && !state.playSupport.serviceConfigured) {
            title = 'Aro is not available in this version yet';
        } else if (!state.adult) {
            title = 'Confirm your age first'; detail = 'Aro asks your age once before you play.';
        } else if (state.limit) {
            // A plan, budget or pause limit: what happened, and the next step.
            title = state.limit.title; detail = state.limit.detail;
            if (state.limit.action === 'account') { label = 'Open account'; command = 'account'; }
            if (state.limit.action === 'invite') { label = 'Join us on Discord'; command = 'discord'; }
        } else if (!state.worlds.length) {
            if (share?.kind === 'choice') {
                // e4mc alone kept the world closed: the player may open it to friends instead (heading and two buttons only).
                title = 'Play with friends?'; label = 'Play with friends'; command = 'share-start'; alt = 'Just me'; altCommand = 'share-decline';
                blockCode = 'tunnel-mod';
            } else if (share?.kind === 'card') {
                // The consent is written and the world is not listed yet: the share card says it is opening.
            } else if (state.helper?.refusal) {
                // A guide that says to ask on Discord gives the button for it.
                ({ title, detail, label = '', command = null } = refusalGuide(state.helper.refusal));
                blockCode = state.helper.refusal.reason === 'tunnel-mod' ? 'tunnel-mod' : state.helper.refusal.reason === 'listener-hooked' ? 'listener-hooked' : 'mod-check';
            } else if (state.helper?.connecting) {
                // The app is attaching the Helper to a game that was already running (F-helper-attach).
                title = 'Finding your world…';
            } else if (state.helper?.state === 'checking') {
                title = 'Getting Minecraft ready…';
                detail = 'One-time setup is in progress. Then open Minecraft and enter a world.';
                blockCode = 'checking';
            } else if (state.helper?.bedrock) {
                // Only Minecraft for Windows (Bedrock) runs on this PC: no world can come from it, and no port works.
                title = 'Aro needs Java Edition'; blockCode = 'bedrock';
                detail = 'Minecraft Bedrock is running. Start Minecraft: Java Edition and open a singleplayer world.';
            } else if (state.helper?.state === 'no-launcher') {
                // The official launcher was never used here (another launcher, or no Java Edition). The app still finds
                // a running Java game by itself; one it cannot reach comes in through Open to LAN, never a restart.
                blockCode = 'no-launcher'; lanWay = Boolean(state.helper.attachFailed);
                title = lanWay ? 'Open your world to LAN' : 'Open a Minecraft world';
                detail = lanWay ? 'In Minecraft, press Esc and choose Open to LAN. Then type the port number below.'
                    : 'Aro needs Minecraft: Java Edition. Start it and enter a singleplayer world.';
            } else if (state.helper?.state === 'waiting-for-launcher' && state.helper?.attachFailed) {
                // The launcher can stay open: only a game the attach gave up on needs the launcher token.
                title = 'Restart Minecraft once'; blockCode = 'waiting-for-launcher';
                detail = 'Close the game and the launcher, then start your world again.';
            } else if (['waiting-for-launcher', 'ready'].includes(state.helper?.state)) {
                title = 'Open a Minecraft world';
                detail = 'Enter a world in Minecraft. Aro finds it by itself.';
            } else {
                title = state.helper?.state === 'blocked' ? 'Game connection needs attention'
                    : state.helper?.state === 'not-bundled' ? 'Automatic world detection is unavailable in this version'
                        : state.helper?.state === 'error' ? 'Could not connect to Minecraft' : 'Open a Minecraft world';
                detail = 'Open game connection help to see the next step for your Minecraft installation.';
                label = 'Open game connection help'; command = 'setup';
                if (['blocked', 'not-bundled', 'error'].includes(state.helper?.state)) blockCode = state.helper.state;
            }
        } else if (!selected) {
            title = 'Choose your world';
        } else if (!supported(selected)) {
            // A version Aro does not join has nothing to set up or check again: another version is the way (owner 2026-11-05).
            otherVersion = selected.playSupport?.code === 'version-unsupported' && Boolean(selected.version?.name);
            blockCode = 'world-needs-setup'; title = otherVersion ? 'Aro can’t join this version' : 'This world needs setup'; detail = selected.playSupport?.detail || `Open a world on ${state.playSupport.versions || 'a supported Java version'}.`;
            if (!otherVersion && (['version-unknown', 'version-unsupported'].includes(selected.playSupport?.code) || selected.versionStatus === 'failed')) { label = 'Check world again'; command = 'recheck'; }
        } else if (selected.joinFailure && (!state.playError || state.playError === selected.joinFailure.error)) {
            // Aro could not join this world (or another world of its game) this run, as a modded world or one
            // that checks accounts or keeps a whitelist: why, never "try again"; Try anyway (#game-connect)
            // stays for the player who wants to.
            ({ title, detail } = selected.joinFailure); failureShown = true;
        } else {
            title = state.gameProblem || state.playError ? 'Let’s try that again' : state.playOutcome === 'cancelled' ? 'Invite cancelled' : 'Your world is ready';
            // A supported version needs no line; a compatible or preview one says what may not work.
            detail = state.playError || !selected.playSupport?.status || selected.playSupport.status === 'supported' ? '' : selected.playSupport.detail;
        }
        setupBlock = blockCode ? { code: blockCode, title, detail, help: Boolean(label) || lanWay } : null;
        // One count per reason each run; the setup that is merely running is not a block.
        if (blockCode && blockCode !== 'checking' && !setupBlocksSeen.has(blockCode)) { setupBlocksSeen.add(blockCode); void api.trackUsage?.('setup_blocked', { reason: blockCode })?.catch(() => {}); }
        el('game-dialog').dataset.phase = connecting ? 'connecting' : playing ? 'playing' : 'idle';
        renderProgress(connecting && state.gamePending);
        // World not showing? (#play-missing): Open to LAN and the port field, shown as steps, not folded away (13 of 37
        // players added a world by its port, 2026-11-24). They are also the way in when the Helper could not be set up;
        // only the restart advice needs a ready Helper. Nothing shows while the Helper setup runs.
        el('play-missing').hidden = updating || active || state.worlds.length > 0 || Boolean(state.helper?.connecting)
            || state.helper?.state === 'checking';
        el('play-restart-note').hidden = state.helper?.state !== 'ready' || Boolean(state.helper?.refusal);
        // Open to LAN is the way in (no launcher profile and a game the app could not reach): the guide's own line says
        // so, and the steps follow it without their "World not showing?" heading.
        el('play-missing-title').hidden = lanWay;
        // A world-sharing mod also shares the world when the player opens it to LAN.
        const sharingMod = lanSharingMod(state.helper?.refusal);
        el('play-tunnel-note').textContent = sharingMod ? `With ${sharingMod} sharing on, Open to LAN also puts your world on the internet.` : '';
        el('play-tunnel-note').hidden = updating || !sharingMod;
        el('play-guide-title').textContent = title; el('play-guide-title').hidden = !title;
        el('play-guide-detail').textContent = detail; el('play-guide-detail').hidden = !detail;
        el('play-guide-action').textContent = label; el('play-guide-action').hidden = !label;
        el('play-guide-action').className = command === 'discord' ? 'primary wide discord-action'
            : ['update-restart', 'update-retry', 'share-start'].includes(command) ? 'primary wide' : 'secondary wide';
        el('play-guide-action').disabled = active || updateRetrying || (command === 'share-start' && state.shareBusy); guideCommand = command;
        el('play-guide-alt').textContent = alt; el('play-guide-alt').hidden = !alt;
        el('play-guide-alt').className = altCommand === 'share-decline' ? 'secondary wide' : 'text-button wide';
        el('play-guide-alt').disabled = active || updateRetrying; guideAltCommand = altCommand;
        renderShareCard(updating ? null : share);
        // Play with friends through the friend relay (F-discovery-friend-relay): under Invite, for a listed Helper world the
        // main process names in relayWorlds, while no share card shows (one share at a time).
        el('play-relay').hidden = updating || !relayTargetFor(selected) || share?.kind === 'card' || connecting || state.status === 'stopping';
        el('play-relay').disabled = state.shareBusy || state.rechecking;
        // Without a guide heading (the world is not listed yet) the card's heading takes the guide's place.
        el('play-share').dataset.alone = String(!title);
        el('play-error').textContent = state.playError; el('play-error').hidden = updating || !state.playError || failureShown;
        const canConfigure = state.playSupport.mode === 'cloud' && state.playSupport.serviceConfigured;
        el('worlds').hidden = updating || !canConfigure || state.worlds.length < 2 || gameBusy();
        el('game-setup').hidden = updating || !canConfigure || active || !state.worlds.length || Boolean(label) || otherVersion || state.worlds.some(eligible);
    }
    // Why the Helper left the world closed (a "refused" session): a world-sharing mod, another mod's hook on
    // the way worlds open, or a mod check that could not finish. The ids come from the session file.
    const SHARING_MOD_NAMES = { e4mc: 'e4mc', e4all: 'e4all', 'world-host': 'World Host' };
    const joinNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
    function refusalGuide(refusal) {
        const mods = Array.isArray(refusal.mods) ? refusal.mods : [];
        const names = joinNames(mods.map((id) => SHARING_MOD_NAMES[id] || id));
        const one = mods.length === 1;
        if (refusal.reason === 'tunnel-mod' && one && mods[0] === 'e4mc') {
            return { title: 'Turn off e4mc sharing first',
                detail: 'e4mc, a mod in your game, puts opened worlds on the internet. To keep your world private, Aro didn’t open it. In your game folder, set hostEnabled = false in config/e4mc/e4mc.toml (or remove e4mc), then restart Minecraft.' };
        }
        if (refusal.reason === 'tunnel-mod' && mods.length > 0) {
            return { title: `Remove ${names} to play with Aro`,
                detail: `${names} ${one ? 'shares' : 'share'} open worlds with other players. To keep your world private, Aro didn’t open it. Remove ${one ? 'it' : 'them'} from this installation, then restart Minecraft.` };
        }
        // The two guides that say to ask on Discord carry its button (Join us on Discord).
        const discord = { label: 'Join us on Discord', command: 'discord' };
        if (refusal.reason === 'listener-hooked') {
            return { title: 'A mod changes how worlds open', ...discord,
                detail: `${names || 'A mod in this game'} ${mods.length > 1 ? 'change' : 'changes'} how Minecraft opens worlds, so Aro didn’t open this one to keep it private. Play in an installation without ${mods.length > 1 ? 'them' : 'it'}, or ask us on Discord.` };
        }
        return { title: 'Aro couldn’t check this game’s mods', ...discord,
            detail: 'To keep your world private, Aro didn’t open it. Restart Minecraft and try again, or ask us on Discord.' };
    }
    // Play with friends through e4mc (F-discovery-friend-share, experimental): the helper state says friendShare only
    // while the main process has it on. A refusal for e4mc alone becomes a choice ('choice'); once the player chose
    // friends, and while a listed world is shared, the share card shows ('card', with the share block).
    const shareKey = (value) => (value ? `${value.pid} ${value.startedAt}` : '');
    function friendShareView() {
        if (state.helper?.friendShare !== true) return null;
        if (state.helper.share) return { kind: 'card', share: state.helper.share };
        const refusal = state.helper.refusal;
        if (refusal?.reason !== 'tunnel-mod' || !Array.isArray(refusal.mods) || refusal.mods.length !== 1 || refusal.mods[0] !== 'e4mc'
            || !Number.isSafeInteger(refusal.pid) || typeof refusal.startedAt !== 'string') return null;
        if (refusal.shareRequested === true) {
            return { kind: 'card', share: { pid: refusal.pid, startedAt: refusal.startedAt, mcVersion: refusal.mcVersion, state: 'starting', address: null } };
        }
        return state.shareDeclined === shareKey(refusal) ? null : { kind: 'choice', refusal };
    }
    // The card: one heading, the address with Copy while friends can reach it, and Stop sharing or Share again.
    let shareCard = null, shareCopiedTimer = null;
    function renderShareCard(view) {
        shareCard = view?.kind === 'card' ? view.share : null;
        el('play-share').hidden = !shareCard;
        if (!shareCard) return;
        const { state: shareState } = shareCard;
        const address = ['live', 'unhealthy'].includes(shareState) && shareCard.address ? shareCard.address : '';
        const title = shareState === 'unhealthy' ? 'Friend connection is unstable' : shareState === 'stopped' ? 'Sharing stopped'
            : shareState === 'live' && address ? 'Friends can join' : 'Opening to friends…';
        if (el('play-share-title').textContent !== title) el('play-share-title').textContent = title;
        if (el('play-share-address').textContent !== address) {
            el('play-share-address').textContent = address;
            clearTimeout(shareCopiedTimer); el('play-share-copy').textContent = 'Copy';
        }
        el('play-share-text').value = address ? `Join my Minecraft ${shareCard.mcVersion ? `${shareCard.mcVersion} ` : ''}world: Multiplayer > Direct Connection > ${address}` : '';
        el('play-share-link').hidden = !address;
        el('play-share-again').hidden = shareState !== 'stopped';
        el('play-share-stop').hidden = shareState === 'stopped';
        el('play-share-again').disabled = el('play-share-stop').disabled = state.shareBusy;
    }
    // The friend relay's target for a listed world: its pid and session startedAt as the helper state's relayWorlds name them.
    function relayTargetFor(world) {
        if (state.helper?.friendShare !== true || !world || !Array.isArray(state.helper.relayWorlds)) return null;
        const target = state.helper.relayWorlds.find((entry) => entry?.id === world.id);
        return target && Number.isSafeInteger(target.pid) && typeof target.startedAt === 'string'
            ? { pid: target.pid, startedAt: target.startedAt, via: 'relay' } : null;
    }
    async function friendShareCall(method, target) {
        if (state.shareBusy || !target || typeof api[method] !== 'function') return;
        state.shareBusy = true; renderGuide();
        try {
            // e4mc keeps its two fields; the friend relay adds via.
            const result = await api[method]({ pid: target.pid, startedAt: target.startedAt, ...(target.via === 'relay' ? { via: 'relay' } : {}) });
            if (result && !result.ok) notice(result.error);
        } catch { notice(method === 'startFriendShare' ? 'Couldn’t open your world to friends. Try again.' : 'Couldn’t stop sharing. Close your world to stop.'); }
        finally { state.shareBusy = false; renderGuide(); }
    }
    function lanSharingMod(refusal) {
        const mods = refusal?.reason === 'tunnel-mod' && Array.isArray(refusal.mods) ? refusal.mods : [];
        return mods.includes('e4mc') ? 'e4mc' : mods.includes('e4all') ? 'e4all' : '';
    }
    function gameBusy() { return busyStates.has(state.status) || state.gamePending || Boolean(state.pid); }
    // The How to play checklist (onboarding.js) checks itself off from the same state as Play together.
    function syncGuide() {
        const ready = state.worlds.find(eligible);
        onboarding?.sync?.({ world: ready ? ready.motd || 'your world' : '', busy: gameBusy(), playing: state.status === 'in-game',
            canPlay: !el('invite').disabled, block: setupBlock });
    }
    let restTimer = null;
    // In a friend's world as a guest (Bring my Aro), leaving sends Aro home; the player stays (owner 2026-11-16).
    function leaveLabel(guestWorld) { return guestWorld ? `Send ${state.name} home` : 'Leave game'; }
    function controls() {
        const focused = document.activeElement;
        const busy = gameBusy();
        window.CompanionAccount?.setContext({ adult: state.adult, gameBusy: busy });
        el('invite').dataset.phase = state.status === 'in-game' ? 'playing'
            : state.status === 'stopping' ? 'stopping' : busy && state.status !== 'error' ? 'connecting' : 'idle';
        el('companion-identity').dataset.phase = el('invite').dataset.phase;
        el('invite').disabled = !state.adult || state.status === 'stopping' || state.rechecking;
        const guestWorld = state.guest ? `${state.guest.nickname || 'a friend'}’s world` : '';
        // Today's play is used (the free beta's daily limit, owner 2026-11-16): Play together waits for the reset.
        const daily = window.CompanionAccount?.daily?.(), usedUp = !busy && daily?.percent >= 100;
        const backAt = usedUp ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date(daily.resetsAt)) : '';
        if (usedUp) el('invite').disabled = true;
        el('daily-notice').hidden = !usedUp;
        el('daily-notice-detail').textContent = usedUp ? `${state.name} can play again at ${backAt}.` : '';
        // Mini's play button still leaves while Aro is in the world, so its words stay here (miniState).
        el('play-label').textContent = state.status === 'stopping' ? 'Leaving…'
            : state.status === 'in-game' ? leaveLabel(guestWorld) : state.pid && state.status === 'error' ? 'Stop game' : busy ? 'View progress' : usedUp ? `Back at ${backAt}` : 'Play together';
        // While Aro is in the world (and while it leaves it), Play together's place is a status, not a button: the pill says
        // where Aro is, and Leave game (Send <name> home in a friend's world) is the small button under the Watch card
        // (owner 2026-11-24). It leaves at once, with no question; while Aro leaves, it waits and the pill says Leaving….
        const inWorld = state.status === 'in-game' || (state.status === 'stopping' && state.inWorld);
        el('invite').hidden = inWorld;
        el('play-state').hidden = !inWorld;
        el('play-state').dataset.phase = state.status === 'stopping' || state.reconnecting ? 'stopping' : 'playing';
        el('play-state-label').textContent = state.status === 'stopping' ? 'Leaving…' : state.reconnecting ? 'Reconnecting…' : guestWorld ? `In ${guestWorld}` : 'In Minecraft';
        el('play-state').title = el('play-state-label').textContent;
        el('leave-game').hidden = !inWorld;
        el('leave-game').disabled = state.status !== 'in-game';
        if (el('leave-game-label').textContent !== leaveLabel(guestWorld)) el('leave-game-label').textContent = leaveLabel(guestWorld);
        el('leave-game').title = leaveLabel(guestWorld);
        // The button starts play and opens its progress, so its press is counted by what it does now (2026-11-24): Play
        // together, View progress or Stop game. Mini's play button is counted the same way (miniState, mini-window.js).
        if (inWorld) delete el('invite').dataset.usage;
        else el('invite').dataset.usage = state.pid && state.status === 'error' ? 'invite-stop' : busy ? 'invite-progress' : 'invite';
        const inviteLabel = busy ? el('play-label').textContent : `Play together · ${state.name} joins your Minecraft world`;
        el('invite').setAttribute('aria-label', inviteLabel);
        el('invite').title = inviteLabel;
        // The line under the name never repeats the pill.
        el('status').textContent = inWorld ? '' : state.status === 'stopping' ? 'Leaving Minecraft'
            : state.status === 'error' && state.pid ? 'Game client still open' : state.gamePending && state.inviteProgress ? state.inviteProgress : busy ? 'Connecting to Minecraft' : '';
        el('status').hidden = !el('status').textContent;
        el('game-strip').hidden = state.status !== 'in-game';
        el('game-strip-text').textContent = state.reconnecting ? `${state.name} is reconnecting to the world…`
            : `${state.name} is in ${guestWorld || 'Minecraft'}. Press T in the game to chat there.`;
        // A short break (limit-guidance.js) offers no retry before play comes back.
        const restUntil = state.limit?.action === 'wait' ? Date.parse(state.limit.resetAt) : NaN, resting = restUntil > Date.now();
        // Shown again at the reset, by itself, in an app left open.
        clearTimeout(restTimer); restTimer = resting ? setTimeout(controls, Math.min(restUntil - Date.now() + 1000, 0x7fffffff)) : null;
        el('game-connect').hidden = needsUpdate() || busy || !state.worlds.some(eligible) || state.limit?.action === 'invite' || resting;
        // A world Aro could not join keeps an explicit, quieter retry.
        const joinFailed = !state.limit && Boolean(state.worlds.find((w) => w.id === state.selected)?.joinFailure);
        el('game-connect').textContent = joinFailed ? 'Try anyway' : state.playError || state.limit ? 'Try connecting again' : `Play with ${state.name}`;
        el('game-connect').className = joinFailed ? 'secondary wide' : 'primary wide';
        el('game-connect').disabled = !state.adult || busy || state.rechecking || !state.worlds.some((w) => w.id === state.selected && eligible(w));
        el('worlds').disabled = busy || state.rechecking;
        el('stop').hidden = state.status === 'in-game' || !busy && !state.rechecking;
        el('stop').disabled = state.status === 'stopping';
        // Hidden while Aro is in the world: Leave game is the sidebar's button then.
        el('stop').textContent = state.rechecking ? 'Cancel check' : state.pid && state.status === 'error' ? 'Stop game' : 'Cancel invite';
        input.disabled = !state.adult;
        // A reply still on its way blocks a new turn; a failed one does not, so a message that keeps
        // failing (a refused or overlong reply) can be left behind instead of locking the chat.
        const awaitingReply = state.retry?.pending === true;
        attachments.setDisabled(!state.adult || !state.historyReady || awaitingReply || state.sending || state.loading);
        el('send-message').disabled = !state.adult || !state.historyReady || awaitingReply || state.sending || state.loading || attachments.busy() || input.value.trim().length > 4000 || (!input.value.trim() && !attachments.has());
        el('chat-retry').disabled = state.sending || state.loading;
        el('load-earlier').disabled = state.sending || state.loading || state.retry !== null;
        el('typing').hidden = !state.sending;
        renderGuide(); avatarState(); renderUpdate(); syncGuide();
        // Aro's view card under Play together keeps its place and is usable only while Aro is in the world;
        // there it shows a live picture of what Aro sees (view-card.js). It opens Mini, so it waits while an update installs.
        el('aro-view-open').disabled = !miniApi || state.status !== 'in-game' || !state.adult || updateRestarting || update?.state === 'installing';
        window.AroViewCard?.update({ inGame: state.status === 'in-game', enabled: !el('aro-view-open').disabled, name: state.name, preview: state.livePreview });
        reportMini();
        if (el('game-dialog').open && [el('game-connect'), el('stop')].includes(focused) && (focused.hidden || focused.disabled)) {
            const next = [el('game-connect'), el('stop')].find(button => !button.hidden && !button.disabled);
            (next || el('game-close')).focus();
        }
    }
    // The conversation keeps its end in view; while it is still empty, How to play keeps its top in view.
    function bottom() { el('chat-scroll').scrollTop = state.messages.length || !onboarding?.isOpen?.() ? el('chat-scroll').scrollHeight : 0; }
    // Aro's paragraphs become stacked bubbles, as in the chat reference (owner pick 2026-10-21); the
    // player's text stays one bubble. A half-revealed paragraph break is not shown as a blank line.
    function paragraphs(text, role) {
        if (role !== 'assistant') return [text];
        const parts = text.split(/\n\s*\n/);
        parts[parts.length - 1] = parts.at(-1).replace(/\s+$/, '');
        const shown = parts.filter(Boolean);
        return shown.length ? shown : [''];
    }
    function fillBubbles(entry, text, role) {
        const parts = paragraphs(text, role), list = entry.bubbles;
        while (list.children.length > parts.length) list.children[list.children.length - 1].remove();
        parts.forEach((part, index) => {
            let bubble = list.children[index];
            if (!bubble) { bubble = document.createElement('p'); bubble.className = 'bubble'; list.append(bubble); }
            // Appending preserves an in-progress selection in the revealed prefix.
            const node = bubble.firstChild;
            if (node?.nodeType === 3 && part.startsWith(node.data)) { if (part.length > node.length) node.appendData(part.slice(node.length)); }
            else if (bubble.textContent !== part) bubble.textContent = part;
        });
        const first = list.children[0];
        if (first.hidden !== !text) first.hidden = !text;
    }
    const reveal = window.createReplyReveal({
        onUpdate(id, value, complete) {
            const entry = messageRows.get(id); if (!entry) return;
            fillBubbles(entry, value, 'assistant');
            entry.row.dataset.revealing = String(!complete);
            if (followBottom) bottom();
        },
        onFinish(_id, text) { el('chat-announcement').textContent = text; }
    });
    function revealReply(message) {
        if (!message || message.role !== 'assistant') return;
        reveal.start(message.id, message.text, !reducedMotion.matches && !document.hidden && !dialogOpen() && followBottom);
    }
    function resizeInput() {
        input.rows = 1;
        input.rows = Math.min(6, Math.max(1, Math.ceil((input.scrollHeight - 14) / 22)));
    }
    let followBottom = true;
    el('chat-scroll').addEventListener('scroll', () => {
        const scroll = el('chat-scroll');
        followBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48;
        if (!followBottom) reveal.finish();
    });
    document.addEventListener('selectionchange', () => {
        if (window.getSelection?.()?.toString()) reveal.finish();
    });
    window.addEventListener('resize', () => { resizeInput(); if (followBottom) bottom(); });
    // Aro's face (companion-avatar.js paints the saved look's head once per look) on the title, the
    // typing row, each group's last Aro row and the world lines.
    let face = '';
    function paintFace(image) { if (face && image && image.src !== face) image.src = face; }
    function paintFaces() {
        paintFace(el('chat-title-face')); paintFace(el('typing-face'));
        for (const entry of messageRows.values()) paintFace(entry.face);
    }
    figure?.onFace?.((url) => { face = url; paintFaces(); reportMini(); resumeRating(); });
    // A centered time before the first message and after an hour or more without one, as "Today 9:41 AM".
    const HOUR = 3600000;
    const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
    const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
    const fullDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const timeOf = (message) => { const at = Date.parse(message.at); return Number.isFinite(at) ? at : Date.now(); };
    function timeLabel(at, now = new Date()) {
        const date = new Date(at), start = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
        const days = Math.round((start(now) - start(date)) / 86400000);
        const day = days === 0 ? 'Today' : days === 1 ? 'Yesterday' : (date.getFullYear() === now.getFullYear() ? monthDay : fullDay).format(date);
        return `${day} ${clock.format(date)}`;
    }
    function messageRow(message) {
        const row = document.createElement('article');
        const time = document.createElement('time'); time.className = 'chat-time'; time.hidden = true;
        const body = document.createElement('div'); body.className = 'message-body';
        const content = document.createElement('div'); content.className = 'message-content';
        const images = document.createElement('div'); images.className = 'message-images'; images.hidden = true;
        const bubbles = document.createElement('div'); bubbles.className = 'bubbles';
        const status = document.createElement('span'); status.className = 'message-state';
        content.append(images, bubbles, status);
        const entry = { row, time, images, bubbles, status, imageKey: '', entering: false };
        if (message.role === 'assistant') {
            // Aro's face beside a group's last row (styles.css); with one companion, no name over each group.
            entry.face = document.createElement('img'); entry.face.className = 'chat-face'; entry.face.alt = ''; paintFace(entry.face);
            body.append(entry.face, content); row.append(time, body);
            entry.rate = rateButtons(message.id); entry.copy = copyButton(message.id); content.append(entry.rate, entry.copy);
        } else { body.append(content); row.append(time, body); }
        return entry;
    }
    // 👍/👎 under Aro's newest reply (owner decision 2026-10-22, usage-events.js): only the choice is sent,
    // never the reply. One rating per reply in this run.
    // The thumb and star icons are drawn by styles.css.
    const rated = new Map();
    function rateButtons(id) {
        const box = document.createElement('div'); box.className = 'message-rate'; box.hidden = true;
        for (const [value, label] of [['up', 'Good reply'], ['down', 'Bad reply']]) {
            const button = document.createElement('button'); button.type = 'button'; button.className = 'rate-button';
            button.dataset.value = value; button.title = label; button.setAttribute('aria-label', label); button.setAttribute('aria-pressed', 'false');
            button.addEventListener('click', () => {
                if (rated.has(id)) return;
                rated.set(id, value); paintRate(box, id);
                void api.trackUsage?.('chat_rating', { value })?.catch(() => {});
            });
            box.append(button);
        }
        return box;
    }
    // Copies a reply's text. The page has no clipboard permission (main.js denies them all), so it
    // copies a selection, which a click allows.
    function copyButton(id) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'message-copy';
        button.title = 'Copy'; button.setAttribute('aria-label', 'Copy reply');
        button.addEventListener('click', () => {
            const text = state.messages.find(message => message.id === id)?.text;
            if (!text) return;
            const field = document.createElement('textarea'); field.value = text; field.setAttribute('readonly', '');
            field.className = 'visually-hidden'; document.body.append(field); field.select();
            const copied = document.execCommand('copy'); field.remove(); button.focus();
            if (!copied) return;
            button.dataset.copied = 'true'; button.setAttribute('aria-label', 'Copied');
            setTimeout(() => { delete button.dataset.copied; button.setAttribute('aria-label', 'Copy reply'); }, 1500);
        });
        return button;
    }
    function paintRate(box, id) {
        const value = rated.get(id);
        for (const button of box.children) {
            const on = button.dataset.value === value;
            button.setAttribute('aria-pressed', String(on)); button.disabled = Boolean(value) && !on;
        }
    }
    // After real play, a 1-5 rating of it (live only, never saved; usage-events.js).
    // The Aro Discord community opens in the browser (main picks and checks the invitation).
    function openDiscord() { void api.openDiscord?.().then((result) => { if (result && !result.ok) notice(result.error); }).catch(() => {}); }
    // After real play, the 1-5 rating opens in a window of its own (owner 2026-11-10: in the chat it was missed). This
    // window only says that a play of 2+ minutes ended, however it ended (Leave game, Aro left, the daily limit, an error);
    // src/main/rating-window.js keeps the owed rating until it may show, never over the game: once the played world
    // closed, or while the world stays open, once the player is in this window (owner 2026-11-22). A rating still owed
    // when the app closed is asked once in the next run ('resume'). The rating window also offers Discord and, after the
    // account's first real play, "Had fun? Invite a friend" with the player's own link, once (owner decisions 2026-11-02
    // and 2026-11-05: it follows the rating, never beside it). Only the account keeps completion and the owed note.
    const RATING_MIN_PLAY = 2 * 60 * 1000;
    const ratingApi = window.aroRating;
    function ratingValue() {
        const invite = state.invitePromptSeen ? null : window.CompanionAccount?.invite?.();
        return { name: state.name, face, invite: invite?.url ?? null };
    }
    function askRating(playedMs) {
        if (state.playRatingDone || !state.historyReady || !(playedMs >= RATING_MIN_PLAY)) return;
        void ratingApi?.action('open', ratingValue())?.catch(() => {});
    }
    // Playing again with Aro closes an unanswered rating, so it never covers the game.
    function closeRating() { void ratingApi?.action('close')?.catch(() => {}); }
    // Once per page, when the chat is ready and Aro's face drawn (or after a while without it).
    let ratingResumed = false;
    function resumeRating() {
        if (ratingResumed || !state.historyReady || state.playRatingDone) return;
        ratingResumed = true;
        void ratingApi?.action('resume', ratingValue())?.catch(() => {});
    }
    // Lines in this run's chat only, never saved: Aro joining or leaving the world, and the reminders
    // that Aro is an AI (safety-reminders.js; every 3 hours, with a break for 16-17).
    const EVENT_LINES = Object.freeze({
        joined: (name) => `${name} joined your world`, left: (name) => `${name} left your world`,
        'reminder-start': (name) => `Heads up: I’m ${name}, an AI.`,
        'reminder-ai': () => 'Just a reminder: I’m an AI.',
        'reminder-break': () => 'We’ve played for 3 hours. Good time for a break! I’m an AI.'
    });
    const reminders = window.createSafetyReminders?.({ onReminder: (kind) => worldLine(`reminder-${kind}`) });
    function eventRow() {
        const row = document.createElement('div'); row.className = 'chat-event';
        const image = document.createElement('img'); image.className = 'chat-face'; image.alt = ''; paintFace(image);
        const text = document.createElement('span'); row.append(image, text);
        return { row, face: image, text };
    }
    let worldLines = 0;
    function worldLine(kind) {
        if (!state.historyReady) return;
        state.messages.push({ id: `line:${++worldLines}`, role: 'event', kind, at: new Date().toISOString() });
        renderMessages(followBottom, true);
    }
    function renderMessages(scroll = true, animateNew = false) {
        const container = el('messages');
        const ids = new Set(state.messages.map(message => message.id));
        for (const [id, entry] of messageRows) if (!ids.has(id)) { entry.row.remove(); messageRows.delete(id); }
        // Groups: a run of one speaker's messages with no time or world line between them.
        let lastAt = null;
        const layout = state.messages.map((message, index) => {
            if (message.role === 'event') return { start: true };
            const at = timeOf(message), timed = lastAt === null || at - lastAt >= HOUR;
            lastAt = at;
            return { at, timed, start: timed || state.messages[index - 1]?.role !== message.role };
        });
        const newest = state.messages.findLast((message) => message.role === 'user' || message.role === 'assistant');
        inlineRetry = false;
        for (const [index, message] of state.messages.entries()) {
            let entry = messageRows.get(message.id);
            if (!entry) {
                entry = message.role === 'event' ? eventRow() : messageRow(message);
                if (message.role !== 'event' && animateNew && scroll && !reducedMotion.matches && !document.hidden) {
                    entry.entering = true;
                    const settle = () => { entry.entering = false; entry.row.classList.remove('message-enter'); };
                    entry.row.addEventListener('animationend', settle, { once: true });
                    entry.row.addEventListener('animationcancel', settle, { once: true });
                }
                messageRows.set(message.id, entry);
            }
            // Keep existing nodes and text selections. Only genuinely new arrivals move.
            if (container.children[index] !== entry.row) container.insertBefore(entry.row, container.children[index] ?? null);
            if (message.role === 'event') {
                const line = (EVENT_LINES[message.kind] ?? EVENT_LINES.left)(state.name);
                if (entry.text.textContent !== line) entry.text.textContent = line;
                continue;
            }
            const { row, time, status } = entry, place = layout[index];
            const className = ['chat-row message', message.role, place.start && 'group-start', (layout[index + 1]?.start ?? true) && 'group-end',
                place.timed && 'has-time', entry.entering && 'message-enter'].filter(Boolean).join(' ');
            if (row.className !== className) row.className = className;
            const stamp = place.timed ? timeLabel(place.at) : '';
            if (time.textContent !== stamp) { time.textContent = stamp; time.setAttribute('datetime', new Date(place.at).toISOString()); }
            if (time.hidden !== !stamp) time.hidden = !stamp;
            row.setAttribute('aria-label', message.role === 'user' ? 'You' : state.name);
            row.dataset.messageId = message.id;
            if (!reveal.isActive(message.id)) fillBubbles(entry, message.text, message.role);
            const imageKey = JSON.stringify(message.attachments ?? []);
            if (entry.imageKey !== imageKey) {
                entry.imageKey = imageKey; entry.images.replaceChildren();
                for (const attachment of message.attachments ?? []) {
                    const image = document.createElement('img'); image.src = attachment.dataUrl; image.alt = attachment.name;
                    image.addEventListener('load', () => { if (followBottom) bottom(); }, { once: true });
                    entry.images.append(image);
                }
                entry.images.hidden = !message.attachments?.length;
            }
            status.hidden = message.state === 'complete';
            status.dataset.state = message.state;
            const label = message.state === 'pending' ? 'Sending…' : 'Reply interrupted';
            const retryHere = message.state !== 'pending' && message.state !== 'complete' && state.retry?.request_id === message.request_id && !state.retry.pending;
            if (status.dataset.label !== label || status.dataset.retry !== String(retryHere)) {
                status.dataset.label = label; status.dataset.retry = String(retryHere); status.textContent = label;
                if (retryHere) {
                    const again = document.createElement('button'); again.type = 'button'; again.className = 'text-button message-retry'; again.textContent = 'Try again';
                    again.addEventListener('click', () => el('chat-retry').click());
                    const dot = document.createElement('span'); dot.textContent = ' · '; dot.setAttribute('aria-hidden', 'true');
                    status.append(dot, again);
                }
            }
            if (retryHere) inlineRetry = true;
            if (entry.rate) {
                const rateable = message === newest && message.state === 'complete';
                if (entry.rate.hidden === rateable) entry.rate.hidden = !rateable;
                // Only the newest reply's Copy is a Tab stop, so the keyboard path to the composer stays short.
                entry.copy.tabIndex = message === newest ? 0 : -1;
                paintRate(entry.rate, message.id);
            }
        }
        placeRetry();
        el('welcome').hidden = !state.historyReady || state.messages.length > 0;
        greet();
        el('load-earlier').hidden = state.before === null;
        if (scroll) bottom();
    }
    // The name is written Aro, capitalized like a person's name (owner decision 2026-10-25, reversing the
    // lowercase "aro" of 2026-10-19 and 2026-10-21). A service still pinned to the lowercase character
    // file sends "aro", which shows as Aro too.
    const displayName = name => (String(name).toLowerCase() === 'aro' ? 'Aro' : name);
    function showName(name) {
        state.name = displayName(name);
        el('companion-name').textContent = state.name;
        el('chat-title-name').textContent = state.name; el('typing-name').textContent = state.name;
        input.placeholder = `Message ${state.name}…`;
    }
    // The account's name for Aro (the Name field in Customize your Aro) shows here at once; in the game it starts
    // with the next game.
    async function refreshName() {
        let character = null;
        try { character = await api.getCharacter?.(); } catch { return; }
        if (!character || !('name' in character) || displayName(character.name ?? 'Aro') === state.name) return;
        showName(character.name ?? 'Aro'); controls(); renderMessages(false);
    }
    function acceptPage(page, earlier = false) {
        showName(page.name);
        const merged = new Map((earlier ? [...page.messages, ...state.messages] : [...state.messages, ...page.messages]).map((m) => [m.id, m]));
        state.messages = [...merged.values()];
        if (earlier || !state.historyReady) state.before = page.before;
    }
    // A sign-in or sign-out: never keep showing the previous account's messages (a shared PC) or
    // merge them into the next account's conversation.
    function resetConversation() {
        closeRating();
        conversationEpoch++;
        clearTimeout(pendingTimer); pendingTimer = null; pendingChecks = 0;
        reveal.finish();
        Object.assign(state, { messages: [], before: null, retry: null, retryEarlier: false, historyReady: false });
        rated.clear();
        renderMessages(false); chatError();
    }
    async function loadHistory(earlier = false) {
        if (state.loading || !state.adult || (earlier && state.retry)) return;
        state.loading = true; controls();
        clearTimeout(pendingTimer); pendingTimer = null;
        const scroll = el('chat-scroll'), previousHeight = scroll.scrollHeight, previousTop = scroll.scrollTop;
        const epoch = conversationEpoch;
        let stale = false;
        try {
            const page = await api.getConversation(earlier ? state.before : null);
            if (epoch !== conversationEpoch) { stale = true; return; }
            if (!page.ok) { state.retryEarlier = earlier; chatError(page.error); return; }
            const wasPending = state.retry?.pending === true, firstPage = !state.historyReady;
            acceptPage(page, earlier); state.historyReady = true; state.retryEarlier = false;
            if (firstPage) setTimeout(resumeRating, face ? 0 : 3000);
            if (!earlier) {
                const last = page.messages.at(-1);
                state.retry = last?.role === 'user' && last.state !== 'complete'
                    ? { request_id: last.request_id, text: last.text, ...imageFields(last), pending: last.state === 'pending' } : null;
                if (state.retry?.pending) {
                    chatError('Your reply is on its way.', true);
                    if (pendingChecks++ < 20) pendingTimer = setTimeout(() => loadHistory(), 2000);
                } else if (state.retry) chatError('Reply interrupted. Try again, or send a new message.');
                else {
                    chatError();
                    pendingChecks = 0;
                    if (wasPending && last?.role === 'assistant') react('reply');
                    else if (firstPage) react('greeting', 1400);
                }
            } else chatError();
            renderMessages(!earlier && followBottom, wasPending);
            if (wasPending && !earlier && !state.retry) revealReply(page.messages.at(-1));
            if (earlier) scroll.scrollTop = previousTop + scroll.scrollHeight - previousHeight;
        } catch {
            if (epoch !== conversationEpoch) stale = true;
            else { state.retryEarlier = earlier; chatError('Couldn’t load your conversation. Try again.'); }
        } finally {
            state.loading = false; controls();
            // The account changed while this page was loading: load the new account's conversation.
            if (stale && state.adult) void loadHistory();
        }
    }
    async function send(request = null) {
        if (state.sending || state.loading || !state.adult || !state.historyReady || (!request && (state.retry?.pending || attachments.busy()))) return;
        const retry = request !== null;
        if (!retry && input.value.trim().length > 4000) return;
        request ??= { request_id: crypto.randomUUID(), text: input.value.trim(), attachments: attachments.get() };
        request = { request_id: request.request_id, text: request.text, ...imageFields(request) };
        if (!request.text && !request.attachments?.length) return;
        if (!retry) reminders?.chat();
        reveal.finish();
        if (document.activeElement === input || document.activeElement === el('send-message') || document.activeElement === el('chat-retry')) input.focus();
        state.sending = true; state.retry = request; chatError(); react(null);
        if (!retry) { input.value = ''; input.rows = 1; attachments.clear(); }
        const id = `${request.request_id}:user`;
        const previous = state.messages.find((m) => m.id === id);
        if (previous) previous.state = 'pending';
        else state.messages.push({ id, request_id: request.request_id, role: 'user', text: request.text, ...imageFields(request), state: 'pending' });
        renderMessages(true, true); controls(); bottom();
        let reply = null;
        const epoch = conversationEpoch;
        try {
            const page = await api.sendMessage(request);
            if (epoch !== conversationEpoch) return;
            if (!page.ok && page.rejected) {
                state.messages = state.messages.filter(message => message.id !== id); state.retry = null;
                input.value = [request.text, input.value].filter(Boolean).join('\n');
                attachments.restore(request.attachments ?? [], input.value.length > 4000 ? 'Your draft is over 4,000 characters. Shorten it to send.' : page.error); resizeInput();
                return;
            }
            if (!page.ok) throw new Error(page.error);
            acceptPage(page); state.retry = null;
            reply = page.messages.findLast(message => message.role === 'assistant' && message.request_id === request.request_id);
            if (reply) react('reply');
        } catch (error) {
            if (epoch !== conversationEpoch) return;
            const failed = state.messages.find((m) => m.id === id); if (failed) failed.state = 'failed';
            chatError(error.message || 'Couldn’t reach Aro. Try again.');
        } finally {
            state.sending = false; controls(); renderMessages(followBottom, true);
            if (reply) revealReply(reply);
        }
    }
    function renderWorlds() {
        if (!state.worlds.some((w) => w.id === state.selected)) state.selected = null;
        const available = state.worlds.filter(eligible);
        if (!state.selected && available.length === 1) state.selected = available[0].id;
        if (!state.selected && state.worlds.length === 1) state.selected = state.worlds[0].id;
        const fieldset = el('worlds'); fieldset.replaceChildren();
        for (const world of state.worlds) {
            const row = document.createElement('label'); row.className = 'world-row';
            const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'world'; radio.value = world.id;
            radio.checked = world.id === state.selected;
            radio.addEventListener('change', () => { if (state.selected !== world.id) clearInviteContext(); state.selected = world.id; controls(); });
            const label = document.createElement('span'); label.textContent = world.motd || 'Minecraft world';
            const detail = document.createElement('small'); detail.textContent = supported(world)
                ? (world.joinFailure ? world.joinFailure.title
                    : world.playSupport?.status && world.playSupport.status !== 'supported' ? `Java ${world.playSupport.version} · ${world.playSupport.status === 'experimental' ? 'Preview' : 'Compatible'}` : '')
                : world.host !== '127.0.0.1' ? 'Remote world · Not supported' : world.versionStatus === 'pending' ? 'Checking world…'
                    : world.version?.name ? `Java ${world.version.name} · Needs setup` : 'Version needs checking';
            if (detail.textContent) label.append(detail);
            row.append(radio, label); fieldset.append(row);
        }
        el('worlds-empty').hidden = state.worlds.length !== 0;
        el('invite-hint').hidden = state.worlds.length === 0;
        controls();
    }
    function openBackupConfirm() {
        el('backup-confirm-copy').textContent = `${state.name} can break and place blocks, including in Survival. Changes cannot be undone. Back up your world first.`;
        el('backup-confirm-check').checked = false; el('backup-confirm-button').disabled = true; el('backup-confirm-error').hidden = true;
        open('backup-confirm');
    }
    let inviteNemesis = false;
    el('nemesis-mode').addEventListener('change', avatarState);
    // Who plays (#530), on the Customize page: the player's own Aro or Nemesis. Nemesis takes the place of the
    // player's name, play style and personality, which stay as written, dimmed. The switch can always be pressed
    // (owner 2026-11-24): it is read at the next Play together (inviteNemesis), so while a game of the other kind runs
    // one line says the choice waits for the next time Aro joins.
    function showMode() {
        const nemesis = el('nemesis-mode').checked === true;
        for (const [id, on] of [['aro-mode-mine', !nemesis], ['aro-mode-nemesis', nemesis]]) el(id).setAttribute('aria-checked', String(on));
        el('aro-mode-note').hidden = !nemesis;
        const later = gameBusy() && state.sessionNemesis !== null && state.sessionNemesis !== nemesis;
        const nextText = later ? `Applies the next time ${state.name} joins.` : '';
        if (el('aro-mode-next').textContent !== nextText) el('aro-mode-next').textContent = nextText;
        el('aro-mode-next').hidden = !later;
        el('aro-page').dataset.mode = nemesis ? 'nemesis' : 'mine';
        for (const id of ['creator-aro-name-row', 'creator-texts']) el(id).inert = nemesis;
    }
    for (const [id, nemesis] of [['aro-mode-mine', false], ['aro-mode-nemesis', true]]) {
        el(id).addEventListener('click', () => {
            const toggle = el('nemesis-mode');
            if (toggle.checked === nemesis) return;
            toggle.checked = nemesis;
            toggle.dispatchEvent(new Event('change'));
        });
    }
    async function join({ mini = false } = {}) {
        if (needsUpdate()) { controls(); open('game-dialog'); return; }
        if (!state.adult || !state.worlds.some(world => world.id === state.selected && eligible(world)) || gameBusy() || state.rechecking) return;
        const epoch = ++state.gameEpoch;
        const worldId = state.selected, identity = selectedWorldIdentity();
        clearInviteContext(); state.inviteWorldId = worldId; state.inviteStage = ''; state.playError = ''; state.playOutcome = ''; state.limit = null;
        inviteStartedAt = Date.now(); clearTimeout(slowTimer); slowTimer = null; inviteStep('press');
        state.gamePending = true; state.gameProblem = false; state.sessionNemesis = inviteNemesis;
        if (!mini) open('game-dialog');
        notice(); controls();
        try {
            const result = await (inviteNemesis ? api.invite(worldId, 'nemesis') : api.invite(worldId));
            if (selectedWorldIdentity() !== identity) return;
            if (epoch === state.gameEpoch && result?.ok === false) {
                if (result.code === 'backup-confirmation-required') {
                    openBackupConfirm();
                } else if (result.limit) {
                    state.limit = result.limit; state.gameProblem = true; notice(result.limit.detail);
                } else if (result.joinFailure) {
                    // A world Aro cannot join (join-failure.js): the guide says why (the next world list carries it too).
                    const failed = state.worlds.find((value) => value.id === worldId);
                    if (failed) failed.joinFailure = { ...result.joinFailure };
                    state.gameProblem = true; state.playError = ''; notice(result.error);
                } else { state.gameProblem = true; state.playError = result.error || 'Couldn’t join the world. Try again.'; notice(state.playError); }
            }
        } catch { if (epoch === state.gameEpoch && selectedWorldIdentity() === identity) { state.gameProblem = true; state.playError = 'Couldn’t join the world. Try again.'; notice(state.playError); } }
        finally {
            if (epoch === state.gameEpoch) { state.gamePending = false; state.inviteWorldId = null; state.inviteProgress = ''; }
            controls();
            if (mini && epoch === state.gameEpoch && state.gameProblem) open('game-dialog');
        }
    }
    async function leave() {
        state.playOutcome = state.status === 'in-game' ? 'left' : 'cancelled'; state.playError = ''; state.inviteStage = '';
        state.gameEpoch += 1; clearInviteContext(); state.inviteWorldId = null; state.gamePending = false; state.rechecking = false; state.status = 'stopping'; controls();
        const failed = text => { state.playOutcome = ''; state.playError = text || 'Couldn’t confirm the disconnect. Try again.'; notice(state.playError); };
        try { const result = await api.stop(); if (result?.ok === false) failed(result.error); }
        catch { failed(); }
        finally {
            try { showStatus(await api.getStatus()); } catch { state.status = 'error'; failed(); }
            controls();
        }
    }
    // From Aro Mini (mini) the same as the sidebar's button, except that inviting Aro keeps the
    // main window closed unless something needs the player there.
    function playTogether(mini = false) {
        if (state.status === 'stopping' || state.rechecking) return;
        if (gameBusy()) {
            if (state.status === 'in-game' || state.status === 'error' && state.pid) leave();
            else open('game-dialog');
            return;
        }
        if (needsUpdate()) { controls(); open('game-dialog'); return; }
        inviteNemesis = el('nemesis-mode').checked === true;
        const available = state.worlds.filter(eligible);
        if (available.length !== 1) { open('game-dialog'); return; }
        if (state.selected !== available[0].id) clearInviteContext();
        state.selected = available[0].id;
        // Aro could not join this world (or its game) this run: show why instead of failing the same way again.
        if (available[0].joinFailure) { controls(); open('game-dialog'); } else join({ mini });
    }
    el('invite').addEventListener('click', () => playTogether());
    // Leave game under the Watch card: at once, no question. When Aro is out, the focus goes to Play together, which takes
    // this button's place in the order.
    el('leave-game').addEventListener('click', () => {
        if (el('leave-game').disabled || state.status !== 'in-game') return;
        void leave().then(() => {
            const focused = document.activeElement;
            if (!el('invite').hidden && (!focused || focused === document.body || focused === el('leave-game'))) el('invite').focus();
        });
    });
    if (miniApi) {
        // Aro's view card opens Mini with the view already on (mini-window.js).
        el('aro-view-open').addEventListener('click', () => {
            if (el('aro-view-open').disabled) return;
            miniOpen = true;
            miniFace = '';
            void miniApi.action('open-view', miniState()).catch(() => { miniOpen = false; });
        });
        miniApi.onCommand((command) => {
            if (command === 'closed') miniOpen = false;
            else if (command === 'play' && !el('invite').disabled) playTogether(true);
            else if (command === 'update') void restartToUpdate();
        });
    }
    el('game-connect').addEventListener('click', () => join());
    el('backup-confirm').addEventListener('cancel', (event) => { event.preventDefault(); el('backup-confirm').close(); });
    el('backup-confirm-check').addEventListener('change', () => { el('backup-confirm-button').disabled = !el('backup-confirm-check').checked; });
    el('backup-confirm-cancel').addEventListener('click', () => el('backup-confirm').close());
    el('backup-confirm-button').addEventListener('click', async () => {
        el('backup-confirm-button').disabled = true; el('backup-confirm-error').hidden = true;
        try {
            const result = await api.confirmBackup();
            if (!result?.ok) throw new Error(result?.error);
            state.backupConfirmed = true; el('backup-confirm').close(); join();
        } catch (error) {
            el('backup-confirm-error').textContent = error.message || 'Couldn’t save your choice. Try again.'; el('backup-confirm-error').hidden = false;
            el('backup-confirm-button').disabled = !el('backup-confirm-check').checked;
        }
    });
    el('stop').addEventListener('click', leave);
    // The friend's world Aro is in as a guest (friends.js, tab.guest), for the play button and the status line.
    window.addEventListener('aro-friend-guest', (event) => { state.guest = event.detail ?? null; controls(); });
    el('game-close').addEventListener('click', () => el('game-dialog').close());
    function openConnectionHelp() {
        el('game-dialog').close(); open('settings-dialog');
        el('game-diagnostics').open = true; el('helper-state').focus();
    }
    el('play-connection-help').addEventListener('click', openConnectionHelp);
    // The start guide's World not showing? (onboarding.js) opens this dialog without inviting.
    // Like Play together, it reads My Aro or Rival now for the invite the dialog may start.
    window.addEventListener('aro-world-help', () => {
        if (gameBusy() || state.rechecking) return;
        inviteNemesis = el('nemesis-mode').checked === true; controls(); open('game-dialog');
    });
    // The port Minecraft shows in chat after Open to LAN, for a world neither the Helper nor LAN
    // discovery found. The main process checks the text and lists the world once it answers.
    el('play-port').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (state.portBusy) return;
        state.portBusy = true; el('play-port-add').disabled = true; el('play-port-status').hidden = true;
        try {
            const result = await api.addManualWorld(el('play-port-input').value);
            if (!result?.ok) throw new Error(result?.error || 'Couldn’t add that world. Try again.');
            el('play-port-input').value = '';
            if (Array.isArray(result.worlds)) state.worlds = result.worlds;
            if (state.selected !== result.worldId) clearInviteContext();
            state.selected = result.worldId; renderWorlds();
        } catch (error) {
            el('play-port-status').textContent = error.message || 'Couldn’t add that world. Try again.'; el('play-port-status').hidden = false;
        } finally { state.portBusy = false; el('play-port-add').disabled = false; }
    });
    el('settings-open').addEventListener('click', () => open('settings-dialog'));
    el('discord-open').addEventListener('click', openDiscord);
    // The pencil beside Aro's name (signed in only: names live with the account) opens the Customize page with the name
    // field selected (owner 2026-11-16).
    el('aro-rename').addEventListener('click', () => showSection('aro', { rename: true }));
    el('onboarding-open').hidden = !onboarding;
    // How to play is a checklist in the conversation, so Settings closes onto it.
    el('onboarding-open').addEventListener('click', () => {
        el('settings-dialog').close();
        void onboarding?.open();
    });
    // The account window opens with its name row shut and no old note in it.
    function openAccount() { el('account-name-row').open = false; el('call-name-status').hidden = true; open('account-dialog'); }
    el('account-open').addEventListener('click', openAccount);
    // Invite opens fresh: the seats left are read again, and Copy link takes the focus.
    function openFriends() { el('friends-status').hidden = true; open('friends-dialog'); el('friends-copy').focus(); window.CompanionAccount?.refresh?.(); }
    el('invite-friends-open').addEventListener('click', openFriends);
    el('play-guide-action').addEventListener('click', async () => {
        if (gameBusy() || state.rechecking) return;
        if (guideCommand?.startsWith('update-')) {
            await updateStep(guideCommand);
        } else if (guideCommand === 'setup') {
            openConnectionHelp();
        } else if (guideCommand === 'account') {
            el('game-dialog').close(); openAccount(); window.CompanionAccount?.refresh?.();
        } else if (guideCommand === 'discord') {
            el('game-dialog').close(); openDiscord();
        } else if (guideCommand === 'share-start') {
            await friendShareCall('startFriendShare', friendShareView()?.refusal);
        } else if (guideCommand === 'recheck') {
            const epoch = ++state.gameEpoch, selected = state.selected;
            state.rechecking = true; state.playError = ''; controls();
            try {
                const result = await api.recheckWorld(selected);
                if (epoch !== state.gameEpoch) return;
                if (!result.ok) state.playError = result.error || 'Couldn’t check this world. Try again.';
                else if (result.worlds) state.worlds = result.worlds;
            } catch { if (epoch === state.gameEpoch) state.playError = 'Couldn’t check this world. Try again.'; }
            finally { if (epoch === state.gameEpoch) { state.rechecking = false; renderWorlds(); } }
        }
    });
    el('play-guide-alt').addEventListener('click', () => {
        if (!guideAltCommand || gameBusy()) return;
        if (guideAltCommand.startsWith('update-')) void updateStep(guideAltCommand);
        // Just me: today's e4mc guide, for this world (the next world asks again).
        if (guideAltCommand === 'share-decline') { state.shareDeclined = shareKey(friendShareView()?.refusal); renderGuide(); syncGuide(); }
    });
    el('play-share-stop').addEventListener('click', () => { void friendShareCall('stopFriendShare', shareCard); });
    el('play-relay').addEventListener('click', () => {
        void friendShareCall('startFriendShare', relayTargetFor(state.worlds.find((world) => world.id === state.selected)));
    });
    el('play-share-again').addEventListener('click', () => { void friendShareCall('startFriendShare', shareCard); });
    // Copies the line for friends. The page has no clipboard permission (main.js denies them all), so it copies the
    // selected hidden field, which a click allows, and Copied shows on the button for a moment.
    el('play-share-copy').addEventListener('click', () => {
        const field = el('play-share-text'), button = el('play-share-copy');
        if (!field.value || typeof document.execCommand !== 'function') return;
        field.select();
        const copied = document.execCommand('copy'); button.focus();
        if (!copied) return;
        button.textContent = 'Copied';
        clearTimeout(shareCopiedTimer);
        shareCopiedTimer = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
    });
    async function updateStep(command) {
        if (command === 'update-restart') { await restartToUpdate(); return; }
        if (updateRetrying) return;
        updateRetrying = true; controls();
        try {
            const result = await api.updateAction(command === 'update-download' ? 'download' : 'retry');
            if (!result?.ok) notice(result?.error || 'Couldn’t download the update. Try again.');
        } catch { notice('Couldn’t download the update. Try again.'); }
        finally { updateRetrying = false; controls(); }
    }
    // An approval the account window found opens the free beta: the invite guidance is done.
    window.addEventListener('companion-invite-redeemed', () => {
        if (state.limit?.action === 'invite') { state.limit = null; state.gameProblem = false; notice(); controls(); }
    });
    function renderTheme() {
        for (const value of ['dark', 'light', 'system']) el(`theme-${value}`).checked = (state.themePending || state.theme) === value;
        el('theme-picker').setAttribute('aria-busy', String(state.themeSaving));
    }
    for (const value of ['dark', 'light', 'system']) {
        el(`theme-${value}`).addEventListener('change', async () => {
            if (!el(`theme-${value}`).checked) return;
            if (state.themeSaving) { renderTheme(); return; }
            state.themeSaving = true; state.themePending = value; renderTheme();
            el('theme-error').hidden = true;
            try {
                const result = await api.setTheme(value);
                if (!result.ok) throw new Error(result.error);
                state.theme = result.settings.theme;
            } catch {
                el('theme-error').textContent = 'Couldn’t save appearance. Try again.';
                el('theme-error').hidden = false;
            } finally { state.themeSaving = false; state.themePending = null; renderTheme(); }
        });
    }
    el('settings-close').addEventListener('click', () => el('settings-dialog').close());
    el('game-setup').addEventListener('click', () => { el('game-dialog').close(); open('settings-dialog'); });
    // The title bar shows the version Aro runs (#182). Every ready update offers Restart now (owner decision
    // 2026-10-22), in the banner and as the title bar icon; an urgent release asks for it. Otherwise the
    // update installs when the app closes. After Restart now the whole window says Aro is updating until
    // the installer's own window takes over (#185).
    function renderUpdate() {
        const ready = update?.state === 'ready', installing = updateRestarting || update?.state === 'installing';
        el('app-version').textContent = update?.current ? `v${update.current}` : '';
        el('app-version').hidden = !update?.current;
        el('update-banner').hidden = !ready;
        const name = update?.version ? `Aro ${update.version} is ready.` : 'An update is ready.';
        el('update-text').textContent = update?.urgent === true
            ? (gameBusy() ? 'An important update is ready. Stop Aro, then restart to install it.'
                : 'An important update is ready. Restart Aro to install it.')
            : (gameBusy() ? `${name} It installs when you close Aro.` : `${name} Restart now, or it installs when you close Aro.`);
        el('update-restart').disabled = gameBusy() || installing;
        const icon = el('update-icon'), label = gameBusy() ? `${name} It installs when you close Aro.` : `${name} Restart to update.`;
        icon.hidden = !ready;
        icon.dataset.urgent = String(update?.urgent === true);
        icon.title = label;
        icon.setAttribute('aria-label', label);
        const progress = el('update-progress');
        if (installing && !progress.open) progress.showModal();
        else if (!installing && progress.open) progress.close();
    }
    function setUpdate(value) {
        // The installer could not start: Aro stays open and says so.
        if (updateRestarting && value?.state === 'error') {
            updateRestarting = false;
            notice('Couldn’t start the update. Close Aro and open it again to try again.');
        }
        update = value; controls();
    }
    async function restartToUpdate() {
        if (updateRestarting) return;
        if (gameBusy()) { notice('Stop Aro before restarting to update.'); return; }
        updateRestarting = true; renderUpdate();
        const result = await api.restartToUpdate().catch(() => null);
        if (!result?.ok) { updateRestarting = false; notice(result?.error || 'Couldn’t restart Aro. Close it and open it again to update.'); renderUpdate(); }
    }
    el('update-restart').addEventListener('click', restartToUpdate);
    el('update-icon').addEventListener('click', restartToUpdate);
    el('update-progress').addEventListener('cancel', (event) => event.preventDefault());
    // Four sections in the main area: the chat, the Blueprints tab (blueprints.js), the Customize page
    // (aro-creator.js, #530) and the Friends tab (friends.js, F-friends-tab) while playing with friends is on. The
    // sidebar's buttons switch between them; the Aro wordmark goes back to the chat.
    const blueprints = window.AroBlueprints;
    const friendsTab = window.AroFriends;
    function showSection(name, { rename = false } = {}) {
        const view = name === 'blueprints' && blueprints ? 'blueprints' : name === 'aro' && creator ? 'aro'
            : name === 'friends' && friendsTab && !el('nav-friends').hidden ? 'friends' : 'chat';
        document.querySelector('.app-main').dataset.view = view;
        for (const [id, on] of [['nav-chat', view === 'chat'], ['nav-blueprints', view === 'blueprints'], ['nav-aro', view === 'aro'], ['nav-friends', view === 'friends']]) {
            if (on) el(id).setAttribute('aria-current', 'page'); else el(id).removeAttribute('aria-current');
        }
        if (view === 'blueprints') { blueprints.show(); el('blueprints-title').focus({ preventScroll: true }); }
        else blueprints?.hide();
        if (view === 'friends') { friendsTab.show(); el('friends-title').focus({ preventScroll: true }); }
        else friendsTab?.hide();
        el('aro-page').hidden = view !== 'aro';
        if (view === 'aro') {
            el('aro-page-title').focus({ preventScroll: true });
            void creator.showPage?.({ rename });
        }
        if (view === 'chat' && followBottom) bottom();
    }
    el('nav-chat').addEventListener('click', () => { showSection('chat'); input.focus(); });
    el('nav-blueprints').addEventListener('click', () => showSection('blueprints'));
    el('nav-friends').addEventListener('click', () => showSection('friends'));
    el('nav-aro').hidden = !creator;
    el('nav-aro').addEventListener('click', () => showSection('aro'));
    // After the Customize page saves, the sidebar's figure and Aro's name everywhere follow at once.
    creator?.onSaved?.((saved) => {
        void figure?.refresh();
        if (!saved?.name || displayName(saved.name) === state.name) return;
        // The sidebar, chat title, Play together and chat lines follow (as refreshName does after a rename).
        showName(saved.name); controls(); renderMessages(false);
    });
    // The Builds tour, once taken, is kept on the account (or for this run when signed out).
    blueprints?.onTourSeen(() => { void api.markBuildsTourSeen?.().catch(() => {}); });
    // The Friends tour likewise (friends.js).
    friendsTab?.onTourSeen(() => { void api.markFriendsTourSeen?.().catch(() => {}); });
    el('chat-home').addEventListener('click', () => { showSection('chat'); input.focus(); });
    el('composer').addEventListener('submit', (event) => { event.preventDefault(); send(); });
    input.addEventListener('input', () => {
        reveal.finish();
        if (reaction === 'celebrating') react(null);
        state.inputFocused = document.activeElement === input; resizeInput(); controls();
    });
    input.addEventListener('focus', () => { state.inputFocused = true; if (reaction === 'celebrating') react(null); avatarState(); });
    input.addEventListener('blur', () => { state.inputFocused = false; avatarState(); });
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
    });
    el('chat-retry').addEventListener('click', () => state.retry?.pending ? loadHistory()
        : state.retry ? send(state.retry) : loadHistory(state.retryEarlier));
    el('load-earlier').addEventListener('click', () => loadHistory(true));
    // The first account read only confirms the account the app started with: a conversation refused
    // before it reloads. A later sign-in or sign-out shows the new account's conversation instead.
    window.addEventListener('companion-account-changed', (event) => {
        state.limit = null;
        el('aro-rename').hidden = !(creator?.canRename?.() && event?.detail?.signedIn === true);
        if (event?.detail?.initial !== true) resetConversation();
        // Signing out starts again from the welcome screen, as the next start would (owner 2026-11-05).
        if (event?.detail?.signedIn !== true && !gameBusy()) backToWelcome();
        controls();
        if (state.adult && !state.historyReady) void loadHistory();
        if (event?.detail?.signedIn === true) void afterSignIn();
    });
    // Staging's account reset (staging-reset.js, owner request 2026-11-18): the account is new again but still signed in, so
    // the app goes back to its welcome screen as after a fresh install, and stays there until the player goes on (the
    // account's age would otherwise close it, applySettings). Get started then signs in at once and asks the name, the look
    // and How to play as for a new account.
    let freshStart = false;
    window.addEventListener('companion-account-reset', () => {
        state.limit = null; resetConversation();
        state.invitePromptSeen = false; state.playRatingDone = false;
        window.AroFriends?.resetTour?.();
        el('call-name-input').value = '';
        freshStart = true;
        backToWelcome(); controls();
    });
    // Preferences and confirmations come from the account once it answers (the PC stores none).
    function applySettings(settings) {
        if (!settings) return;
        if (!state.themeSaving && settings.theme) { state.theme = settings.theme; renderTheme(); }
        el('lan-toggle').checked = settings.lanDiscovery === true;
        if (!el('improve-aro-toggle').disabled) el('improve-aro-toggle').checked = settings.improveAro !== false;
        if (!el('live-preview-toggle').disabled && (settings.livePreview !== false) !== state.livePreview) {
            state.livePreview = settings.livePreview !== false; el('live-preview-toggle').checked = state.livePreview; controls();
        }
        dataNotice.pending = settings.dataNoticeSeen === false;
        window.AroBlueprints?.setTourSeen(settings.buildsTourSeen === true);
        window.AroFriends?.setTourSeen(settings.friendsTourSeen === true);
        state.invitePromptSeen = state.invitePromptSeen || settings.invitePromptSeen === true;
        state.playRatingDone = settings.playRatingDone === true;
        accountRead = accountRead || settings.accountReading !== true;
        showDataNotice();
        renderCallName(settings.callName);
        // Aro's name may have changed in game (set_my_name); the account's name shows here at once.
        void refreshName();
        state.backupConfirmed = settings.backupConfirmed === true;
        setAgeBand(settings.ageBand);
        if (settings.adultConfirmed === true && !state.adult && !freshStart) {
            state.adult = true;
            // An account that gave its age closes a first run still on its welcome screen. One signing in now goes on
            // from the sign-in (afterSignIn), so its waitlist and name steps still show, and an age step it reached
            // before the account was read goes on too.
            const screen = el('age-confirm').open ? el('age-confirm').dataset.screen : null;
            if (screen === 'age') void afterSignIn();
            if (screen && screen !== 'welcome') { controls(); return; }
            closeFirstRun();
            controls(); void firstRunSteps().then(() => loadHistory());
        }
        if (accountRead) releaseFirstRun();
    }
    // First run (owner decisions 2026-11-02 and 2026-11-03): Sign in, the browser sign-in, then what the account lacks.
    // The website asks the birthday, so a player never sees the age step here; it remains for a service without accounts
    // (smoke, tests). The birthday wheels (birthday-picker.js) give a date; only the age in whole years goes to the main
    // process, which keeps only its band; under 16 ends here.
    const AGE_INFO = 'We don’t save your birthday.';
    // 16 or 17: check with a parent or guardian first, as Tolan asks (owner decision 2026-10-21).
    const GUARDIAN_INFO = 'You’re 16 or 17, so please check with a parent or guardian before you play. Aro will remind you to take a break every 3 hours.';
    // Whole years from a YYYY-MM-DD birthday to today; 0 for anything that is not a past date.
    function ageFrom(birthday, now = new Date()) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday || '');
        if (!match) return 0;
        const [year, month, day] = match.slice(1).map(Number);
        if (month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) return 0;
        const before = now.getMonth() + 1 < month || (now.getMonth() + 1 === month && now.getDate() < day);
        return Math.max(0, now.getFullYear() - year - (before ? 1 : 0));
    }
    const FIRST_RUN_HEADINGS = { welcome: 'first-run-title', age: 'age-confirm-heading', signin: 'first-run-signin-heading', name: 'call-name-heading',
        waitlist: 'first-run-waitlist-heading', blocked: 'first-run-blocked-heading' };
    // The welcome video plays on the welcome screen only, and not with reduced motion (its poster shows).
    function firstRunVideo(play) {
        const video = el('first-run-video');
        if (typeof video?.play !== 'function') return;
        if (play && !reducedMotion.matches) void video.play()?.catch?.(() => {});
        else video.pause();
    }
    function firstRunScreen(name) {
        el('age-confirm').dataset.screen = name;
        firstRunVideo(name === 'welcome' && el('age-confirm').open);
        el('age-confirm').setAttribute('aria-labelledby', FIRST_RUN_HEADINGS[name]);
        for (const screen of Object.keys(FIRST_RUN_HEADINGS)) el(`first-run-${screen}`).hidden = screen !== name;
        if (name === 'age') { el('age-confirm-info').textContent = AGE_INFO; el('birthday-month')?.focus(); }
        if (name === 'welcome') el('first-run-start').focus();
        // The waiting screen keeps the focus off Open the browser again (pressed again and again before 2026-11-24).
        if (name === 'signin') { signInCopy(false); el('first-run-signin-info').hidden = true; el('first-run-signin-wait').hidden = false; el('first-run-signin-heading').focus({ preventScroll: true }); }
        if (name === 'waitlist') {
            el('first-run-waitlist-text').textContent = window.CompanionAccount?.waiting?.()?.queued ? 'You’re at the front of the list.' : 'We’ll email you when it’s your turn.';
            // Joined in the browser without an account (owner 2026-11-11): nothing to sign out of, so Sign in, for after the "You're in" mail.
            el('first-run-signout').textContent = window.CompanionAccount?.listed?.() ? 'Sign in' : 'Sign out';
            el('first-run-waitlist-discord').focus();
        }
        if (name === 'name') { if (!el('call-name-input').value) el('call-name-input').value = state.callName; el('call-name-input').focus(); }
    }
    // 16-17 (known from the age step or the account) gets the break reminder; a younger answer wins.
    function setAgeBand(band) {
        if (!['16_17', '18_plus'].includes(band) || state.ageBand === '16_17') return;
        state.ageBand = band; reminders?.setMinor(band === '16_17');
    }
    function openFirstRun() {
        open('age-confirm'); firstRunScreen('welcome'); el('first-run-start').focus();
        void api.setFirstRunChrome?.(true).catch(() => {});
    }
    // A later start (owner request 2026-11-04): the welcome screen waits for the startup account read, so a returning
    // player never sees it. A read that does not answer in time lets it open; a later answer still closes it (applySettings).
    const FIRST_RUN_HOLD_MS = 4000;
    let accountRead = false, firstRunHold = null;
    function holdFirstRun() { firstRunHold = setTimeout(releaseFirstRun, FIRST_RUN_HOLD_MS); }
    function releaseFirstRun() {
        if (firstRunHold === null) return;
        clearTimeout(firstRunHold); firstRunHold = null;
        if (!state.adult) { openFirstRun(); controls(); }
    }
    // The next account goes through the first run's steps as its own: the age, the name and the look belong to the account.
    function backToWelcome() {
        state.adult = false; signedIn = false; waitingForAge = false; firstRunEnding = false; firstRunFlow = null;
        dataNotice.ready = false; showDataNotice();
        if (el('account-dialog').open) el('account-dialog').close();
        if (el('age-confirm').open) firstRunScreen('welcome'); else openFirstRun();
    }
    function closeFirstRun() {
        if (!el('age-confirm').open) return;
        firstRunVideo(false);
        el('age-confirm').close();
        void api.setFirstRunChrome?.(false).catch(() => {});
    }
    el('age-confirm').addEventListener('cancel', (event) => event.preventDefault());
    // Chromium ignores preventDefault on an Escape without a user activation and closes the dialog,
    // which left the app disabled until a relaunch. closedby="none" keeps it open; if it closes
    // anyway before the age is confirmed, it comes back on the same step (under 16 stays blocked).
    // After the age step the sign-in and name steps come back too, until the first run ends, and the waitlist
    // screen while the account still waits.
    el('age-confirm').addEventListener('close', () => {
        const screen = el('age-confirm').dataset.screen;
        const keep = screen === 'waitlist' ? Boolean(window.CompanionAccount?.waiting?.() || window.CompanionAccount?.listed?.())
            : !state.adult || (!firstRunEnding && ['signin', 'name'].includes(screen));
        if (!keep) return;
        open('age-confirm'); firstRunScreen(screen || 'welcome');
    });
    el('birthday-value').addEventListener('input', () => {
        const age = ageFrom(el('birthday-value').value);
        el('age-confirm-info').textContent = age === 16 || age === 17 ? GUARDIAN_INFO : AGE_INFO;
    });
    el('first-run-start').addEventListener('click', () => { void signInStep(); });
    el('first-run-back').addEventListener('click', () => firstRunScreen('welcome'));
    el('first-run-signin-back').addEventListener('click', () => firstRunScreen('welcome'));
    // Open the browser again reopens the sign-in still waiting (its page, its loopback listener); Try again after a
    // failure starts a new one.
    el('first-run-reopen').addEventListener('click', () => { void signInStep({ reopen: !signInFailed }); });
    // The Terms and Privacy links (age step, data notice) open the website in the browser.
    for (const id of ['age-confirm', 'data-notice']) el(id).addEventListener('click', (event) => {
        const page = event.target?.closest?.('[data-legal]')?.dataset.legal;
        if (page) void api.accountAction?.(page).catch(() => {});
    });
    el('age-confirm-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = el('age-confirm-button'), info = el('age-confirm-info');
        if (button.disabled) return;
        const age = ageFrom(el('birthday-value').value);
        if (age < 1 || age > 120) { info.textContent = 'Choose your birthday.'; el('birthday-month')?.focus(); return; }
        button.disabled = true;
        try {
            const result = await api.confirmAdult(age);
            if (result.code === 'under-age') { firstRunScreen('blocked'); return; }
            if (!result.ok) { info.textContent = result.error || 'Couldn’t save your answer. Try again.'; return; }
            state.adult = true; freshStart = false; setAgeBand(age < 18 ? '16_17' : '18_plus');
            controls(); void afterAge();
        } catch { info.textContent = 'Couldn’t save your answer. Try again.'; }
        finally { button.disabled = false; }
    });
    // The browser sign-in (account-ui.js): it opens at once, and the first run goes on when the account is
    // linked (here, or through companion-account-changed while the browser has it). An account already linked
    // goes straight on; without account services (smoke, tests) the name step follows as before.
    async function signInStep({ reopen = false } = {}) {
        firstRunScreen('signin');
        const result = await window.CompanionAccount?.signIn?.({ reopen }) ?? { state: 'unavailable' };
        if (el('age-confirm').dataset.screen !== 'signin') return;
        if (result.state === 'unavailable') firstRunScreen(state.adult ? 'name' : 'age');
        else if (result.state === 'signed-in') await afterSignIn({ openWebsite: true });
        else if (result.state === 'failed') signInProblem(result.error);
    }
    // A failed sign-in says so: the browser may never have opened, so "Continue in your browser" would be wrong. Waiting,
    // the screen says what to do in the browser, shows a spinner and offers Open the browser again as a quiet link; failed,
    // Try again is the accent button.
    let signInFailed = false;
    function signInCopy(failed) {
        signInFailed = failed;
        el('first-run-signin-heading').textContent = failed ? 'Couldn’t sign in' : 'Continue in your browser';
        el('first-run-reopen').textContent = failed ? 'Try again' : 'Open the browser again';
        el('first-run-reopen').className = failed ? 'first-run-accent first-run-submit' : 'first-run-switch-link';
        el('first-run-reopen-row').dataset.failed = String(failed);
        el('first-run-signin-spinner').hidden = failed;
        el('first-run-signin-wait').hidden = failed;
    }
    function signInProblem(message, failed = true) {
        signInCopy(failed);
        el('first-run-signin-info').textContent = message || 'Couldn’t start signing in. Try again.';
        el('first-run-signin-info').hidden = false;
        // A note while it still waits (choose your birthday in the browser) takes the place of the waiting line.
        el('first-run-signin-wait').hidden = true;
    }
    window.addEventListener('companion-account-notice', (event) => {
        if (el('age-confirm').open && el('age-confirm').dataset.screen === 'signin') signInProblem(event?.detail?.message);
    });
    // An account brings its own name and look: the name step shows only when it has no name, and the
    // creator (firstRunSteps) only when it has no look. An account on the waitlist waits on its own screen
    // (owner 2026-11-02, as on the website) and goes on from there once it is let in (syncWaitlist).
    let linking = false, signedIn = false, waitingForAge = false;
    async function afterSignIn({ openWebsite = false } = {}) {
        if (linking || !el('age-confirm').open || !['signin', 'waitlist', 'age'].includes(el('age-confirm').dataset.screen)) return;
        linking = true; signedIn = true;
        const settings = await api.getSettings().catch(() => null);
        linking = false;
        if (settings) renderCallName(settings.callName);
        if (settings?.adultConfirmed === true) { state.adult = true; freshStart = false; setAgeBand(settings.ageBand); }
        // The age comes from the website (owner decision 2026-11-03: the app never asks it of a player): an account without
        // one gives its birthday in the browser, which holds Continue to Aro until then. A PC already linked to it has no
        // Continue to Aro to wait for, so its account page opens, and the account is read again when the player comes back.
        waitingForAge = !state.adult;
        if (!state.adult) {
            firstRunScreen('signin'); signInProblem('Choose your birthday in the browser to finish signing in.', false);
            if (openWebsite) window.CompanionAccount?.openWebsite?.();
            return;
        }
        if (window.CompanionAccount?.waiting?.()) { firstRunScreen('waitlist'); return; }
        if (state.callName) await finishFirstRun(); else firstRunScreen('name');
    }
    // After the age step: an account signed in this run goes on as after the sign-in; without account services
    // (smoke, tests) the name step follows.
    async function afterAge() { if (signedIn) await afterSignIn(); else firstRunScreen('name'); }
    // Every account read: an account on the waitlist sees the waitlist screen, on a later start too, and an
    // approval found while it waits (the account window reads again every few minutes) lets the first run go on.
    function syncWaitlist() {
        const waiting = Boolean(window.CompanionAccount?.waiting?.()), shown = el('age-confirm').open, screen = el('age-confirm').dataset.screen;
        if (waiting && state.adult && !(shown && ['signin', 'waitlist'].includes(screen))) {
            if (!shown) { open('age-confirm'); void api.setFirstRunChrome?.(true).catch(() => {}); }
            firstRunScreen('waitlist');
        } else if (shown && ((screen === 'waitlist' && !window.CompanionAccount?.listed?.()) || (screen === 'signin' && waitingForAge))) void afterSignIn();
    }
    window.addEventListener('companion-account-read', syncWaitlist);
    // The browser joined the waitlist instead of signing in (owner 2026-11-11, account-ui.js): the first run shows You're on the
    // list, as the website does, rather than Continue in your browser.
    window.addEventListener('companion-account-waitlisted', () => {
        if (el('age-confirm').open && el('age-confirm').dataset.screen === 'signin') firstRunScreen('waitlist');
    });
    window.addEventListener('focus', () => { if (waitingForAge && el('age-confirm').open) window.CompanionAccount?.refresh?.(); });
    // A new account read (account-ui.js) may change today's play, which Play together follows.
    window.aroAccountChanged = () => controls();
    el('first-run-waitlist-discord').addEventListener('click', () => el('discord-open').click());
    el('first-run-signout').addEventListener('click', () => {
        if (window.CompanionAccount?.listed?.()) void signInStep(); else window.CompanionAccount?.signOut?.();
    });
    // The name step (owner request 2026-10-21): what Aro calls the player, kept with the other settings.
    // It can be skipped; either way the first run ends and the creator follows. Only an error shows under it.
    let firstRunEnding = false;
    async function finishFirstRun() {
        // Once ended, it only closes the window again (an approval found later in the same run, on the waitlist screen).
        if (firstRunEnding) { closeFirstRun(); controls(); return; }
        firstRunEnding = true;
        closeFirstRun(); controls();
        void api.trackUsage?.('first_run_done')?.catch(() => {});
        await firstRunSteps(); await loadHistory(); input.focus();
    }
    el('call-name-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = el('call-name-button'), value = el('call-name-input').value.trim();
        if (button.disabled || firstRunEnding) return;
        if (value) {
            button.disabled = true;
            const result = await api.setCallName?.(value).catch(() => null);
            button.disabled = false;
            if (!result?.ok) {
                el('call-name-info').textContent = result?.error || 'Couldn’t save the name. Try again.'; el('call-name-info').hidden = false;
                el('call-name-input').focus(); return;
            }
        }
        await finishFirstRun();
    });
    el('call-name-skip').addEventListener('click', () => { void finishFirstRun(); });
    // The account window: the same name, changed or cleared (an empty field clears it). The sidebar shows it too.
    function renderCallName(name) {
        state.callName = typeof name === 'string' ? name : '';
        greet();
        window.CompanionAccount?.setCallName?.(state.callName);
        if (document.activeElement !== el('call-name-field')) el('call-name-field').value = state.callName;
    }
    el('call-name-setting').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = el('call-name-save'), note = el('call-name-status');
        if (button.disabled) return;
        button.disabled = true; note.hidden = true;
        const result = await api.setCallName?.(el('call-name-field').value.trim()).catch(() => null);
        button.disabled = false;
        note.textContent = result?.ok ? (result.settings?.callName ? `Saved. Aro will call you ${result.settings.callName}.` : 'Saved. Aro won’t use a name.')
            : result?.error || 'Couldn’t save the name. Try again.';
        note.hidden = false;
        if (result?.ok) renderCallName(result.settings?.callName);
    });
    // Send a report (Connection help): the main process gathers and sends it; this only shows how it went.
    el('report-send').addEventListener('click', async () => {
        el('report-send').disabled = true;
        el('report-status').textContent = 'Sending…';
        let result;
        try { result = await api.sendProblemReport(); } catch { result = null; }
        el('report-status').textContent = result?.ok ? 'Sent. Thank you!' : result?.error || 'Couldn’t send the report. Try again later.';
        el('report-send').disabled = false;
    });
    el('lan-toggle').addEventListener('change', async () => {
        const hadFocus = document.activeElement === el('lan-toggle');
        el('lan-toggle').disabled = true;
        el('lan-error').hidden = true;
        try {
            const result = await api.setLanDiscovery(el('lan-toggle').checked);
            if (!result.ok) { el('lan-toggle').checked = !el('lan-toggle').checked; el('lan-error').textContent = result.error || 'Couldn’t change discovery. Try again.'; el('lan-error').hidden = false; }
        } catch { el('lan-toggle').checked = !el('lan-toggle').checked; el('lan-error').textContent = 'Couldn’t change discovery. Try again.'; el('lan-error').hidden = false; }
        finally {
            el('lan-toggle').disabled = false;
            if (hadFocus && el('settings-dialog').open && document.activeElement === document.body) el('lan-toggle').focus();
        }
    });
    // "Improve Aro for everyone"; saved on the account like the other preferences.
    el('improve-aro-toggle').addEventListener('change', async () => {
        const toggle = el('improve-aro-toggle'), hadFocus = document.activeElement === toggle, wanted = toggle.checked;
        toggle.disabled = true; el('improve-aro-error').hidden = true;
        const result = await api.setImproveAro?.(wanted).catch(() => null);
        if (!result?.ok) { toggle.checked = !wanted; el('improve-aro-error').textContent = result?.error || 'Couldn’t change this setting. Try again.'; el('improve-aro-error').hidden = false; }
        toggle.disabled = false;
        if (hadFocus && el('settings-dialog').open && document.activeElement === document.body) toggle.focus();
    });
    // The view card's live picture (owner 2026-11-20): off from the card's own hide button, where a player meets it,
    // and back on (or off) with Settings' switch. The choice stays on the account; signed out, or on a server that
    // cannot keep it yet, for this run.
    async function setLivePreview(wanted) {
        const toggle = el('live-preview-toggle');
        toggle.disabled = true; el('live-preview-error').hidden = true;
        const result = await api.setLivePreview?.(wanted).catch(() => null);
        toggle.disabled = false;
        if (!result?.ok) {
            toggle.checked = state.livePreview;
            el('live-preview-error').textContent = result?.error || 'Couldn’t change this setting. Try again.'; el('live-preview-error').hidden = false;
            return false;
        }
        state.livePreview = wanted; toggle.checked = wanted;
        if (wanted) clearPreviewNotice();
        controls();
        return true;
    }
    el('live-preview-toggle').addEventListener('change', async () => {
        const toggle = el('live-preview-toggle'), hadFocus = document.activeElement === toggle, wanted = toggle.checked;
        // The switch is no button, so the click listener above never sees it: it reports its own press as on or off
        // (owner 2026-11-20), beside the card's hide button (aro-view-hide).
        if (await setLivePreview(wanted)) void api.trackUsage?.('ui_pressed', { target: wanted ? 'live-preview-on' : 'live-preview-off' })?.catch(() => {});
        if (hadFocus && el('settings-dialog').open && document.activeElement === document.body) toggle.focus();
    });
    // Hiding says where it comes back, since the switch is out of sight in Settings; the line goes after a while, or
    // when the preview is back.
    const PREVIEW_HIDDEN = 'Live preview hidden. Turn it back on in Settings.';
    const clearPreviewNotice = () => { if (el('notice').textContent === PREVIEW_HIDDEN) notice(); };
    el('aro-view-hide').addEventListener('click', async () => {
        if (!await setLivePreview(false)) return;
        notice(PREVIEW_HIDDEN); setTimeout(clearPreviewNotice, 10000);
        el('aro-view-open').focus({ preventScroll: true });
    });
    // Either button answers the banner with the switch as it is; Settings also shows Data controls.
    for (const id of ['data-notice-ok', 'data-notice-settings']) {
        el(id).addEventListener('click', () => {
            dataNotice.pending = false; showDataNotice();
            if (id === 'data-notice-settings') { open('settings-dialog'); el('data-controls').scrollIntoView({ block: 'nearest' }); }
            void api.answerDataNotice?.(el('improve-aro-toggle').checked).catch(() => null);
        });
    }
    function showStatus(status, initial = false) {
        const joined = !initial && status.state === 'in-game' && state.status !== 'in-game'
            && (state.gamePending || state.status === 'starting');
        // The chat notes Aro entering or leaving the world (not when the app opens mid-game); Leave
        // game passes through stopping, so the line waits for the state that follows it.
        const inWorld = status.state === 'in-game';
        const entered = !initial && inWorld && !state.inWorld;
        if (entered) worldLine('joined');
        else if (!initial && state.inWorld && !inWorld && status.state !== 'stopping') { worldLine('left'); askRating(Date.now() - state.inWorldSince); }
        if (inWorld && !state.inWorld) state.inWorldSince = Date.now();
        if (!initial && status.state === 'starting' && state.status !== 'starting') closeRating();
        if (status.state !== 'stopping') state.inWorld = inWorld;
        reminders?.setPlaying(inWorld);
        if (state.status !== status.state) {
            reactionRevision++;
            clearTimeout(reactionTimer); reactionTimer = null; reaction = null;
        }
        // A game this window did not start (the app opened mid-game) sets the switch to that game's Aro once. A game it
        // started already has its kind (join), so a later status never turns the switch back after the player changed it
        // for the next game (owner 2026-11-24).
        const known = state.sessionNemesis !== null;
        state.status = status.state; state.pid = status.pid ?? null;
        state.reconnecting = inWorld && status.reconnecting === true;
        if (gameBusy()) {
            if (status.mode === 'nemesis') state.sessionNemesis = true;
            else if (!known) state.sessionNemesis = false;
            if (!known && state.sessionNemesis && (inWorld || status.state === 'starting')) el('nemesis-mode').checked = true;
        }
        state.gameProblem = status.state === 'error';
        if (status.state === 'error' && status.guidance) { state.limit = status.guidance; state.playError = ''; notice(status.guidance.detail); }
        else if (status.state === 'error') { state.playError = status.detail || 'Game connection interrupted. You can keep chatting.'; notice(state.playError); }
        if (status.state === 'in-game') { state.playError = ''; state.limit = null; }
        // Entering the game closes the progress dialog: the strip above the composer says Aro is in the game.
        if (entered && el('game-dialog').open) el('game-dialog').close();
        if (joined) react('celebrating', 1800);
        controls();
    }
    if (!api) { chatError('Aro could not start. Please reopen the app.'); controls(); return; }
    const unsubscribe = [
        api.onWorldsChanged((worlds) => {
            const previous = selectedWorldIdentity(); state.worlds = worlds; renderWorlds();
            if (selectedWorldIdentity() !== previous) { clearInviteContext(); state.inviteWorldId = null; controls(); }
        }),
        api.onStatusChanged(showStatus),
        api.onNotice((value) => notice(value.message)),
        api.onHelperStateChanged((value) => { state.helper = value; el('helper-state').textContent = value.detail; renderGuide(); }),
        api.onInviteProgress((progress) => {
            if (!state.gamePending || state.inviteWorldId !== state.selected) return;
            const phases = { connecting: 'Connecting Aro…', joining: 'Joining your world…' };
            if (phases[progress.phase]) state.inviteProgress = phases[progress.phase];
            if (progress.phase === 'joining') state.inviteStage = 'joining';
            inviteStep(typeof progress.step === 'string' ? progress.step : progress.phase === 'joining' ? 'joining' : 'checks');
            controls();
        }),
        api.onLogLine((line) => { state.logs.push(line); state.logs = state.logs.slice(-50); el('log').textContent = state.logs.join('\n'); }),
        api.onUpdateStateChanged(setUpdate),
        ...(api.onSettingsChanged ? [api.onSettingsChanged(applySettings)] : [])
    ];
    window.addEventListener('beforeunload', () => {
        attachments.dispose();
        reveal.dispose();
        reminders?.dispose();
        reactionRevision++;
        clearTimeout(pendingTimer); clearTimeout(reactionTimer); clearTimeout(errorFace.timer);
        reducedMotion.removeEventListener?.('change', motionChanged);
        unsubscribe.forEach((fn) => fn());
    });
    async function init() {
        try {
            const [settings, worlds, status, helper, playSupport] = await Promise.all([api.getSettings(), api.listWorlds(), api.getStatus(), api.getHelperState(),
                api.getPlaySupport().catch(() => ({ mode: 'unavailable', serviceConfigured: false }))]);
            state.theme = settings.theme || 'system'; renderTheme();
            renderCallName(settings.callName);
            // The account may have confirmed the age (applySettings) while startup was still waiting:
            // this older snapshot never takes that back.
            state.adult = state.adult || settings.adultConfirmed === true;
            setAgeBand(settings.ageBand);
            state.backupConfirmed = state.backupConfirmed || settings.backupConfirmed === true;
            state.worlds = worlds; state.playSupport = playSupport; state.helper = helper;
            el('lan-toggle').checked = settings.lanDiscovery === true;
            el('improve-aro-toggle').checked = settings.improveAro !== false;
            state.livePreview = settings.livePreview !== false; el('live-preview-toggle').checked = state.livePreview;
            dataNotice.pending = settings.dataNoticeSeen === false;
        window.AroBlueprints?.setTourSeen(settings.buildsTourSeen === true);
        window.AroFriends?.setTourSeen(settings.friendsTourSeen === true);
            state.invitePromptSeen = settings.invitePromptSeen === true;
            state.playRatingDone = settings.playRatingDone === true;
            el('helper-state').textContent = helper.detail;
            state.logs = status.logs || []; el('log').textContent = state.logs.join('\n');
            showStatus(status, true); renderWorlds();
            if (state.adult) { await firstRunSteps(); await loadHistory(); }
            else if (settings.accountReading === true && !accountRead) holdFirstRun();
            else openFirstRun();
        } catch { chatError('Couldn’t open Aro. Please reopen the app.'); }
        controls();
    }
    init();
    api.getUpdateState().then(setUpdate).catch(() => {});
})();
