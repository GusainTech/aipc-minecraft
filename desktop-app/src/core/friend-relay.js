// The player's side of the friend relay (owner decision 2026-11-11). Dials out to the relay, gets the account's
// fixed public address, and for every friend the relay announces opens a data connection and a connection to the
// world on this PC. Friends reach the world from 127.0.0.2, so the Helper can tell them from Aro (127.0.0.1 / ::1)
// and keeps out anyone who is not signed in to Minecraft. A friend's Aro (owner decision 25) arrives with the name
// the Aro server signed for it; it reaches the world from 127.0.0.3 once admitGuest listed that name for the Helper.
// Nothing here reads or changes the game traffic.
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { dialRelay, RELAY_LINE_MAX, RELAY_VERSION, relayLine, relayLineReader } from './relay-wire.js';

export const FRIEND_SOURCE_ADDRESS = '127.0.0.2';
export const GUEST_SOURCE_ADDRESS = '127.0.0.3';
const ADDRESS = /^(?:[a-z0-9]{6}|[a-z0-9]{1,12}-[a-z0-9]{4})\.[a-z0-9.-]{3,240}$/;
const ID = /^[0-9a-f]{16}$/;
const GUEST_NAME = /^[A-Za-z0-9_]{3,16}$/;

/**
 * relay: { host, port, secure } of the relay's control port. ticket: from the gateway. world: { port } of the
 * Helper's loopback listener, and for the server list { owner, version, protocol } (each may be null).
 * admitGuest: async (name) => boolean, lists a friend's Aro for the Helper before its connection opens.
 * Emits 'ready' ({ address }), 'friend', 'guest' ({ name }), 'error', 'closed'. An error whose message ends in
 * "replaced" means the same account opened its address elsewhere and this host must not retry.
 */
export function createRelayHost({ relay, ticket, world, shareId, admitGuest = () => Promise.resolve(false), sourceAddress = FRIEND_SOURCE_ADDRESS,
    guestSourceAddress = GUEST_SOURCE_ADDRESS, dialImpl = dialRelay, connectImpl = net.connect }) {
    const events = new EventEmitter();
    let control = null;
    let address = null;
    let closed = false;
    const links = new Set();

    function link(id, localAddress, guest) {
        let data, game;
        try {
            data = dialImpl(relay);
            game = connectImpl({ host: '127.0.0.1', port: world.port, localAddress });
        } catch {
            data?.destroy(); game?.destroy();
            return;
        }
        const entry = { data, game, guest: Boolean(guest) };
        links.add(entry);
        const end = () => { links.delete(entry); data.destroy(); game.destroy(); };
        data.on('error', end); game.on('error', end);
        data.on('close', end); game.on('close', end);
        data.setNoDelay?.(true); game.setNoDelay?.(true);
        data.write(relayLine({ t: 'data', v: RELAY_VERSION, id, code: address.split('.')[0] }));
        data.pipe(game);
        game.pipe(data);
        if (guest) events.emit('guest', { name: guest });
        else events.emit('friend');
    }

    async function openGuest(id, name) {
        let admitted = false;
        try { admitted = await admitGuest(name) === true; } catch { admitted = false; }
        // Not listed: the relay's pairing times out and the guest's app hears it closed.
        if (admitted && !closed && control && !control.destroyed) link(id, guestSourceAddress, name);
    }

    function start() {
        control = dialImpl(relay);
        control.setNoDelay?.(true);
        const lines = relayLineReader();
        const facts = { owner: world.owner ?? null, version: world.version ?? null, protocol: world.protocol ?? null };
        control.write(relayLine({ t: 'hello', v: RELAY_VERSION, ticket, world: facts, ...(shareId ? { shareId } : {}) }));
        control.on('data', (chunk) => {
            lines.push(chunk);
            for (let m; (m = lines.next()) !== undefined;) {
                if (m?.t === 'ready' && typeof m.address === 'string' && ADDRESS.test(m.address)) {
                    address = m.address;
                    events.emit('ready', { address });
                } else if (m?.t === 'open' && address && typeof m.id === 'string' && ID.test(m.id)) {
                    if (m.guest === undefined) link(m.id, sourceAddress, null);
                    else if (typeof m.guest === 'string' && GUEST_NAME.test(m.guest)) void openGuest(m.id, m.guest);
                } else if (m?.t === 'ping') {
                    control.write(relayLine({ t: 'pong' }));
                } else if (m?.t === 'error') {
                    events.emit('error', new Error(`relay refused: ${String(m.reason).slice(0, 40)}`));
                }
            }
            if (lines.waiting() > RELAY_LINE_MAX) control.destroy();
        });
        control.on('error', (e) => events.emit('error', e));
        control.on('close', () => {
            for (const l of links) { l.data.destroy(); l.game.destroy(); }
            links.clear();
            if (!closed) events.emit('closed');
        });
    }

    return {
        events,
        start,
        address: () => address,
        /** Friends' connections open now (a friend's Aro not counted). */
        friends: () => [...links].filter((entry) => !entry.guest).length,
        /** Tells the relay how many players the world has, for friends' server lists. */
        reportPlayers(online, max) {
            if (!control || control.destroyed || !Number.isSafeInteger(online) || !Number.isSafeInteger(max)) return;
            control.write(relayLine({ t: 'status', online, max }));
        },
        stop() {
            closed = true;
            control?.destroy();
            for (const l of links) { l.data.destroy(); l.game.destroy(); }
            links.clear();
        }
    };
}
