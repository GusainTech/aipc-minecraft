// Why Aro could not join a modded world, read from the error the companion gave when its start failed
// (owner decision 2026-10-22, modpack stage 1 "don't break": Aro must fail cleanly where it cannot
// join, and must not advise a retry that fails the same way). M0b (docs/modpack-m0b-verification.md)
// measured three failures on real clients; the app showed each as "Could not start Aro. Keep the
// world open and try again.":
//   - Fabric and Quilt 1.21.1 with content mods: the companion's client cannot parse a packet with modded
//     data ("Parse error for play.toClient: ... array size is abnormally large"), so the companion leaves
//     right after joining. Open to LAN does the same, so it is not the Helper.
//   - NeoForge 26.1.2 with mods: the world kicks Aro ("...running NeoForge, but you are not..."); the
//     companion passes the reason as NBT JSON after "Minecraft rejected the invitation: ".
//   - Forge 26.1.2 with mods: Forge refuses a vanilla client at the handshake and only closes the
//     connection, so the companion sees "read ECONNRESET". That a world runs Forge or NeoForge comes from
//     the Helper's loader or the status ping (forgeData, isModded), never from the error itself.
// Each gets a reason code and its own copy; every other failure keeps the generic text. The companion code
// is not changed: this only reads the error the companion already reports.
//
// Two settings of a world turn Aro away the same way every time too (#249, a tester's four
// unverified_username kicks and one not_whitelisted on 2026-10-26). Aro joins without a Minecraft
// account (auth offline in the engine), and in vanilla 26.3 only a dedicated server refuses that: the
// integrated server behind the Helper's world and Open to LAN lets an unverified player in ("Failed to
// verify username but will let them in anyway!", ServerLoginPacketListenerImpl, isSingleplayer) and has
// no /whitelist command (Commands registers it for a dedicated server only).
//   - online-mode: the world checks Minecraft accounts (unverified_username; authservers_down when it
//     could not reach Mojang, which would refuse Aro all the same).
//   - not-whitelisted: the world lets in only the players on its whitelist. /whitelist add aro does not
//     help: the server looks the name up at Mojang first and finds another player's account named Aro.
//
// Modded worlds are joined through the Helper's bridge (docs/modpack-any.md; Helper 0.19.1 for 26.3), which
// answers the loader's checks for Aro. A world found without the Helper (an Open to LAN or typed port, so that
// game has no Helper) has no bridge, so its modded refusal says to restart Minecraft with the Aro app open, which
// loads the Helper (#591: a Fabric 26.3 player was told "can't join this modpack" eleven times). Only a refusal
// of a world that had the Helper keeps "can't join this modpack yet".

export const MODDED_JOIN_FAILURE_CODES = Object.freeze(['modded-data-unreadable', 'modded-client-required', 'modded-server-refused']);
export const JOIN_FAILURE_CODES = Object.freeze([...MODDED_JOIN_FAILURE_CODES, 'online-mode', 'not-whitelisted']);
export const MOD_LOADERS = Object.freeze({ neoforge: 'NeoForge', forge: 'Forge', fabric: 'Fabric', quilt: 'Quilt' });
// Loaders that turn a vanilla client away before it logs in when their mods need a modded client.
const FORGE_FAMILY = new Set(['neoforge', 'forge']);
const MAX_MESSAGE = 4000;
const MAX_SAID = 300;
const MAX_DEPTH = 16;

// The companion's client (minecraft-protocol) failing to read a packet the world sent.
const UNREADABLE = [/\b(?:Parse|Deserialization) error for [a-z]+\.toClient\b/i, /\barray size is abnormally large\b/i,
    /\bChunk size is \d+ but only \d+ was read\b/i];
