// The browser's way back to this app after a website sign-in (owner decision 2026-10-21): a loopback
// redirect (RFC 8252 section 7.3) instead of the heyaro:// scheme. Another app can claim a custom scheme
// on Windows and the browser asks before opening one; a listener on 127.0.0.1 needs no prompt and no
// registration, and other machines cannot reach it. It serves one pending sign-in and then closes.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const inline = (name) => readFileSync(new URL(`../renderer/assets/${name}`, import.meta.url)).toString('base64');
// The last page of the sign-in, as the website's Continue to Aro looks: Aro, a heading, one line. Everything is in the page.
const page = (title, text) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
    + `<style>@font-face{font-family:Inter;src:url(data:font/woff2;base64,${inline('InterVariable.woff2')}) format("woff2");font-weight:100 900}`
    + 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f9fb;color:#111a22;font:15px/1.5 Inter,"Segoe UI",sans-serif;text-align:center}main{max-width:480px;padding:24px}'
    + 'img{display:block;width:116px;height:auto;margin:0 auto 24px}h1{margin:0;font-size:44px;font-weight:800;line-height:1.05;letter-spacing:-.045em}p{margin:16px 0 0;color:#5e6770}</style>'
    + `</head><body><main><img alt="" src="data:image/webp;base64,${inline('aro-wave.webp')}"><h1>${title}</h1><p>${text}</p></main></body></html>`;
export const callbackPage = (kind) => (kind === 'done' ? page('You’re signed in.', 'You can close this tab.')
    : page('Back to Aro.', 'Sign-in did not finish here. Go back to the Aro app and select Sign in again.'));
const sameText = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// onCode(code) resolves true once the app has redeemed the code. The page says how it went.
export function startLoopbackCallback({ state, onCode, timeoutMs = 10 * 60000 }) {
    if (!TOKEN.test(state ?? '') || typeof onCode !== 'function') return Promise.reject(new Error('Invalid sign-in callback.'));
    let closed = false, used = false, port = 0;
    const server = http.createServer((req, res) => {
        const reply = (status, body) => {
            res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
                'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
            res.end(body);
        };
        let url;
        try { url = new URL(req.url, `http://127.0.0.1:${port}`); } catch { reply(400, callbackPage('failed')); return; }
        // Exactly this address (a rebound host name never matches), one path and the two parameters.
        if (req.method !== 'GET' || req.headers.host !== `127.0.0.1:${port}` || url.pathname !== '/callback') { reply(404, callbackPage('failed')); return; }
        const code = url.searchParams.get('code') ?? '', given = url.searchParams.get('state') ?? '';
        if (used || !TOKEN.test(code) || !TOKEN.test(given) || !sameText(given, state) || [...url.searchParams.keys()].length !== 2) { reply(400, callbackPage('failed')); return; }
        used = true;
        Promise.resolve().then(() => onCode(code)).then((ok) => {
            if (ok) { reply(200, callbackPage('done')); close(); } else { used = false; reply(200, callbackPage('failed')); }
        }, () => { used = false; reply(200, callbackPage('failed')); });
    });
    server.headersTimeout = 10000; server.requestTimeout = 15000;
    const timer = setTimeout(() => close(), timeoutMs);
    timer.unref?.();
    function close() {
        if (closed) return;
        closed = true; clearTimeout(timer);
        // An answer still being written finishes; idle keep-alive connections end now.
        server.close(); server.closeIdleConnections?.();
    }
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.removeListener('error', reject);
            server.unref();
            port = server.address().port;
            resolve({ redirectUri: `http://127.0.0.1:${port}/callback`, close });
        });
    });
}
