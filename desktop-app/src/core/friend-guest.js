// Bring my Aro (owner decision 25, docs/multiplayer-launch-plan.md 2.6): the friend's side of a friend's Aro
// entering a host's world. The friend's Aro (the companion on this PC) joins a loopback port here as if the world
// were local; for each of its connections this asks for a guest proof (the Aro server signs one address and one
// name, 10 minutes), opens the relay's control port with { t: 'guest', v: 2, proof }, waits for { t: 'paired' }
// (the host's app connected the stream to its world) and then only carries bytes. Only the first packet is read: a
// status request (the companion asks the world's version before it logs in, engine game.js detectVersion) is answered
// here from the friend's shared version, because the host's Helper lets only logins through the relay
// (RelayAdmissionSpike: a status request through the relay is refused as protocol_error).
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { dialRelay, RELAY_LINE_MAX, RELAY_VERSION, relayLine, relayLineReader } from './relay-wire.js';

export const GUEST_PAIR_TIMEOUT_MS = 20000;
// A proof this close to its end is not used for a new connection.
const PROOF_MARGIN_MS = 60000;
const LOOPBACK = new Set(['127.0.0.1', '::ffff:127.0.0.1', '::1']);
// A handshake is a few dozen bytes, sent at once; a status exchange after it, two small packets. Bytes that do not
// finish a handshake within HANDSHAKE_WAIT_MS are no status request and go to the relay as they are.
const HANDSHAKE_MAX = 1024;
const HANDSHAKE_WAIT_MS = 250;
const STATUS_PACKET_MAX = 64;

// Minecraft's VarInt: { value, next } from offset, null while bytes are missing, { error } past five bytes.
function readVarInt(buffer, offset) {
    let value = 0;
    for (let at = offset, shift = 0; at < buffer.length; at++, shift += 7) {
        if (shift > 28) return { error: true };
        value |= (buffer[at] & 0x7f) << shift;
        if (!(buffer[at] & 0x80)) return { value, next: at + 1 };
    }
    return null;
}
function varInt(value) {
    const bytes = [];
    let rest = value >>> 0;
    do { let byte = rest & 0x7f; rest >>>= 7; if (rest) byte |= 0x80; bytes.push(byte); } while (rest);
    return Buffer.from(bytes);
}
const framed = (id, body) => { const payload = Buffer.concat([varInt(id), body]); return Buffer.concat([varInt(payload.length), payload]); };

/**
 * What the first packet of a connection asks for: { intent, length } with intent 1 for a status request and 2 (or 3) for
 * a login, null while it is incomplete, or { intent: -1 } when it is not a handshake.
 * @param {Buffer} buffer The connection's first bytes.
 * @returns {{ intent: number, length?: number } | null}
 */
export function handshakeIntent(buffer) {
    if (buffer[0] === 0xfe) return { intent: -1 }; // the legacy server list ping
    const size = readVarInt(buffer, 0);
    if (size === null) return null;
    if (size.error || size.value <= 0 || size.value > HANDSHAKE_MAX) return { intent: -1 };
    const end = size.next + size.value;
    if (buffer.length < end) return null;
    const id = readVarInt(buffer, size.next);
    if (!id || id.error || id.value !== 0) return { intent: -1 };
    const protocol = readVarInt(buffer, id.next);
    if (!protocol || protocol.error) return { intent: -1 };
    const address = readVarInt(buffer, protocol.next);
    if (!address || address.error) return { intent: -1 };
    const intent = readVarInt(buffer, address.next + address.value + 2);
    if (!intent || intent.error || intent.next !== end) return { intent: -1 };
    return { intent: intent.value, length: end };
}

/**
 * The status answer for the friend's world: its version name and protocol, nothing about its players.
 * @param {{ version: string, protocol: number }} status
 * @returns {Buffer} The framed status response packet.
 */
export function statusResponse({ version, protocol }) {
    const text = Buffer.from(JSON.stringify({ version: { name: version, protocol }, players: { max: 1, online: 0 }, description: { text: '' } }), 'utf8');
    return framed(0, Buffer.concat([varInt(text.length), text]));
}

/**
 * @param {object} options Options.
 * @param {Function} options.getProof async () => { proof, relay: { host, port, secure }, ttlSeconds, name } or null.
 * @param {{ version: string, protocol: number }} [options.status] The friend's shared world, for status requests.
 * @param {Function} [options.dialImpl] Relay dialer (tests).
 * @param {Function} [options.now] Clock.
 * @param {number} [options.pairTimeoutMs] How long the relay may take to pair.
 * @returns {{ events: EventEmitter, start: Function, stop: Function, port: Function, links: Function }} Emits 'paired',
 *     'refused' ({ reason }) and 'error'.
 */
