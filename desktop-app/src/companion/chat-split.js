// Cuts Aro's long game chat lines between words (beta cross-check 2026-10-22: a 271-character
// reply reached the game as "...waiting for the livestock departme" / "nt to catch up.").
// The companion's Conversation splits a line wherever its 256th character falls (`splitChat` in
// engine/conversation/conversation.js; a vanilla server refuses a longer chat packet) and has no
// injection point for it. The companion stays unchanged (owner policy: no change, then patch, then
// fork), so the app wraps Conversation#send: a line over the limit is cut at its last space
// within the limit, and each piece goes through the companion's own send, which sends it as it is.
// Lines within the limit take the companion's path untouched. The words are unchanged; only the
// spaces at a cut are dropped. A word longer than the limit (a long link, text without
// spaces) is still cut by character, never inside a surrogate pair, and a piece that would
// begin with / gets a leading space, as the companion does. scripts/check-companion.js runs this
// against the staged Conversation, so a companion change to send fails the build.

export const CHAT_LIMIT = 256;
// Space, tab and the ideographic space; a no-break space is not a cut.
const SPACE = /[ \t\u3000]/;
const ORIGINAL = Symbol('aro.chatSplit.original');

const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff;

// Where to cut `rest` (longer than `limit`): the piece is rest.slice(0, end), the next one
// starts at `start`. A space is no use when the word after it is longer than a piece anyway.
function cutPoint(rest, limit) {
    for (let index = limit; index > 0; index--) {
        if (!SPACE.test(rest[index])) continue;
        let end = index;
        while (end > 0 && SPACE.test(rest[end - 1])) end--;
        if (!end) break;
        let start = index + 1;
        while (start < rest.length && SPACE.test(rest[start])) start++;
        let wordEnd = start;
        while (wordEnd < rest.length && !SPACE.test(rest[wordEnd])) wordEnd++;
        if (wordEnd - start > limit) break;
        return { end, start };
    }
    const end = isHighSurrogate(rest.charCodeAt(limit - 1)) ? limit - 1 : limit;
    return { end, start: end };
}

export function splitChatLine(text, limit = CHAT_LIMIT) {
    const pieces = [];
    let rest = text;
    while (rest.length > limit) {
        const { end, start } = cutPoint(rest, limit);
        pieces.push(rest.slice(0, end));
        rest = rest.slice(start);
        // A continuation beginning with / must stay chat, not a game command (the companion's rule).
        if (rest.startsWith('/')) rest = ` ${rest}`;
    }
    if (rest) pieces.push(rest);
    return pieces;
}

// Wraps Conversation.prototype.send(text, record, signal, beforeSend) and returns the undo.
export function installChatSplit(Conversation, { limit = CHAT_LIMIT } = {}) {
    const send = Conversation?.prototype?.send;
    if (typeof send !== 'function' || send.length !== 4) {
        throw new Error('The companion Conversation#send(text, record, signal, beforeSend) changed; update src/companion/chat-split.js');
    }
    if (send[ORIGINAL]) return () => {};
    function splitSend(text, record, signal, beforeSend) {
        const pieces = typeof text === 'string' ? splitChatLine(text, limit) : [];
        if (pieces.length < 2) return send.call(this, text, record, signal, beforeSend);
        return (async () => {
            for (const piece of pieces) {
                if (!(await send.call(this, piece, record, signal, beforeSend))) return false;
            }
            return true;
        })();
    }
    splitSend[ORIGINAL] = send;
    Conversation.prototype.send = splitSend;
    return () => { if (Conversation.prototype.send === splitSend) Conversation.prototype.send = send; };
}
