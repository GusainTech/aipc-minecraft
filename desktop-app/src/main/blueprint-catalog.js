// Blueprints the player can browse in the app and hand to Aro (F-blueprint-browser): public builds from
// Schemat.io's documented API (https://schemat.io/docs/api.json; its terms allow automated access through the
// documented API within its limits, 60 requests a minute). Each player's app asks for the list and the file
// itself; nothing is mirrored, cached on disk or sent to the Aro server. Every build stays its creator's: the
// window shows the authors and links the build's own page.
//
// The window never reaches the internet (its CSP has connect-src 'none'), so this module, in the main process,
// fetches the list, turns each preview into a data URL and downloads a file as Litematica (the site converts
// .schem builds with format=litematic). The file then takes the drop path (schematic-files.js).
// No electron import; the fetch is injected.

import { SCHEMATIC_BYTES_MAX, SCHEMATIC_NAME_MAX } from '../companion/companion-transport.js';

export const BLUEPRINT_SITE = 'https://schemat.io';
const API = `${BLUEPRINT_SITE}/api/v1`;
// Hosts a list, a preview or a page link may point at. Anything else is left out.
const SITE_HOSTS = new Set(['schemat.io', 'www.schemat.io']);
const PREVIEW_HOSTS = new Set(['schemat.io', 'www.schemat.io', 'storage.schemat.io']);
export const BLUEPRINT_QUERY_MAX = 100;
export const BLUEPRINT_PAGE_MAX = 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isBlueprintId = (value) => typeof value === 'string' && ID.test(value);
export const isBlueprintQuery = (value) => typeof value === 'string' && value.length <= BLUEPRINT_QUERY_MAX;
export const isBlueprintPage = (value) => Number.isInteger(value) && value >= 1 && value <= BLUEPRINT_PAGE_MAX;
// Bigger sites with no API the app may use (owner, 2026-10-26: links in the tab). The tab opens them in the
// player's browser; a .litematic downloaded there is dropped onto the tab. Only these addresses are opened.
export const BLUEPRINT_OTHER_SITES = Object.freeze({
    planetminecraft: 'https://www.planetminecraft.com/projects/',
    abfielder: 'https://abfielder.com/',
    'minecraft-schematics': 'https://www.minecraft-schematics.com/'
});
export const isBlueprintSite = (value) => typeof value === 'string' && Object.hasOwn(BLUEPRINT_OTHER_SITES, value);

const LIST_BYTES_MAX = 1024 * 1024;
const PREVIEW_BYTES_MAX = 512 * 1024;
const TIMEOUT_MS = 15000;
const DOWNLOAD_TIMEOUT_MS = 60000;
// Pages and previews stay in memory for a while, so going back and forth costs no requests.
const PAGE_TTL_MS = 5 * 60 * 1000;
const PAGES_KEPT = 30;
const PREVIEWS_KEPT = 300;
// The site allows 60 requests a minute; the app keeps well under it (one list request every 1.5 s at most).
const LIST_GAP_MS = 1500;

export const BLUEPRINT_MESSAGES = Object.freeze({
    offline: 'Couldn’t reach Schemat.io. Check your connection and try again.',
    busy: 'Schemat.io asked us to slow down. Wait a minute and try again.',
    unreadable: 'Schemat.io sent something unexpected. Try again later.',
    unknown: 'That build is no longer listed. Search again.',
    tooLarge: 'That build is too large for Aro (16 MB at most).',
    unavailable: 'Builds are unavailable in this session.'
});