export function createGuestConnector({ getProof, status = null, dialImpl = dialRelay, now = () => Date.now(), pairTimeoutMs = GUEST_PAIR_TIMEOUT_MS }) {
    const events = new EventEmitter();
    const links = new Set();
    let server = null;
    let cached = null; // { value, expiresAt }
    let stopped = false;
    let pairedShareId; // undefined before the first pairing, null on a relay that cannot prove the share.

    async function proof() {
        if (cached && cached.expiresAt - PROOF_MARGIN_MS > now()) return cached.value;
        const value = await getProof();
        if (!value) return null;
        cached = { value, expiresAt: now() + value.ttlSeconds * 1000 };
        return value;
    }

    // Connections still on their first packet, or answering a status request: closed by stop() too.
    const opening = new Set();
    // The first packet decides: a status request is answered here when the friend's version is known; anything else
    // goes to the relay with the bytes read so far.
    function accept(local) {
        opening.add(local);
        let head = Buffer.alloc(0), decided = false, timer = null;
        const drop = () => { opening.delete(local); clearTimeout(timer); local.destroy(); };
        const decide = (first) => {
            if (decided) return;
            decided = true;
            clearTimeout(timer);
            local.off('data', onHead);
            local.off('error', drop);
            local.off('close', drop);
            local.pause();
            if (first?.intent === 1 && status) { answerStatus(local, head.subarray(first.length)); return; }
            opening.delete(local);
            carry(local, head);
        };
        const onHead = (chunk) => {
            head = Buffer.concat([head, chunk]);
            const first = handshakeIntent(head);
            if (first !== null || head.length > HANDSHAKE_MAX + 5) decide(first);
        };
        timer = setTimeout(() => decide(null), HANDSHAKE_WAIT_MS);
        local.on('data', onHead);
        local.on('error', drop);
        local.on('close', drop);
    }
    // The friend's version for the status request (packet 0) and the same payload back for the ping (packet 1), then
    // the end; nothing of it goes to the relay.
    function answerStatus(local, rest) {
        let buffer = rest;
        const drop = () => { opening.delete(local); local.destroy(); };
        const answer = () => {
            for (;;) {
                const size = readVarInt(buffer, 0);
                if (size === null) return;
                if (size.error || size.value <= 0 || size.value > STATUS_PACKET_MAX) { drop(); return; }
                if (buffer.length < size.next + size.value) return;
                const body = buffer.subarray(size.next, size.next + size.value);
                buffer = buffer.subarray(size.next + size.value);
                const id = readVarInt(body, 0);
                if (id && !id.error && id.value === 0 && id.next === body.length) local.write(statusResponse(status));
                else if (id && !id.error && id.value === 1) { opening.delete(local); local.end(framed(1, body.subarray(id.next))); return; }
                else { drop(); return; }
            }
        };
        local.on('error', drop);
        local.on('close', () => opening.delete(local));
        local.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); answer(); });
        local.resume();
        answer();
    }

    function carry(local, head) {
        local.pause();
        local.setNoDelay?.(true);
        const link = { local, relay: null, timer: null };
        links.add(link);
        // The pairing wait ends with the link, so a link that failed early never reports a timeout later.
        const end = () => { links.delete(link); if (link.timer) { clearTimeout(link.timer); link.timer = null; } local.destroy(); link.relay?.destroy(); };
        local.on('error', end);
        local.on('close', end);
        void proof().then((answer) => {
            if (stopped || local.destroyed) return;
            if (!answer) { events.emit('refused', { reason: 'proof' }); end(); return; }
            let relay;
            try { relay = dialImpl(answer.relay); } catch { end(); return; }
            link.relay = relay;
            relay.setNoDelay?.(true);
            relay.on('error', end);
            relay.on('close', end);
            link.timer = setTimeout(() => { link.timer = null; events.emit('refused', { reason: 'timeout' }); end(); }, pairTimeoutMs);
            const lines = relayLineReader();
            const onData = (chunk) => {
                lines.push(chunk);
                const message = lines.next();
                if (message === undefined) { if (lines.waiting() > RELAY_LINE_MAX) end(); return; }
                relay.off('data', onData);
                clearTimeout(link.timer); link.timer = null;
                // After the relay's one line, the stream carries the game's bytes.
                const rest = lines.rest();
                if (message?.t !== 'paired') {
                    // A refused proof is not used again.
                    if (message?.reason === 'proof') cached = null;
                    if (message?.reason === 'world') pairedShareId = null;
                    events.emit('refused', { reason: typeof message?.reason === 'string' ? message.reason.slice(0, 40) : 'relay' });
                    end();
                    return;
                }
                const shareId = typeof message.shareId === 'string' && /^[a-f0-9]{32}$/.test(message.shareId) ? message.shareId : null;
                if (pairedShareId !== undefined && (!pairedShareId || shareId !== pairedShareId)) {
                    pairedShareId = null;
                    events.emit('refused', { reason: 'world' });
                    end();
                    return;
                }
                pairedShareId = shareId;
                if (rest.length) local.write(rest);
                relay.pipe(local);
                if (head.length) relay.write(head);
                local.pipe(relay);
                local.resume();
                events.emit('paired');
            };
            relay.on('data', onData);
            relay.write(relayLine({ t: 'guest', v: RELAY_VERSION, proof: answer.proof, ...(pairedShareId ? { shareId: pairedShareId } : {}) }));
        }, (error) => { events.emit('error', error); end(); });
    }

    return {
        events,
        canReconnect: () => !stopped && Boolean(pairedShareId),
        /** Listens on a free loopback port; resolves { port }. */
        start() {
            stopped = false;
            server = net.createServer((local) => {
                // Only this PC's companion joins here.
                if (!LOOPBACK.has(local.remoteAddress)) { local.destroy(); return; }
                accept(local);
            });
            server.on('error', (error) => events.emit('error', error));
            return new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve({ port: server.address().port }); });
            });
        },
        port: () => server?.address()?.port ?? null,
        links: () => links.size,
        async stop() {
            stopped = true;
            for (const link of links) { link.local.destroy(); link.relay?.destroy(); }
            links.clear();
            for (const local of opening) local.destroy();
            opening.clear();
            cached = null;
            pairedShareId = undefined;
            if (server?.listening) await new Promise((resolve) => server.close(() => resolve()));
            server = null;
        }
    };
}