// A world that turns away a client without its mod loader: NeoForge's negotiation, Forge ("This server
// has mods that require Forge to be installed on the client.") and Fabric API ("This server requires
// Fabric Loader and Fabric API installed on your client!").
const MODDED_CLIENT = [/\bneoforge\.network\.negotiation\.failure\.vanilla\.client\.not_supported\b/,
    /\bis running (?:NeoForge|Forge|Fabric|Quilt)\b[^.]*\bbut you are not\b/i, /\binstall (?:NeoForge|Forge|Fabric|Quilt)\b/i,
    /\brequires? (?:NeoForge|Forge|Fabric|Quilt)\b[^.]{0,80}\binstalled\b/i];
// A world's kick for these two settings: the vanilla translation key (a world sends no fallback), else its
// English text (the vanilla text, or Spigot's "You are not whitelisted on this server!").
const ACCOUNT_CHECK = /\bmultiplayer\.disconnect\.(?:unverified_username|authservers_down)\b|\bFailed to verify username\b|\bAuthentication servers are down\b/i;
const WHITELIST = /\bmultiplayer\.disconnect\.not_whitelisted\b|\bnot white-?listed\b/i;
// The companion's text for a world that kicked Aro while it joined.
const KICK = /Minecraft rejected the invitation:\s*/;
const NBT_TYPES = new Set(['byte', 'short', 'int', 'long', 'float', 'double', 'string', 'byteArray', 'intArray', 'longArray', 'list', 'compound', 'bool']);
// A JSON string body, also one the companion's cap cut short.
const JSON_STRING = '"((?:[^"\\\\]|\\\\.)*)';

// 'neoforge', 'forge', 'fabric' or 'quilt' (the Helper's loader or the status ping's), else null.
export function modLoaderOf(value) {
    const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return Object.hasOwn(MOD_LOADERS, key) ? key : null;
}

function loaderNamed(text) {
    for (const [key, pattern] of [['neoforge', /\bNeoForge\b/i], ['forge', /\bForge\b/i], ['quilt', /\bQuilt\b/i], ['fabric', /\bFabric\b/i]]) {
        if (pattern.test(text)) return key;
    }
    return null;
}

function parseJson(text) {
    try { return JSON.parse(text); } catch { return undefined; }
}

function unescapeJson(body) {
    const whole = body.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, '');
    const value = parseJson(`"${whole}"`);
    return typeof value === 'string' ? value : whole;
}

// prismarine-nbt's { type, value } tags as plain values: compounds become objects, lists arrays.
function fromNbt(node, depth = 0) {
    if (depth > MAX_DEPTH || node === null || typeof node !== 'object' || Array.isArray(node)) return node;
    if (!NBT_TYPES.has(node.type) || !Object.hasOwn(node, 'value')) return node;
    if (node.type === 'compound') return compound(node.value, depth);
    if (node.type === 'list') return list(node.value, depth);
    return node.value;
}

function compound(value, depth) {
    const out = {};
    if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) out[key] = fromNbt(child, depth + 1);
    return out;
}

function list(value, depth) {
    const items = Array.isArray(value?.value) ? value.value : [];
    if (value?.type === 'compound') return items.map((item) => compound(item, depth + 1));
    if (value?.type === 'list') return items.map((item) => list(item, depth + 1));
    return items;
}

// "%s" and "%1$s" placeholders, as Minecraft fills a translated text.
function fill(template, args) {
    let next = 0;
    return template.replace(/%(?:(\d+)\$)?([sd%])/g, (_match, index, kind) => {
        if (kind === '%') return '%';
        return (index ? args[Number(index) - 1] : args[next++]) ?? '';
    });
}

// The text of a chat component: text, a translation (its fallback, else its key) and the extra parts.
function componentText(node, depth = 0) {
    if (depth > MAX_DEPTH) return '';
    if (typeof node === 'string') return node;
    if (typeof node === 'number' || typeof node === 'boolean') return String(node);
    if (Array.isArray(node)) return node.map((child) => componentText(child, depth + 1)).join('');
    if (!node || typeof node !== 'object') return '';
    let text = typeof node.text === 'string' ? node.text : typeof node[''] === 'string' ? node[''] : '';
    const template = typeof node.fallback === 'string' ? node.fallback : typeof node.translate === 'string' ? node.translate : null;
    if (template !== null) {
        const args = Array.isArray(node.with) ? node.with.map((arg) => componentText(arg, depth + 1)) : [];
        text += fill(template, args);
    }
    if (Array.isArray(node.extra)) text += node.extra.map((child) => componentText(child, depth + 1)).join('');
    return text;
}