const PREVIEW_TYPES = [
    ['image/png', (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
    ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
    ['image/webp', (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50]
];

function httpsUrl(value, hosts) {
    if (typeof value !== 'string' || value.length > 2048) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port && hosts.has(url.hostname) ? url.href : null;
    } catch { return null; }
}

// Plain text from the site's fields: no markup or control characters, bounded.
function plain(value, max) {
    if (typeof value !== 'string') return '';
    return value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#0?39;/g, '\'').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// The file name Aro gets: the build's name, safe as a schematic name (no folder, at most 200 characters).
export function blueprintFileName(title) {
    const base = plain(title, 120).replace(/[^\p{L}\p{N} _().,'&+-]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^[.\s]+|[.\s]+$/g, '') || 'Blueprint';
    return `${base.slice(0, SCHEMATIC_NAME_MAX - '.litematic'.length)}.litematic`;
}

// One listed build, or null when it lacks what the window needs.
function toItem(raw) {
    if (!raw || typeof raw !== 'object' || !isBlueprintId(raw.id) || raw.is_public === false || raw.is_draft === true) return null;
    const title = plain(raw.name, 80);
    if (!title) return null;
    const authors = Array.isArray(raw.authors) ? raw.authors.map((a) => plain(a?.last_seen_name, 32)).filter(Boolean).slice(0, 3) : [];
    return {
        id: raw.id, title, authors,
        format: ['litematic', 'schem', 'schematic', 'mcstructure'].includes(raw.format) ? raw.format : 'other',
        pageUrl: httpsUrl(raw.web_url, SITE_HOSTS),
        previewUrl: httpsUrl(raw.preview_image_url, PREVIEW_HOSTS),
        created: typeof raw.created_at === 'string' && !Number.isNaN(Date.parse(raw.created_at)) ? new Date(raw.created_at).toISOString() : null
    };
}

// Reads at most `max` bytes of a response body; null when it is longer.
async function readCapped(response, max) {
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > max) { await response.body?.cancel?.(); return null; }
    if (!response.body?.getReader) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        return bytes.length > max ? null : bytes;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > max) { await reader.cancel(); return null; }
        chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
}

const keep = (map, key, value, max) => { map.delete(key); map.set(key, value); while (map.size > max) map.delete(map.keys().next().value); };

/**
 * @param {{ fetchImpl: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void> }} options
 */
export function createBlueprintCatalog({ fetchImpl, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) }) {
    const pages = new Map();      // "query|page" -> { at, value }
    const previews = new Map();   // preview URL -> data URL or ''
    const known = new Map();      // id -> item, for downloads and page links
    let lastList = -Infinity;
    let listing = Promise.resolve();

    const request = (url, timeout = TIMEOUT_MS) => fetchImpl(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json, */*' },
        signal: AbortSignal.timeout(timeout) });

    async function preview(url) {
        if (!url) return null;
        if (previews.has(url)) return previews.get(url) || null;
        let value = '';
        try {
            const response = await request(url);
            const bytes = response.ok ? await readCapped(response, PREVIEW_BYTES_MAX) : null;
            const type = bytes && PREVIEW_TYPES.find(([, test]) => bytes.length > 12 && test(bytes))?.[0];
            if (type) value = `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
        } catch { /* No picture; the card shows its title. */ }
        keep(previews, url, value, PREVIEWS_KEPT);
        return value || null;
    }

    async function fetchPage(query, page) {
        // One list request at a time, spaced out.
        const turn = listing.then(async () => {
            const wait = lastList + LIST_GAP_MS - now();
            if (wait > 0) await sleep(wait);
            lastList = now();
            const url = new URL(`${API}/schematics`);
            url.searchParams.set('page', String(page));
            if (query) url.searchParams.set('search', query);
            return request(url.href);
        });
        listing = turn.catch(() => {});
        const response = await turn;
        if (response.status === 429) return { ok: false, error: BLUEPRINT_MESSAGES.busy };
        if (!response.ok) return { ok: false, error: BLUEPRINT_MESSAGES.offline };
        const bytes = await readCapped(response, LIST_BYTES_MAX);
        let body = null;
        try { body = bytes ? JSON.parse(Buffer.from(bytes).toString('utf8')) : null; } catch { body = null; }
        if (!body || !Array.isArray(body.data)) return { ok: false, error: BLUEPRINT_MESSAGES.unreadable };
        const items = body.data.map(toItem).filter(Boolean).slice(0, 50);
        const lastPage = Number.isSafeInteger(body.meta?.last_page) ? body.meta.last_page : page;
        const total = Number.isSafeInteger(body.meta?.total) ? body.meta.total : null;
        return { ok: true, items, page, pages: Math.max(page, lastPage), more: page < lastPage, total };
    }

    /** The builds on one page of the list (15 a page), newest first, or those matching `query`. */
    async function browse({ query = '', page = 1 } = {}) {
        const search = plain(query, BLUEPRINT_QUERY_MAX);
        const key = `${search.toLowerCase()}|${page}`;
        const cached = pages.get(key);
        let result = cached && now() - cached.at < PAGE_TTL_MS ? cached.value : null;
        if (!result) {
            try { result = await fetchPage(search, page); } catch { result = { ok: false, error: BLUEPRINT_MESSAGES.offline }; }
            if (!result.ok) return result;
            keep(pages, key, { at: now(), value: result }, PAGES_KEPT);
        }
        for (const item of result.items) keep(known, item.id, item, 500);
        const items = await Promise.all(result.items.map(async ({ previewUrl, ...item }) => ({ ...item, preview: await preview(previewUrl) })));
        return { ok: true, query: search, page: result.page, pages: result.pages, more: result.more, total: result.total, items };
    }

    /** The Litematica file of a build the player saw in the list: { ok, name, bytes } or { ok: false, error }. */
    async function download(id) {
        const item = isBlueprintId(id) ? known.get(id) : null;
        if (!item) return { ok: false, error: BLUEPRINT_MESSAGES.unknown };
        let response;
        try { response = await request(`${API}/schematics/${id}/download?format=litematic`, DOWNLOAD_TIMEOUT_MS); }
        catch { return { ok: false, error: BLUEPRINT_MESSAGES.offline }; }
        if (response.status === 429) return { ok: false, error: BLUEPRINT_MESSAGES.busy };
        if (response.status === 404 || response.status === 410) return { ok: false, error: BLUEPRINT_MESSAGES.unknown };
        if (!response.ok) return { ok: false, error: BLUEPRINT_MESSAGES.offline };
        let bytes;
        try { bytes = await readCapped(response, SCHEMATIC_BYTES_MAX); } catch { return { ok: false, error: BLUEPRINT_MESSAGES.offline }; }
        if (!bytes) return { ok: false, error: BLUEPRINT_MESSAGES.tooLarge };
        if (!bytes.length) return { ok: false, error: BLUEPRINT_MESSAGES.unreadable };
        return { ok: true, name: blueprintFileName(item.title), title: item.title, bytes };
    }

    /** The build's own page on the site (null when the list did not give one), or the site's home. */
    function pageUrl(id = null) {
        if (id === null) return BLUEPRINT_SITE;
        return (isBlueprintId(id) && known.get(id)?.pageUrl) || null;
    }

    return { browse, download, pageUrl };
}
