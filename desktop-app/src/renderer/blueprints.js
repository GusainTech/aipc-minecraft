// The Blueprints tab (F-blueprint-browser): builds shared on Schemat.io, browsed and searched here and handed to
// Aro in one click. The main process fetches the list, the previews (as data URLs) and the file
// (blueprint-catalog.js); a build given to Aro takes the same path as a schematic dropped into the chat
// (schematic-files.js). A .litematic from another site is added in the chat (its + button or a drop).
(() => {
    'use strict';
    const api = window.companion;
    const el = (id) => document.getElementById(id);
    const view = { query: '', page: 0, pages: 0, target: 1, loading: false, loaded: false, epoch: 0, given: new Map() };
    // The first visit's spotlight tour (tour.js); seen comes from the caller (the account's answer).
    const tourState = { seen: false, due: false };
    const TOUR_STEPS = [
        { target: () => document.getElementById('nav-blueprints'), text: 'New here! Builds is where you pick something for me to build.', pose: 'happy' },
        { target: () => document.querySelector('#blueprints-grid .bp-card:not(.bp-skeleton) .bp-give'), text: 'See one you like? Tap Give to Aro and I’ll keep it for our game.', pose: 'excited' },
        { target: () => document.getElementById('blueprints-browse'), text: 'Want more? Other sites have tons of builds.', pose: 'thinking' },
        // The tour walks over to Chat to show where a file from another site goes, and comes back at the end.
        { enter: () => document.getElementById('nav-chat').click(), target: () => document.getElementById('composer'),
            text: 'Got a .litematic from another site? Drop it here, or tap the + button.', pose: 'happy' },
        { target: () => null, text: 'Then in Minecraft, just say “build the …” and I’ll get to work!', pose: 'wink' }
    ];
    let onTourSeen = () => {};
    function startTour() {
        if (tourState.seen || !tourState.due || !window.AroTour || el('blueprints').hidden) return;
        tourState.due = false;
        window.AroTour.start({ steps: TOUR_STEPS, onEnd: () => {
            tourState.seen = true; onTourSeen();
            if (el('blueprints').hidden) el('nav-blueprints').click();
        } });
    }
    let onShown = () => {};

    // What happened, as a short dark note at the bottom of the tab; it goes after a while.
    let toastTimer = null;
    function status(text = '') {
        clearTimeout(toastTimer);
        el('blueprints-status').textContent = text; el('blueprints-status').hidden = !text;
        if (text) toastTimer = setTimeout(() => { el('blueprints-status').hidden = true; }, 9000);
    }
    function stateLine(text = '', retry = false) {
        el('blueprints-state-text').textContent = text;
        el('blueprints-retry').hidden = !retry;
        el('blueprints-state').hidden = !text;
    }
    const authorsOf = (item) => (item.authors.length ? `by ${item.authors.join(', ')}` : 'Schemat.io');

    function skeletons(count = 6) {
        const grid = el('blueprints-grid');
        for (let i = 0; i < count; i++) {
            const card = document.createElement('div');
            card.className = 'bp-card bp-skeleton';
            card.setAttribute('aria-hidden', 'true');
            card.innerHTML = '<div class="bp-thumb"></div>';
            grid.append(card);
        }
    }
    const clearSkeletons = () => { for (const node of el('blueprints-grid').querySelectorAll('.bp-skeleton')) node.remove(); };

    // A card's button after Aro was given its build; what to say in the game goes to the note. A build given while Aro is
    // not in the world is Ready for Aro: the app holds it in memory for this run (schematic-files.js). A build over one
    // job's limit (#219) shows why in place of the button, since giving it again cannot help.
    function showGiven(card, result) {
        const button = card.querySelector('.bp-give'), reason = card.querySelector('.bp-reason');
        button.hidden = result.state === 'too-big'; reason.hidden = result.state !== 'too-big';
        reason.textContent = result.state === 'too-big' ? result.text : '';
        button.disabled = result.state !== 'error';
        button.textContent = result.state === 'busy' ? 'Giving…' : result.state === 'given' ? 'Aro has it' : result.state === 'waiting' ? 'Ready for Aro' : 'Give to Aro';
        button.classList.toggle('done', result.state === 'given' || result.state === 'waiting');
    }

    async function give(item, card) {
        if (view.given.get(item.id)?.state === 'busy') return;
        view.given.set(item.id, { state: 'busy' }); showGiven(card, { state: 'busy' });
        let result;
        try { result = await api.addBlueprint(item.id); } catch { result = { ok: false, error: `Aro couldn’t take “${item.title}”. Try again.` }; }
        const shown = result?.tooBig && result.error ? { state: 'too-big', text: result.error }
            : !result?.ok ? { state: 'error', text: result?.error || `Aro couldn’t take “${item.title}”. Try again.` }
            : result.given ? { state: 'given', text: `Aro has it. In Minecraft, say “build the ${item.title}”.` }
            : { state: 'waiting', text: 'Aro gets it when it joins your world. Keep Aro open until then.' };
        view.given.set(item.id, shown);
        if (card.isConnected) showGiven(card, shown);
        status(shown.text);
    }

    // A card is its picture, with the name, the authors and Give to Aro over the bottom of it.
    function card(item) {
        const node = document.createElement('article');
        node.className = 'bp-card';
        node.setAttribute('role', 'listitem');
        node.dataset.id = item.id;
        const thumb = document.createElement('div');
        thumb.className = 'bp-thumb';
        if (item.preview) {
            const image = document.createElement('img');
            image.src = item.preview; image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
            thumb.append(image);
        } else {
            thumb.classList.add('empty');
            thumb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9"/></svg>';
        }
        const shade = document.createElement('div');
        shade.className = 'bp-shade';
        const title = document.createElement('h3'); title.className = 'bp-title'; title.textContent = item.title; title.title = item.title;
        const by = document.createElement('p'); by.className = 'bp-by'; by.textContent = authorsOf(item);
        const giveButton = document.createElement('button');
        giveButton.type = 'button'; giveButton.className = 'bp-give'; giveButton.textContent = 'Give to Aro';
        giveButton.setAttribute('aria-label', `Give “${item.title}” to Aro`);
        giveButton.addEventListener('click', () => { void give(item, node); });
        const reason = document.createElement('p'); reason.className = 'bp-reason'; reason.hidden = true;
        shade.append(title, by, giveButton, reason);
        node.append(thumb, shade);
        if (item.pageUrl) {
            const page = document.createElement('button');
            page.type = 'button'; page.className = 'bp-open';
            page.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>';
            page.title = 'View on Schemat.io';
            page.setAttribute('aria-label', `View “${item.title}” on Schemat.io`);
            page.addEventListener('click', () => { void api.openBlueprintPage(item.id).then((r) => { if (!r?.ok) status(r?.error || 'Couldn’t open the page.'); }); });
            node.append(page);
        }
        const given = view.given.get(item.id);
        if (given) showGiven(node, given);
        return node;
    }

    // The page numbers under the grid: the first, the last, and the ones around the current page.
    function pageNumbers(current, pages) {
        if (pages <= 7) return Array.from({ length: pages }, (_value, i) => i + 1);
        const shown = new Set([1, pages, current - 1, current, current + 1].filter((n) => n >= 1 && n <= pages));
        if (current <= 3) [2, 3, 4].forEach((n) => shown.add(n));
        if (current >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => shown.add(n));
        const sorted = [...shown].sort((x, y) => x - y), out = [];
        sorted.forEach((n, i) => { if (i && n - sorted[i - 1] > 1) out.push(null); out.push(n); });
        return out;
    }
    function renderPager() {
        const pager = el('blueprints-pager');
        pager.replaceChildren();
        pager.hidden = !(view.loaded && view.pages > 1);
        if (pager.hidden) return;
        const button = (label, page, { current = false, aria = null, className = 'bp-page' } = {}) => {
            const node = document.createElement('button');
            node.type = 'button'; node.className = className; node.textContent = label;
            if (aria) node.setAttribute('aria-label', aria);
            if (current) node.setAttribute('aria-current', 'page');
            node.disabled = page < 1 || page > view.pages || current;
            node.addEventListener('click', () => { void load({ page }); });
            return node;
        };
        pager.append(button('‹ Previous', view.page - 1, { aria: 'Previous page', className: 'bp-page bp-step' }));
        for (const n of pageNumbers(view.page, view.pages)) {
            if (n === null) { const gap = document.createElement('span'); gap.className = 'bp-gap'; gap.textContent = '…'; pager.append(gap); }
            else pager.append(button(String(n), n, { current: n === view.page, aria: `Page ${n}` }));
        }
        pager.append(button('Next ›', view.page + 1, { aria: 'Next page', className: 'bp-page bp-step' }));
    }

    // One page of the list (15 builds, the site's own pages) in place of the one shown.
    async function load({ page = 1 } = {}) {
        const epoch = ++view.epoch;
        view.loading = true; view.target = page;
        el('blueprints-grid').replaceChildren();
        el('blueprints-pager').hidden = true;
        stateLine();
        skeletons(10);
        el('blueprints-grid').setAttribute('aria-busy', 'true');
        if (view.loaded) document.querySelector('.bp-scroll').scrollTop = 0;
        let result;
        try { result = await api.browseBlueprints(view.query, page); } catch { result = { ok: false, error: 'Couldn’t load builds. Try again.' }; }
        if (epoch !== view.epoch) return;
        view.loading = false;
        clearSkeletons();
        el('blueprints-grid').removeAttribute('aria-busy');
        if (!result?.ok) {
            stateLine(result?.error || 'Couldn’t load builds. Try again.', true);
            return;
        }
        view.loaded = true; view.page = result.page;
        view.pages = Number.isSafeInteger(result.pages) ? result.pages : result.page + (result.more ? 1 : 0);
        el('blueprints-grid').append(...result.items.map(card));
        if (!el('blueprints-grid').children.length) {
            stateLine(view.query ? `No builds match “${view.query}”. Try another word, like house or farm.` : 'No builds yet.');
        }
        renderPager();
        startTour();
        const total = Number.isSafeInteger(result.total) ? result.total : null;
        el('blueprints-count').textContent = total === null ? '' : view.query ? `${total} found` : `${total.toLocaleString('en-US')} builds`;
    }

    el('blueprints-search').addEventListener('submit', (event) => {
        event.preventDefault();
        const query = el('blueprints-query').value.trim().slice(0, 100);
        if (query === view.query && view.loaded) return;
        view.query = query; status('');
        void load({ page: 1 });
    });
    el('blueprints-query').addEventListener('input', () => {
        // Clearing the field goes back to the newest builds.
        if (!el('blueprints-query').value.trim() && view.query) { view.query = ''; void load({ page: 1 }); }
    });
    el('blueprints-retry').addEventListener('click', () => { void load({ page: view.target }); });
    // Browse other sites: a small window with the bigger sites, each opened in the browser; what the player
    // downloads there is added in the chat.
    const sitesDialog = el('blueprints-sites-dialog');
    el('blueprints-browse').addEventListener('click', () => { if (!sitesDialog.open) sitesDialog.showModal(); });
    el('blueprints-sites-close').addEventListener('click', () => sitesDialog.close());
    sitesDialog.addEventListener('click', (event) => { if (event.target === sitesDialog) sitesDialog.close(); });
    for (const button of el('blueprints-sites').querySelectorAll('[data-site]')) {
        button.addEventListener('click', () => {
            void api.openBlueprintPage(button.dataset.site).then((r) => {
                if (r?.ok) { sitesDialog.close(); status('Download a .litematic there, then add it in Chat with +.'); } else status(r?.error || 'Couldn’t open that site.');
            });
        });
    }
    el('blueprints-site').addEventListener('click', () => { void api.openBlueprintPage(null).then((r) => { if (!r?.ok) status(r?.error || 'Couldn’t open Schemat.io.'); }); });

    window.AroBlueprints = {
        // The tab's first view loads the newest builds; later views keep what was shown.
        show() {
            el('blueprints').hidden = false;
            if (!tourState.seen) tourState.due = true;
            if (!view.loaded && !view.loading) void load({ page: 1 });
            else startTour();
            onShown();
        },
        hide() { el('blueprints').hidden = true; },
        visible: () => !el('blueprints').hidden,
        onShow(callback) { onShown = typeof callback === 'function' ? callback : () => {}; },
        // Whether the player already took the tour (the account's answer) and what to do once they have.
        setTourSeen(seen) { tourState.seen = Boolean(seen); },
        onTourSeen(callback) { onTourSeen = typeof callback === 'function' ? callback : () => {}; },
        replayTour() { tourState.seen = false; tourState.due = true; startTour(); }
    };
})();