// A reason the companion's cap cut short is no longer JSON: read its text, fallback and arguments as they stand.
function salvage(raw) {
    const strings = (key) => [...raw.matchAll(new RegExp(`"${key}":(?:\\{"type":"string","value":)?${JSON_STRING}`, 'g'))]
        .map((match) => unescapeJson(match[1]));
    const listed = /"with":(?:\{"type":"list","value":\{"type":"string","value":)?\[((?:\s*"(?:[^"\\]|\\.)*"\s*,?)*)/.exec(raw);
    const args = listed ? [...listed[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => unescapeJson(match[1])) : [];
    const template = strings('fallback')[0] ?? strings('text').find(Boolean) ?? strings('translate')[0] ?? null;
    if (template !== null) return fill(template, args);
    return /^[[{"]/.test(raw) ? '' : raw;
}

function clean(text) {
    // eslint-disable-next-line no-control-regex
    const plain = String(text).replace(/§./g, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
    return plain.length > MAX_SAID ? `${plain.slice(0, MAX_SAID - 1).trimEnd()}…` : plain;
}

// The plain text of a kick reason as the companion passes it: NBT JSON (a configuration or play kick), a
// JSON chat component (also one sent as a JSON string), or plain text. A reason cut short still gives
// the text it has. '' when there is none.
export function kickReasonText(raw) {
    const value = String(raw ?? '').slice(0, MAX_MESSAGE).trim();
    if (!value) return '';
    let parsed = parseJson(value);
    if (typeof parsed === 'string' && /^[[{"]/.test(parsed.trim())) parsed = parseJson(parsed.trim()) ?? parsed;
    return clean(parsed === undefined ? salvage(value) : componentText(fromNbt(parsed)));
}

// error: { code, message } of the companion's failed start. hints: loader, the Helper's loader or the
// status ping's (modLoaderOf); knownModded, Aro already failed to join this game or world as a
// modded one (isModdedJoinFailure). Returns { code, loader, modded, said } (said: the world's own
// words, for the log) or null for every other failure.
export function classifyJoinFailure(error, { loader = null, knownModded = false } = {}) {
    const message = typeof error?.message === 'string' ? error.message.slice(0, MAX_MESSAGE) : '';
    const hint = modLoaderOf(loader);
    if (UNREADABLE.some((pattern) => pattern.test(message))) {
        return { code: 'modded-data-unreadable', loader: hint, modded: hint !== null || knownModded === true, said: '' };
    }
    const kick = KICK.exec(message);
    const said = kick ? kickReasonText(message.slice(kick.index + kick[0].length)) : '';
    // Only the world's own words: a setting of the world, whatever its mods.
    if (ACCOUNT_CHECK.test(said)) return { code: 'online-mode', loader: hint, modded: false, said };
    if (WHITELIST.test(said)) return { code: 'not-whitelisted', loader: hint, modded: false, said };
    if (MODDED_CLIENT.some((pattern) => pattern.test(`${said}\n${message}`))) {
        return { code: 'modded-client-required', loader: loaderNamed(said || message) ?? hint, modded: true, said };
    }
    // A Forge world drops a vanilla client before it logs in; on any other world a reset stays unexplained.
    // A world already known as modded that closes the connection before Aro is in (the companion's
    // "connection closed before entering the world", engine minecraft/player-app/game.js) refuses it the same way.
    const reset = error?.code === 'ECONNRESET' || /\bECONNRESET\b/.test(message)
        || (knownModded === true && /\bconnection closed before entering the world\b/i.test(message));
    if (reset && (FORGE_FAMILY.has(hint) || knownModded === true)) return { code: 'modded-server-refused', loader: hint, modded: true, said: '' };
    return null;
}

// A failure that says the world is modded, so a later reset on that game or world is read as a modded
// refusal too (the knownModded hint).
export function isModdedJoinFailure(code) {
    return MODDED_JOIN_FAILURE_CODES.includes(code);
}

const TITLES = Object.freeze({ modpack: 'Aro can’t join this modpack yet', world: 'Aro can’t join this world yet', restart: 'Restart Minecraft to bring Aro in' });
const STILL_WORKS = 'Worlds without content mods still work.';
// A modded world found without the Helper: the Helper loads into a Minecraft started while the Aro app is open.
const RESTART = 'Keep the Aro app open, close Minecraft and start it again, then open this world in singleplayer. You don’t need Open to LAN.';
// What does let Aro in (#249), checked on a real 26.3 server: a world the player opens in singleplayer,
// which the Helper or Open to LAN shares, and for a whitelist also /whitelist off.
const SINGLEPLAYER = 'Open a world in singleplayer to play with Aro.';
const SERVER_COPY = Object.freeze({
    'online-mode': { title: 'This world checks Minecraft accounts', detail: `Aro plays without an account, so it can’t join here. ${SINGLEPLAYER}`,
        error: `Aro can’t join a world that checks Minecraft accounts. ${SINGLEPLAYER}` },
    'not-whitelisted': { title: 'This world has a whitelist',
        detail: 'Aro isn’t on it, and /whitelist add aro adds a different player. Run /whitelist off on the server, or open a world in singleplayer.',
        error: 'Aro isn’t on this world’s whitelist. Run /whitelist off on the server, or open a world in singleplayer.' }
});

// What the player reads: a title and detail for Play together, and `error`, one line for the notice
// and the session status. None of them asks to try again; the app keeps that as an explicit choice.
// noHelper: the world was found without the Helper (Open to LAN or a typed port), so a modded refusal means the
// Helper's bridge was missing, not that the modpack cannot be joined.
export function describeJoinFailure({ code, loader = null, modded = false, noHelper = false } = {}) {
    const name = MOD_LOADERS[modLoaderOf(loader)] ?? null;
    const copy = (title, detail, why) => Object.freeze({ code, title, detail, error: `${title}: ${why}.` });
    if (Object.hasOwn(SERVER_COPY, code)) return Object.freeze({ code, ...SERVER_COPY[code] });
    if (noHelper === true && (code === 'modded-client-required' || code === 'modded-server-refused' || (code === 'modded-data-unreadable' && modded))) {
        return copy(TITLES.restart, `This world has mods${name ? ` (${name})` : ''}, and Aro joins modded worlds through its Helper, `
            + `which wasn’t running in this Minecraft. ${RESTART}`, 'the Aro Helper wasn’t running in this Minecraft');
    }
    switch (code) {
        case 'modded-data-unreadable':
            return modded
                ? copy(TITLES.modpack, `Aro can’t read some of the blocks, items or recipes its mods add, so it had to leave. ${STILL_WORKS}`,
                    'it can’t read some of what its mods add')
                : copy(TITLES.world, 'Aro can’t read some of this world’s data, so it had to leave. Mods that add blocks, items or recipes cause this, '
                    + 'and worlds without them still work.', 'it can’t read some of this world’s data');
        case 'modded-client-required':
            return copy(TITLES.modpack, `Its mods need a modded game client${name ? ` (${name})` : ''}, and Aro joins as a regular Minecraft player. ${STILL_WORKS}`,
                'its mods need a modded game client');
        case 'modded-server-refused':
            return copy(TITLES.modpack, name
                ? `This ${name} world closed Aro’s connection while it was joining. ${name} does this when a world’s mods need a modded game client. ${STILL_WORKS}`
                : `This world closed Aro’s connection while it was joining. Modded worlds do this when their mods need a modded game client. ${STILL_WORKS}`,
            'the world closed the connection while Aro was joining');
        default:
            return null;
    }
}
