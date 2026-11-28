// The Aro Discord community (owner, 2026-11-02: a new server, since the first one was lost with
// its owner account). The website's public config may name another
// invitation; only Discord invitation links pass, under the same rules the server applies to
// COMPANION_DISCORD_URL (products/server/src/node/accounts/config.js). Pure module.

export const DISCORD_INVITE = 'https://discord.gg/eYPT82GcGu';

export function isDiscordInvite(value) {
    if (typeof value !== 'string' || value.length > 200) return false;
    let url;
    try { url = new URL(value); } catch { return false; }
    const invitePath = url.hostname === 'discord.gg' ? /^\/[A-Za-z0-9_-]+\/?$/
        : url.hostname === 'discord.com' ? /^\/invite\/[A-Za-z0-9_-]+\/?$/ : null;
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search && !url.hash
        && Boolean(invitePath?.test(url.pathname));
}
