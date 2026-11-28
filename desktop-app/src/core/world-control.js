/**
 * Asking the game to open one of its worlds or to join a friend's world (Helper 0.16.0 world control,
 * companion-helper docs/session-contract.md "Friend play additions"). The app writes
 * <sessionsDir>/control-<pid>.json, {"version":1,"requestId":"<32 hex>","action":"open","world":"<save folder>"} or
 * {"version":1,"requestId":"<32 hex>","action":"join","address":"<code>.<relay domain>"}, through a temp file and a
 * rename; the Helper in that game answers once in control-<pid>.ack.json with state "started" or "failed" and a code,
 * after leaving any open world through the game's own save and quit. Neither file passes isSessionFileName. A game
 * whose Helper has no world control never answers: the request times out, the file goes, and the caller asks the
 * player instead. Everything is injectable.
 */

import { promises as fsPromises } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { MINECRAFT_VERSIONS } from '@companion/protocol';

export const WORLD_CONTROL_VERSION = 1;
export const WORLD_CONTROL_TIMEOUT_MS = 15000;
// The oldest game the Helper's world control can steer: Minecraft 1.20.5 (protocol 766). Older client shapes have none
// of its members, so their games never answer. Before 1.21.9 a game takes a request only from the menu (code in_world
// while a world is open). A request sent while the game is still loading waits in its file until loading has ended.
export const WORLD_CONTROL_PROTOCOL_MIN = 766;

/**
 * Whether a game of this world's version can take a join request: 1.20.5 or later, or a version not known here.
 * @param {{ version?: string|null, protocol?: number|null }|null} world The friend's shared world or invite.
 */
export function joinsByRequest(world, versions = MINECRAFT_VERSIONS) {
    const protocol = Number.isSafeInteger(world?.protocol) ? world.protocol : versions.find((row) => row.version === world?.version)?.protocol;
    return !Number.isSafeInteger(protocol) || protocol >= WORLD_CONTROL_PROTOCOL_MIN;
}
const POLL_MS = 200;
// The save folder names Minecraft makes, as the Helper checks them (WorldControl.safeFolder): no path characters, no
// control characters, not "." or "..", and no dot or space at its end.
function safeFolder(name) {
    if (typeof name !== 'string' || !name || name.length > 256 || name === '.' || name === '..' || /[. ]$/.test(name)) return false;
    for (const char of name) if (char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char)) return false;
    return true;
}
const ADDRESS = /^(?:[a-z0-9]{6}|[a-z0-9]{1,12}-[a-z0-9]{4})\.[a-z0-9.-]{3,240}$/;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function checkPid(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new TypeError('World control needs a game process id.');
}

/** The request's text, or a TypeError for a request the Helper would refuse. */
export function worldControlText({ requestId, action, world, address }) {
    if (typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId)) throw new TypeError('A request id is 32 hex characters.');
    if (action === 'open') {
        if (!safeFolder(world)) throw new TypeError('A save folder name.');
        return JSON.stringify({ version: WORLD_CONTROL_VERSION, requestId, action, world });
    }
    if (action === 'join') {
        if (typeof address !== 'string' || !ADDRESS.test(address)) throw new TypeError('A friend relay address.');
        return JSON.stringify({ version: WORLD_CONTROL_VERSION, requestId, action, address });
    }
    throw new TypeError('open or join.');
}

/**
 * @param {object} options Options.
 * @param {string} options.dir Sessions directory.
 * @param {number} options.pid The game's process id.
 * @param {{ action: 'open'|'join', world?: string, address?: string }} options.request What to ask.
 * @returns {Promise<{ ok: boolean, state: string|null, code: string }>} code: the Helper's (from_menu, left_world,
 *     failed, address_refused, ...) or no-answer / bad-request / io-error.
 */
export async function requestWorldControl({ dir, pid, request, timeoutMs = WORLD_CONTROL_TIMEOUT_MS, fsImpl = fsPromises,
    randomHex = () => randomBytes(16).toString('hex'), sleep = wait, now = () => Date.now() } = {}) {
    checkPid(pid);
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new TypeError('The sessions folder must be an absolute path.');
    const requestId = randomHex();
    let text;
    try { text = worldControlText({ requestId, ...request }); } catch { return { ok: false, state: null, code: 'bad-request' }; }
    const file = path.join(dir, `control-${pid}.json`);
    const ackFile = path.join(dir, `control-${pid}.ack.json`);
    const temp = path.join(dir, `control-${pid}.json.${randomHex().slice(0, 12)}.tmp`);
    try {
        await fsImpl.writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
        await fsImpl.rename(temp, file);
    } catch {
        await fsImpl.unlink(temp).catch(() => {});
        return { ok: false, state: null, code: 'io-error' };
    }
    const deadline = now() + timeoutMs;
    try {
        while (now() < deadline) {
            await sleep(POLL_MS);
            let answer = null;
            try { answer = JSON.parse(await fsImpl.readFile(ackFile, 'utf8')); } catch { answer = null; }
            if (answer?.version === WORLD_CONTROL_VERSION && answer.requestId === requestId && ['started', 'failed'].includes(answer.state)) {
                const code = typeof answer.code === 'string' && /^[a-z_]{1,40}$/.test(answer.code) ? answer.code : 'failed';
                return { ok: answer.state === 'started', state: answer.state, code };
            }
        }
        return { ok: false, state: null, code: 'no-answer' };
    } finally {
        await fsImpl.unlink(file).catch(() => {});
    }
}
