// The friend relay's wire as the player app speaks it (products/relay): one connection per stream, TLS to the relay
// (plain TCP in tests), JSON lines first and the game's bytes after. Shared by friend-relay.js (the host's side) and
// friend-guest.js (a friend's Aro).
import net from 'node:net';
import tls from 'node:tls';

export const RELAY_VERSION = 2;
// A relay line is at most this long: a longer unfinished one ends the connection.
export const RELAY_LINE_MAX = 2048;

/** Connects to the relay: TLS with the host name for SNI (none for an IP address), plain TCP when secure is false. */
export function dialRelay({ host, port, secure }) {
    return secure ? tls.connect({ host, port, ...(net.isIP(host) ? {} : { servername: host }) }) : net.connect({ host, port });
}

/** One relay line: the message as JSON and a newline. */
export const relayLine = (message) => `${JSON.stringify(message)}\n`;

/**
 * Relay lines from a connection's chunks. push adds what arrived; next takes the next whole line's message (null for
 * a line that is not JSON) or answers undefined while no whole line has come; rest takes the bytes after the lines
 * read (the game's bytes, once the relay paired the stream); waiting is how many bytes wait for a newline.
 */
export function relayLineReader() {
    let pending = Buffer.alloc(0);
    return {
        push(chunk) { pending = Buffer.concat([pending, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]); },
        next() {
            const nl = pending.indexOf(10);
            if (nl < 0) return undefined;
            const line = pending.subarray(0, nl);
            pending = pending.subarray(nl + 1);
            try { return JSON.parse(line.toString('utf8')); } catch { return null; }
        },
        rest() { const out = pending; pending = Buffer.alloc(0); return out; },
        waiting: () => pending.length
    };
}
