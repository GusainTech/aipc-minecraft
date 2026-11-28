// Answers the Helper bridge's aro:hello question (docs/modpack-stage2-design.md 4.1; the wire
// format is companion-helper docs/session-contract.md). On a modded world the Helper (0.6.0+) asks
// every loopback login one login plugin question before the server sees it; the answer, an HMAC of
// the question's nonce under the world's secret, tells the Helper this connection is aro.
//
// Owner rule (2026-10-23): compatibility and connection only. This changes nothing the engine
// decides, sees or does. minecraft-protocol answers every login plugin question "not understood", as the
// vanilla client does (src/client/pluginChannels.js). This wraps its createClient export, which
// mineflayer's loader calls at join time (lib/loader.js), and on each new client puts one listener
// in front of that default: aro:hello is answered, every other question still goes to minecraft-
// protocol's own listener. mineflayer.createBot itself is not wrapped, so the engine's identity
// checks on it (engine/minecraft/player-app/game.js) stay true.
//
// Before 1.13 (protocol 393) there are no login plugin questions. For those versions the client
// carries a host token instead: "\0aro1:" and the token after the handshake's host (minecraft-
// protocol's client.tagHost, src/client/setProtocol.js), which the Helper (0.9.0+) checks and
// removes before the server reads the host. From 1.13 Forge reads the text after the first NUL as
// its network version, so newer versions never get the token.

import { createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

export const HELLO_CHANNEL = 'aro:hello';
export const HELLO_MESSAGE_ID = 0x61726f;
export const HELLO_VERSION = 1;
const MAC_LABEL = Buffer.from('aro:hello/1', 'ascii');
const NONCE_BYTES = 32;
const HELLO_SECRET = /^[0-9a-f]{64}$/;
const ORIGINAL = Symbol('aro.hello.original');
export const HOST_TOKEN_PREFIX = '\0aro1:';
export const HOST_TOKEN_MAX_PROTOCOL = 392;
const HOST_MAC_LABEL = Buffer.from('aro:host/1', 'ascii');
const HOST_NONCE_BYTES = 16;
const HOST_MAC_BYTES = 16;

function varInt(value) {
    const out = [];
    let v = value >>> 0;
    while (v > 0x7f) {
        out.push((v & 0x7f) | 0x80);
        v >>>= 7;
    }
    out.push(v);
    return Buffer.from(out);
}

// The answer data for a question's data (u8 version + 32-byte nonce), or null when the question is
// not one this version can answer.
export function helloAnswer(secretHex, questionData, bodyData) {
    if (!HELLO_SECRET.test(secretHex ?? '') || !Buffer.isBuffer(questionData)
        || questionData.length !== 1 + NONCE_BYTES || questionData[0] !== HELLO_VERSION) return null;
    const mac = createHmac('sha256', Buffer.from(secretHex, 'hex')).update(MAC_LABEL).update(questionData.subarray(1)).digest();
    const name = Buffer.from(String(bodyData ?? '').slice(0, 200), 'utf8');
    return Buffer.concat([Buffer.from([HELLO_VERSION]), mac, varInt(name.length), name]);
}

// The host suffix for a client before 1.13: the prefix and base64url (no padding) of a 16-byte
// nonce, the time in unix seconds (u64 big-endian) and the first 16 bytes of
// HMAC-SHA256(secret, "aro:host/1" nonce time username). The nonce and time make a copied
// handshake useless after a while. Null without a valid secret.
export function hostToken(secretHex, username, { nonce = randomBytes(HOST_NONCE_BYTES), nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
    if (!HELLO_SECRET.test(secretHex ?? '') || !Buffer.isBuffer(nonce) || nonce.length !== HOST_NONCE_BYTES
        || !Number.isSafeInteger(nowSeconds) || nowSeconds < 0) return null;
    const time = Buffer.alloc(8);
    time.writeBigUInt64BE(BigInt(nowSeconds));
    const mac = createHmac('sha256', Buffer.from(secretHex, 'hex')).update(HOST_MAC_LABEL).update(nonce).update(time)
        .update(Buffer.from(String(username ?? ''), 'utf8')).digest().subarray(0, HOST_MAC_BYTES);
    return HOST_TOKEN_PREFIX + Buffer.concat([nonce, time, mac]).toString('base64url');
}

// minecraft-protocol as mineflayer (from the staged engine) loads it, and the minecraft-data
// version the companion parses with; the answer names it so the Helper can record it.
export const GAME_MODULE = 'minecraft/player-app/game.js';
export function loadProtocol(companionSourceDir) {
    const fromEngine = createRequire(path.join(companionSourceDir, ...GAME_MODULE.split('/')));
    const fromMineflayer = createRequire(fromEngine.resolve('mineflayer'));
    const protocol = fromMineflayer('minecraft-protocol');
    const fromProtocol = createRequire(fromMineflayer.resolve('minecraft-protocol'));
    let bodyData = 'minecraft-data';
    try { bodyData = `minecraft-data ${fromProtocol('minecraft-data/package.json').version}`; } catch { /* the name alone */ }
    return { protocol, bodyData };
}

// Puts the answer in front of minecraft-protocol's default on every client it creates from now on.
// Returns the uninstall function. Without a valid secret nothing is installed.
export function installAroHello(protocol, { secret, bodyData }) {
    if (!HELLO_SECRET.test(secret ?? '') || typeof protocol?.createClient !== 'function') return () => {};
    if (protocol.createClient[ORIGINAL]) return () => {};
    const original = protocol.createClient;
    const createClient = function createClient(...args) {
        const client = original.apply(this, args);
        try { answerOn(client, secret, bodyData); } catch { /* the client keeps minecraft-protocol's own answer */ }
        try { tagHostOn(client, args[0], secret); } catch { /* the client sends the plain host */ }
        return client;
    };
    createClient[ORIGINAL] = original;
    protocol.createClient = createClient;
    return () => {
        if (protocol.createClient === createClient) protocol.createClient = original;
    };
}

// createClient has set options.protocolVersion and, offline, client.username before it returns;
// the handshake is written later, on connect. A fake host would replace the token, so none is added then.
function tagHostOn(client, options, secret) {
    const protocolVersion = options?.protocolVersion;
    if (!client || options?.fakeHost || !Number.isInteger(protocolVersion) || protocolVersion > HOST_TOKEN_MAX_PROTOCOL) return;
    const token = hostToken(secret, client.username);
    if (token) client.tagHost = (client.tagHost ?? '') + token;
}

function answerOn(client, secret, bodyData) {
    if (typeof client?.listeners !== 'function') return;
    const defaults = client.listeners('login_plugin_request');
    client.removeAllListeners('login_plugin_request');
    client.on('login_plugin_request', function onLoginPluginRequest(packet) {
        const data = packet?.channel === HELLO_CHANNEL && packet.messageId === HELLO_MESSAGE_ID
            ? helloAnswer(secret, packet.data, bodyData) : null;
        if (data) {
            client.write('login_plugin_response', { messageId: packet.messageId, data });
            return;
        }
        for (const listener of defaults) listener.call(client, packet);
    });
}
