// The Friends tab (F-friends-tab, docs/multiplayer-launch-plan.md 2.1, decisions 17, 20, 21, 25): my worlds in the
// middle (the open one on top, opened up with Invite friends), friends on the right (requests, online and offline,
// each with their own Aro's face), a friend's open world with Join and Bring my Aro, and invites a friend sent.
// The main process owns every call (friends-service.js, saved-worlds.js); this only draws its state.
(() => {
    'use strict';
    const api = window.companion;
    const el = (id) => document.getElementById(id);
    const SHOWN_WORLDS = 5;
    let tab = null, visible = false, allWorlds = false, settings = null, toastTimer = null, inviteWorld = null, searchTimer = null, searchRun = 0;
    const hiddenInvites = new Set();
    const endedInvites = new Set(); // invites this window already ended by joining their world (sent once)
    // The first visit's spotlight tour (tour.js, F-friends-tour; owner 2026-11-17). seen comes from the account
    // (setTourSeen); until it answers, known is false and the tour waits.
    const tourState = { seen: false, known: false };
    let onTourSeen = () => {};
    const TOUR_STEPS = [
        { target: () => el('nav-friends'), text: 'This is Play with friends! We can play in each other’s worlds here.', pose: 'happy' },
        { target: () => document.querySelector('#fr-worlds .fr-now-primary, #fr-worlds .fr-row-action'),
            text: 'Open your world here and invite your friends.', pose: 'excited' },
        { target: () => el('fr-add'), text: 'Add friends by their nickname.', pose: 'thinking' },
        { target: () => document.querySelector('#fr-cards .fr-card-join') ?? el('fr-panel'),
            text: 'When a friend opens their world, tap Join and I’ll come too.', pose: 'happy' },
        { target: () => null, text: 'Joined from Minecraft yourself? I’ll notice and follow you.', pose: 'wink' }
    ];
    const busy = new Set();

    const node = (tag, className, text) => {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    };
    const button = (className, text, onClick) => {
        const element = node('button', className, text);
        element.type = 'button';
        element.addEventListener('click', onClick);
        return element;
    };
    function face(appearance, size = 36) {
        const image = node('img', 'fr-face');
        image.alt = '';
        image.width = image.height = size;
        void window.CompanionAvatar?.faceFor?.(appearance)?.then((url) => { if (url) image.src = url; });
        return image;
    }
    function thumb(world, big = false) {
        if (world?.icon) {
            const image = node('img', `fr-thumb${big ? ' big' : ''}`);
            image.alt = '';
            image.src = world.icon;
            return image;
        }
        return node('span', `fr-thumb none${big ? ' big' : ''}`);
    }
    function toast(text) {
        const box = el('fr-toast');
        box.textContent = text;
        box.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { box.hidden = true; }, 3200);
    }
    // The page has no clipboard permission (main.js denies them all), so it copies through a selected field.
    function copy(text) {
        const field = node('textarea', 'visually-hidden');
        field.value = text;
        field.setAttribute('readonly', '');
        // Inside the open modal dialog (Invite to <world>): outside it the page is inert, nothing can be selected and
        // the copy failed without a word (owner 2026-11-16).
        (document.querySelector('dialog[open]') ?? document.body).append(field);
        field.select();
        const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
        field.remove();
        return copied;
    }
    const nameOf = (person) => person?.nickname || 'A friend';
    const friendsView = () => tab?.view ?? null;
    // Copy link (2.3): the friend page when the server names one, else the address for Direct Connection. The page keeps
    // https:// so chat apps make it a link a friend can tap (owner 2026-11-16).
    const joinText = (version, address) => `Join my Minecraft ${version || ''} world: Multiplayer > Direct Connection > ${address}`.replace('  ', ' ');

    async function action(route, body) {
        const result = await api.friendsAction(route, body).catch(() => ({ ok: false, error: 'Can’t reach Aro.' }));
        if (!result?.ok) toast(result?.error || 'Can’t reach Aro.');
        else if (result.state) { tab = { ...tab, ...result.state }; render(); }
        return result;
    }

    // ---- my worlds ----
    // Words are few: a name, and for the open world one short state. A world's version shows only on hover.
    function statusLine(open) {
        const state = open?.share?.state;
        const line = node('span', 'fr-status');
        if (state === 'unhealthy' || state === 'starting') line.append(node('i', 'fr-dot warn'));
        line.append(node('span', 'fr-status-text', state === 'live' ? 'Open to friends' : state === 'starting' ? 'Opening…'
            : state === 'unhealthy' ? 'Reconnecting…' : state === 'stopped' ? 'Sharing stopped' : 'Playing now'));
        if (state === 'live') line.append(button('fr-link fr-inline', 'Stop sharing', stopSharing));
        if (state === 'stopped') line.append(button('fr-link fr-inline', 'Share again', () => openToFriends('open', false)));
        return line;
    }
    function titled(name, version) {
        const title = node('span', 'fr-title');
        title.append(node('span', 'fr-title-name', name));
        if (version) title.append(node('span', 'fr-version', version));
        return title;
    }
    // The world this player is in, large on top (owner 2026-11-16): its picture spread behind, a big name, how it is
    // shared, and what to do there. The open world of my own game, or the friend's world I am in (tab.guest, tab.joined).
    function nowCard({ className = '', kicker, name, version, art, status, actions, backdrop }) {
        const card = node('div', `fr-now${className ? ` ${className}` : ''}`);
        card.setAttribute('role', 'listitem');
        const back = node('div', 'fr-now-back');
        if (backdrop) back.style.backgroundImage = `url("${backdrop}")`;
        else back.classList.add('empty');
        const words = node('div', 'fr-now-words');
        words.append(node('span', 'fr-now-kicker', kicker), node('span', 'fr-now-name', name));
        const meta = node('div', 'fr-now-meta');
        if (status) meta.append(status);
        if (version) meta.append(node('span', 'fr-now-version', version));
        words.append(meta);
        const acts = node('div', 'fr-now-actions');
        acts.append(...actions);
        card.append(back, art, words, acts);
        return card;
    }
    function openCard(world, open) {
        const art = thumb(world, true);
        art.classList.add('fr-now-art');
        return nowCard({ className: 'fr-open', kicker: 'Playing now', name: world?.name ?? open.name ?? 'Your world',
            version: world?.version ?? open.version, art, status: statusLine(open), backdrop: world?.icon,
            actions: [button('fr-button fr-now-primary', 'Invite friends', () => openToFriends(world?.id ?? 'open', true))] });
    }
    // Only where this player's game is (owner 2026-11-16): an Aro alone in a friend's world shows on the sidebar.
    function friendWorldCard() {
        const at = tab.joined;
        if (!at?.address) return null;
        const friend = (friendsView()?.friends ?? []).find((entry) => entry.sharing?.address?.toLowerCase() === at.address) ?? null;
        const art = node('span', 'fr-now-art fr-now-face');
        art.append(face(friend?.appearance, 72));
        const nick = at.nickname ?? friend?.nickname ?? null;
        const here = tab.guest?.address === at.address;
        const actions = here
            ? [button('fr-button fr-now-primary', 'Send Aro home', () => { void api.stop?.().catch(() => {}); })]
            : [button('fr-button fr-now-primary', 'Bring Aro', () => { if (tab.joined?.ref && joinedState !== 'bringing') void bringJoined(tab.joined); })];
        return nowCard({ className: 'fr-now-friend', kicker: here ? 'Aro is here with you' : 'You’re in a friend’s world',
            name: nick ? `${nick}’s world` : 'A friend’s world', version: friend?.sharing?.version ?? null, art, actions });
    }
    function worldRow(world) {
        const row = node('div', 'fr-world');
        row.setAttribute('role', 'listitem');
        const words = node('div', 'fr-words');
        words.append(titled(world.name, world.version));
        row.append(thumb(world), words, button('fr-button ghost fr-row-action', 'Invite friends', () => openToFriends(world.id, true)));
        return row;
    }
    function renderWorlds() {
        const list = el('fr-worlds');
        list.replaceChildren();
        const open = tab.open;
        const worlds = tab.worlds ?? [];
        const openWorld = open ? worlds.find((world) => world.open) ?? null : null;
        const friendWorld = friendWorldCard();
        // One large card, for the world this player's game is in: the friend's world, else my open world (which then
        // stays in the list as a row).
        if (friendWorld) list.append(friendWorld);
        else if (open) list.append(openCard(openWorld, open));
        const rest = friendWorld ? worlds : worlds.filter((world) => !world.open);
        const shown = allWorlds ? rest : rest.slice(0, SHOWN_WORLDS);
        for (const world of shown) list.append(worldRow(world));
        const more = el('fr-more-worlds');
        more.hidden = rest.length <= SHOWN_WORLDS;
        more.textContent = allWorlds ? 'Show less' : `Show all ${rest.length}`;
        el('fr-worlds-empty').hidden = Boolean(open) || worlds.length > 0 || list.children.length > 0;
    }

    // ---- friends ----
    // A face with a dot (online or not) and a name; the rest shows on hover.
    const STATUS = { online: 'Online', playing: 'Playing', invited: 'Invited', sharing: 'World open', offline: 'Offline' };
    function friendRow(friend) {
        const row = node('div', `fr-friend${friend.status === 'offline' ? ' off' : ''}`);
        row.setAttribute('role', 'listitem');
        row.title = `${nameOf(friend)} · ${STATUS[friend.status] ?? 'Offline'}`;
        const avatar = node('span', 'fr-avatar');
        avatar.append(face(friend.appearance, 32), node('i', friend.status === 'offline' ? 'off' : friend.status === 'invited' ? 'wait' : ''));
        row.append(avatar, node('span', 'fr-name', nameOf(friend)));
        const live = tab.open?.share?.state === 'live';
        // Join stays visible on a friend whose world is open (owner 2026-11-16). A player who joined from Minecraft
        // instead gets their Aro through the top line (renderJoined), not a button here.
        // No Join on the friend whose world this player's game is already in; Join where only Aro is joins the player
        // and does not send Aro again (owner 2026-11-16).
        const inThere = Boolean(friend.sharing?.address) && tab.joined?.address === friend.sharing.address.toLowerCase();
        if (friend.status === 'sharing' && friend.sharing && !inThere) {
            const acts = node('div', 'fr-live-actions');
            acts.append(button('fr-small', 'Join', () => join(friend.sharing.address, friend)));
            row.append(acts);
        }
        else if (tab.open && friend.status !== 'offline' && friend.status !== 'invited') {
            row.append(button('fr-row-action fr-small', 'Invite to world', () => (live ? inviteFriend(friend) : openToFriends('open', true))));
        }
        return row;
    }
    function requestRow(request) {
        const row = node('div', 'fr-friend fr-request');
        row.setAttribute('role', 'listitem');
        const avatar = node('span', 'fr-avatar');
        avatar.append(face(request.appearance, 32));
        const no = button('fr-round', '✕', () => action('respond', { ref: request.ref, accept: false }));
        no.setAttribute('aria-label', `Decline ${nameOf(request)}`);
        const yes = button('fr-round ok', '✓', () => action('respond', { ref: request.ref, accept: true }));
        yes.setAttribute('aria-label', `Accept ${nameOf(request)}`);
        const acts = node('div', 'fr-req');
        acts.append(no, yes);
        row.append(avatar, node('span', 'fr-name', nameOf(request)), acts);
        return row;
    }
    function inviteCard(invite) {
        const card = node('div', 'fr-card');
        card.title = invite.world;
        const later = button('fr-round fr-card-x', '✕', () => { hiddenInvites.add(invite.id); renderPanel(); });
        later.setAttribute('aria-label', 'Later');
        card.append(node('span', 'fr-card-text', `${nameOf(invite)} invited you`),
            button('fr-button fr-card-join', 'Join', () => { void join(invite.address, invite); }), later);
        return card;
    }
    function renderPanel() {
        const view = friendsView();
        const cards = el('fr-cards'), list = el('fr-list'), blank = el('fr-panel-blank');
        cards.replaceChildren();
        list.replaceChildren();
        // An invite to the world this player's game is already in has nothing left to do.
        const invites = (view?.invites.incoming ?? []).filter((invite) => !hiddenInvites.has(invite.id)
            && !(tab.joined?.address && invite.address?.toLowerCase() === tab.joined.address));
        const friends = view?.friends ?? [];
        const requests = view?.requests.incoming ?? [];
        const online = friends.filter((friend) => friend.status !== 'offline');
        if (!tab.reachable && !view) {
            blank.hidden = false;
            el('fr-panel-blank-title').textContent = 'Can’t reach Aro';
            el('fr-panel-blank-action').textContent = 'Retry';
            el('fr-panel-blank-action').onclick = () => { void refresh(true); };
            return;
        }
        for (const invite of invites) cards.append(inviteCard(invite));
        for (const request of requests) list.append(requestRow(request));
        for (const friend of online) list.append(friendRow(friend));
        for (const friend of friends.filter((entry) => entry.status === 'offline')) list.append(friendRow(friend));
        blank.hidden = friends.length > 0 || requests.length > 0;
        if (!blank.hidden) {
            el('fr-panel-blank-title').textContent = 'No friends yet';
            el('fr-panel-blank-action').textContent = 'Add friend';
            el('fr-panel-blank-action').onclick = openAdd;
        }
    }

    // ---- actions ----
    // Join a friend's world: the game joins it (Helper world control). With no game that can now, the world goes first in
    // Multiplayer (code 'listed', named `name` there), the official launcher may open, and the app has the game the player
    // starts join by itself (waiting); inWorld: the open game joins once the player is back at the menu. The toast says
    // only what the player does next, launcher or not; a world before 1.20.5 has no waiting: they pick it in Multiplayer.
    // If listing fails too, the address goes to the clipboard.
    function listedToast(result) {
        if (!result.waiting) return `${result.name || 'Friend’s world'} is at the top of Multiplayer.`;
        return result.inWorld ? 'Quit to the title screen to join.' : 'Start Minecraft to join.';
    }
    // Join brings this player's Aro along (Bring my Aro, decision 25) unless Settings turned that off (owner 2026-11-15);
    // `who` is the friend or the invite, by its ref.
    async function join(address, who = null) {
        if (!address) return;
        const result = await api.joinFriendWorld(address).catch(() => ({ ok: false, code: 'no-game' }));
        if (result?.code === 'listed') toast(listedToast(result));
        else if (result?.ok) toast('Joining…');
        else if (result?.code === 'no-game') { toast(copy(address) ? 'Address copied. Paste it in Multiplayer.' : address); return; }
        else { toast(result?.error || 'Couldn’t join. Try again.'); return; }
        // An invite to this world is used up however the player joined it (its card, the friend's row, or Open in Aro on
        // the friend page; owner 2026-11-17), so its card goes.
        const key = address.toLowerCase();
        for (const invite of friendsView()?.invites?.incoming ?? []) {
            if (invite.address?.toLowerCase() !== key || endedInvites.has(invite.id)) continue;
            endedInvites.add(invite.id); hiddenInvites.add(invite.id);
            void action('invite/end', { id: invite.id });
        }
        renderPanel();
        const aroThere = tab?.guest?.address && tab.guest.address === address.toLowerCase();
        if (who?.ref && bringAroOnJoin() && !aroThere) await bringAro(who);
    }
    // Settings' "Bring Aro when I join" (on unless turned off on this PC).
    const BRING_KEY = 'aro.friends.bringAro';
    function bringAroOnJoin() { try { return localStorage.getItem(BRING_KEY) !== 'off'; } catch { return true; } }
    async function bringAro(friend) {
        if (busy.has(friend.ref)) return;
        busy.add(friend.ref);
        const result = await api.bringAro(friend.ref).catch(() => ({ ok: false, error: 'Can’t reach Aro.' }));
        busy.delete(friend.ref);
        if (result?.ok) brought.set(friend.ref, Date.now());
        toast(result?.ok ? `Aro is joining ${nameOf(friend)}’s world.` : (result?.error || 'Couldn’t bring Aro.'));
        return result;
    }
    // In a friend's world from Minecraft itself (owner 2026-11-16): Helper 0.17.0 says which friend relay the game is
    // on, the main process matches it to a friend's open world (tab.joined), and a line at the top of the window says
    // so. With "Bring Aro when I join" on, Aro follows at once; off, the line offers Bring Aro. A bring from Join in
    // the last few minutes counts, so Aro is never sent twice.
    const BROUGHT_MS = 3 * 60 * 1000;
    const brought = new Map(); // friend ref -> when Join or this line brought Aro
    // The line is a notice, not a control (owner 2026-11-16): once Aro is on its way it goes after a few seconds, and
    // Send Aro home lives on the sidebar's play button. An offer or a failure stays until the player acts or leaves.
    const JOINED_NOTICE_MS = 6000;
    let joinedKey = null, joinedState = 'idle', joinedError = '', joinedHideAt = 0, joinedTimer = null, lastGuestKey = '';
    function renderJoined() {
        const joined = tab?.signedIn === true ? tab.joined : null;
        const box = el('fr-joined');
        if (!joined?.ref) { box.hidden = true; joinedKey = null; return; }
        const key = `${joined.ref}|${joined.address}`;
        if (key !== joinedKey) {
            joinedKey = key; joinedError = ''; joinedHideAt = 0;
            joinedState = Date.now() - (brought.get(joined.ref) ?? 0) < BROUGHT_MS ? 'brought' : 'idle';
            if (joinedState === 'idle' && bringAroOnJoin()) void bringJoined(joined, key);
        }
        const world = `You’re in ${nameOf(joined)}’s world.`;
        el('fr-joined-text').textContent = joinedState === 'bringing' ? `${world} Aro is joining you…`
            : joinedState === 'brought' ? `${world} Aro is coming too.` : joinedState === 'failed' ? `${world} ${joinedError}` : world;
        const offer = el('fr-joined-bring');
        if (joinedState === 'brought' && !joinedHideAt) {
            joinedHideAt = Date.now() + JOINED_NOTICE_MS;
            clearTimeout(joinedTimer); joinedTimer = setTimeout(renderJoined, JOINED_NOTICE_MS + 50);
        }
        if (joinedState === 'brought' && Date.now() >= joinedHideAt) { box.hidden = true; return; }
        // On the Friends tab the large card says the same and holds Bring Aro; only a failure keeps the line there.
        if (visible && joinedState !== 'failed') { box.hidden = true; return; }
        offer.hidden = joinedState === 'bringing' || joinedState === 'brought';
        offer.textContent = joinedState === 'failed' ? 'Try again' : 'Bring Aro';
        box.hidden = false;
    }
    async function bringJoined(joined, key = joinedKey) {
        joinedState = 'bringing'; renderJoined();
        const result = await api.bringAro(joined.ref).catch(() => ({ ok: false, error: 'Can’t reach Aro.' }));
        if (key !== joinedKey) return;
        if (result?.ok) brought.set(joined.ref, Date.now());
        joinedState = result?.ok ? 'brought' : 'failed';
        joinedError = result?.error || 'Couldn’t bring Aro.';
        renderJoined();
    }
    async function stopSharing() {
        const open = tab?.open;
        if (!open) return;
        const result = await api.stopFriendShare({ pid: open.pid, startedAt: open.startedAt, via: 'relay' }).catch(() => null);
        if (!result?.ok) toast(result?.error || 'Couldn’t stop sharing.');
        void refresh();
    }
    // Invite friends: the open world opens to friends at the first invite or copy (no separate switch).
    async function openToFriends(worldId, showSheet, confirm = false) {
        if (busy.has(worldId)) return;
        busy.add(worldId);
        if (!confirm) toast('Opening…');
        const result = await api.openWorldToFriends(worldId, confirm).catch(() => ({ ok: false, error: 'Can’t reach Aro.' }));
        busy.delete(worldId);
        el('fr-toast').hidden = true;
        // Another world is open in the game: ask before its save and quit (decision 18).
        if (result?.code === 'confirm') { askConfirm(result.error, result.detail, () => openToFriends(worldId, showSheet, true)); return; }
        if (!result?.ok) { toast(result?.error || 'Couldn’t open your world to friends.'); return; }
        await refresh();
        if (showSheet) openInvite();
    }
    async function inviteFriend(friend) {
        const open = tab?.open;
        if (!open) return;
        const sent = (friendsView()?.invites.outgoing ?? []).find((invite) => invite.ref === friend.ref);
        if (sent) await action('invite/end', { id: sent.id });
        else await action('invite', { ref: friend.ref, world: inviteWorldName(), version: open.version || 'unknown' });
        renderInvite();
    }
    const inviteWorldName = () => {
        const open = tab?.open;
        const world = (tab?.worlds ?? []).find((entry) => entry.open);
        return (world?.name || open?.name || 'My world').slice(0, 64);
    };

    function askConfirm(text, detail, onYes) {
        el('fr-confirm-text').textContent = text;
        el('fr-confirm-detail').textContent = detail || '';
        el('fr-confirm-detail').hidden = !detail;
        el('fr-confirm-go').onclick = () => { el('fr-confirm-dialog').close(); onYes(); };
        el('fr-confirm-dialog').showModal();
    }

    // ---- Invite friends sheet ----
    function openInvite() {
        inviteWorld = tab?.open ? { name: inviteWorldName(), version: tab.open.version } : null;
        if (!inviteWorld) return;
        renderInvite();
        const dialog = el('fr-invite-dialog');
        if (!dialog.open) dialog.showModal();
    }
    function renderInvite() {
        if (!inviteWorld) return;
        el('fr-invite-title').textContent = `Invite to ${inviteWorld.name}`;
        const list = el('fr-invite-list');
        list.replaceChildren();
        const online = (friendsView()?.friends ?? []).filter((friend) => friend.status !== 'offline');
        const outgoing = friendsView()?.invites.outgoing ?? [];
        for (const friend of online) {
            const row = node('div', 'fr-sheet-row');
            row.setAttribute('role', 'listitem');
            const invited = outgoing.some((invite) => invite.ref === friend.ref);
            row.append(face(friend.appearance), node('span', 'fr-sheet-name', nameOf(friend)),
                button(`fr-button${invited ? ' done' : ''}`, invited ? 'Invited' : 'Invite', () => inviteFriend(friend)));
            list.append(row);
        }
        if (!online.length) list.append(node('p', 'fr-none', 'No friends online'));
        const address = tab?.open?.share?.address ?? '';
        // Two copies (owner 2026-11-16): the invite link for anyone, and the bare address for a friend who knows where it
        // goes in Minecraft. Without a friend page (a relay that names none) only the address row shows.
        const page = tab?.open?.share?.page ?? '';
        el('fr-invite-link-row').hidden = Boolean(address) && !page;
        el('fr-invite-link').textContent = page ? page.replace(/^https:\/\//, '') : 'Opening…';
        el('fr-invite-address').textContent = address || 'Opening…';
        el('fr-invite-copy').disabled = !address;
        el('fr-invite-copy-address').disabled = !address;
    }

    // ---- Add friend ----
    function openAdd() {
        el('fr-search').value = '';
        el('fr-results').replaceChildren();
        const link = tab?.friendLink;
        el('fr-friend-link').hidden = !link;
        el('fr-friend-link-text').textContent = link ?? '';
        el('fr-add-dialog').showModal();
        el('fr-search').focus();
    }
    function resultRow(person) {
        const row = node('div', 'fr-sheet-row');
        row.setAttribute('role', 'listitem');
        const words = node('div', 'fr-sheet-name');
        words.append(node('b', null, person.nickname));
        if (person.email) words.append(node('span', 'fr-mail', person.email));
        const label = { none: 'Add', requested: 'Requested', requested_you: 'Accept', friend: 'Friends' }[person.state] ?? 'Add';
        const control = button(`fr-button${person.state === 'none' || person.state === 'requested_you' ? '' : ' done'}`, label, async () => {
            control.disabled = true;
            const result = person.state === 'requested_you'
                ? await action('respond', { ref: person.ref, accept: true })
                : await action('request', { ref: person.ref });
            if (result?.ok) { person.state = person.state === 'requested_you' ? 'friend' : 'requested'; row.replaceWith(resultRow(person)); }
            else control.disabled = false;
        });
        control.disabled = person.state === 'requested' || person.state === 'friend';
        row.append(face(person.appearance), words, control);
        return row;
    }
    function search(query) {
        clearTimeout(searchTimer);
        const run = ++searchRun;
        const trimmed = query.trim();
        if ([...trimmed].length < 2) { el('fr-results').replaceChildren(); return; }
        searchTimer = setTimeout(async () => {
            const result = await api.friendsAction('search', { query: trimmed }).catch(() => ({ ok: false, error: 'Can’t reach Aro.' }));
            if (run !== searchRun) return;
            const list = el('fr-results');
            list.replaceChildren();
            if (!result?.ok) { list.append(node('p', 'fr-none', result?.error || 'Can’t reach Aro.')); return; }
            for (const person of result.results ?? []) list.append(resultRow(person));
            if (!result.results?.length) list.append(node('p', 'fr-none', 'No one by that name'));
        }, 250);
    }

    // ---- the whole tab ----
    function render() {
        if (!tab) return;
        el('nav-friends').hidden = !tab.enabled;
        el('friends-settings').hidden = !tab.enabled;
        renderJoined();
        const guestKey = tab.guest ? `${tab.guest.address}|${tab.guest.nickname ?? ''}` : '';
        if (guestKey !== lastGuestKey) { lastGuestKey = guestKey; window.dispatchEvent(new CustomEvent('aro-friend-guest', { detail: tab.guest ?? null })); }
        if (!visible) return;
        const signedIn = tab.signedIn === true;
        const needsName = signedIn && tab.view && !tab.view.me.nickname;
        el('fr-signed-out').hidden = signedIn;
        el('fr-nickname').hidden = !needsName;
        document.querySelector('#friends .fr-body').hidden = !signedIn || needsName;
        if (needsName) {
            const input = el('fr-nickname-input');
            if (!input.value) input.value = (settings?.callName ?? '').slice(0, 20);
            return;
        }
        if (!signedIn) return;
        renderWorlds();
        renderPanel();
        if (el('fr-invite-dialog').open) renderInvite();
        startTour();
    }
    // Once the tab shows the signed-in body with its worlds and friends, the tour runs if this account never took it.
    function startTour() {
        if (tourState.seen || !tourState.known || !visible || !window.AroTour || window.AroTour.running()) return;
        if (document.querySelector('dialog[open]')) return;
        tourState.seen = true;
        if (!window.AroTour.start({ steps: TOUR_STEPS, onEnd: () => onTourSeen() })) tourState.seen = false;
    }
    async function refresh(worlds = false) {
        const next = await api.getFriendsTab(worlds).catch(() => null);
        if (next) { tab = next; render(); }
    }

    el('fr-more-worlds').addEventListener('click', () => { allWorlds = !allWorlds; renderWorlds(); });
    el('bring-aro-toggle').checked = bringAroOnJoin();
    el('bring-aro-toggle').addEventListener('change', (event) => {
        try { localStorage.setItem(BRING_KEY, event.currentTarget.checked ? 'on' : 'off'); } catch { /* not kept on this PC */ }
    });
    el('fr-add').addEventListener('click', openAdd);
    el('fr-add-close').addEventListener('click', () => el('fr-add-dialog').close());
    el('fr-invite-close').addEventListener('click', () => el('fr-invite-dialog').close());
    el('fr-confirm-cancel').addEventListener('click', () => el('fr-confirm-dialog').close());
    el('fr-search').addEventListener('input', (event) => search(event.target.value));
    el('fr-sign-in').addEventListener('click', () => el('account-open').click());
    el('fr-joined-bring').addEventListener('click', () => {
        const joined = tab?.joined;
        if (joined?.ref && joinedState !== 'bringing') void bringJoined(joined);
    });
    // Copy link copies the link alone (owner 2026-11-17): a message around it read oddly once pasted.
    el('fr-invite-copy').addEventListener('click', () => {
        const address = tab?.open?.share?.address, page = tab?.open?.share?.page;
        if (!address) return;
        const control = el('fr-invite-copy');
        if (copy(page || joinText(inviteWorld?.version, address))) {
            control.textContent = 'Copied';
            setTimeout(() => { control.textContent = 'Copy link'; }, 2000);
        }
    });
    el('fr-invite-copy-address').addEventListener('click', () => {
        const address = tab?.open?.share?.address;
        const control = el('fr-invite-copy-address');
        if (address && copy(address)) {
            control.textContent = 'Copied';
            setTimeout(() => { control.textContent = 'Copy'; }, 2000);
        }
    });
    el('fr-friend-link-copy').addEventListener('click', () => {
        const control = el('fr-friend-link-copy');
        if (tab?.friendLink && copy(tab.friendLink)) {
            control.textContent = 'Copied';
            setTimeout(() => { control.textContent = 'Copy friend link'; }, 2000);
        }
    });
    el('fr-nickname').addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = el('fr-nickname-error');
        const result = await api.friendsAction('nickname', { nickname: el('fr-nickname-input').value.trim() || ' ' })
            .catch(() => ({ ok: false, error: 'Can’t reach Aro.' }));
        error.hidden = Boolean(result?.ok);
        if (!result?.ok) { error.textContent = result?.error || 'Can’t reach Aro.'; return; }
        tab = { ...tab, ...result.state };
        render();
    });
    api.onFriendsTabChanged?.((next) => { tab = next; render(); });
    // A friend page's Open in Aro: the Friends tab opens and joins that friend's shared world (with Aro, as Join does).
    api.onFriendLink?.(async ({ code } = {}) => {
        el('nav-friends').click();
        await refresh(true);
        const friend = (friendsView()?.friends ?? []).find((entry) => entry.status === 'sharing' && entry.sharing?.address?.startsWith(`${code}.`));
        if (friend) { await join(friend.sharing.address, friend); return; }
        toast('That world isn’t open to you here. Paste its address in Minecraft instead.');
    });
    api.onHelperStateChanged?.(() => { if (visible) void refresh(); });
    api.onWorldsChanged?.(() => { if (visible) void refresh(); });
    void api.getSettings?.().then((value) => { settings = value; }).catch(() => {});
    void refresh();

    window.AroFriends = Object.freeze({
        show() {
            visible = true;
            el('friends').hidden = false;
            render();
            void refresh(true);
        },
        hide() {
            visible = false;
            el('friends').hidden = true;
            renderJoined();
        },
        // Whether the player already took the tour (the account's answer) and what to do once they have.
        setTourSeen(seen) { tourState.seen = tourState.seen || Boolean(seen); tourState.known = true; if (visible) render(); },
        // Staging's account reset (renderer.js): the account takes the tour again.
        resetTour() { tourState.seen = false; },
        onTourSeen(callback) { onTourSeen = typeof callback === 'function' ? callback : () => {}; }
    });
})();
