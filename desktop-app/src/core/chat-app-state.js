import { isChatAppState } from '@companion/protocol';

// What the app tells the app chat about itself with each message (protocol CHAT_APP_STATE_FIELDS), so Aro answers
// "why did you leave?" or "my world isn't showing" from what the app knows instead of guessing. Codes, counts and
// flags only: never a world's name, address, port or path, and nothing the player typed.
const CODE = /^[a-z0-9][a-z0-9_.:-]{0,47}$/;
const code = (value) => (typeof value === 'string' && CODE.test(value) ? value : undefined);
const count = (value) => Math.min(99, Math.max(0, value));

/**
 * @param {object} now
 * @param {string} now.version the app's version.
 * @param {string} now.helper the Helper's state (services.js HELPER_STATES).
 * @param {boolean} [now.bedrock] only Minecraft Bedrock is running.
 * @param {object[]} [now.worlds] the rows Play together lists (services.js listWorlds).
 * @param {string} now.session the play session's state (companion-session.js).
 * @param {boolean} [now.rival] the running session is a Rival game.
 * @param {string|null} [now.lastStop] why the last play of this app run ended (companion-session.js 'stopped').
 * @param {string|null} [now.inviteFailure] why the last Play together did not start (services.js inviteFailureCode).
 * @returns {object|null} the `app` field of a chat request, or null when nothing valid is left.
 */
export function chatAppState({ version, helper, bedrock = false, worlds = [], session, rival = false, lastStop = null, inviteFailure = null } = {}) {
    const rows = Array.isArray(worlds) ? worlds.filter((row) => row !== null && typeof row === 'object') : [];
    const playing = session === 'starting' || session === 'in-game' || session === 'stopping';
    const fields = {
        version: typeof version === 'string' && /^[0-9][0-9a-z.+-]{0,23}$/i.test(version) ? version : undefined,
        helper: code(helper),
        session: code(session),
        mode: playing ? (rival ? 'rival' : 'mine') : undefined,
        last_stop: code(lastStop),
        invite_failure: code(inviteFailure),
        join_failure: code(rows.find((row) => row.joinFailure?.code)?.joinFailure.code),
        world_issue: code(rows.find((row) => row.playSupport?.available !== true)?.playSupport?.code),
        worlds: count(rows.length),
        ready_worlds: count(rows.filter((row) => row.playSupport?.available === true).length),
        bedrock: bedrock === true ? true : undefined
    };
    const state = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    return isChatAppState(state) ? state : null;
}
