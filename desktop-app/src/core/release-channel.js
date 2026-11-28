// Where a hosted release lives besides the gateway: the website (sign-in, account, download) and
// the update feed. Pure: no IO, no electron.
//
// Both are derived from the installer-baked gateway URL, so a release has one operator input.
// Convention (owner decision 2026-10-19): the gateway is served at api.<site> and the website at
// <site>. For https://api.heyaro.app/v1 the website is https://heyaro.app and the update
// feed is https://heyaro.app/downloads/. A gateway host without the leading api. label serves
// the website on its own origin (local runs and single-host deployments).

export const UPDATE_FEED_PATH = '/downloads/';

/**
 * @param {unknown} gatewayUrl
 * @returns {string|null} The website origin, or null when the URL cannot be parsed.
 */
export function siteOriginForGateway(gatewayUrl) {
    if (typeof gatewayUrl !== 'string') return null;
    let url;
    try { url = new URL(gatewayUrl); } catch { return null; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const labels = url.hostname.split('.');
    if (url.protocol === 'https:' && labels.length >= 3 && labels[0] === 'api') {
        return `https://${labels.slice(1).join('.')}${url.port ? `:${url.port}` : ''}`;
    }
    return url.origin;
}

/**
 * @param {unknown} gatewayUrl
 * @returns {string|null} The generic update feed (a folder URL ending in /), or null.
 */
export function updateFeedUrlForGateway(gatewayUrl) {
    const site = siteOriginForGateway(gatewayUrl);
    return site ? new URL(UPDATE_FEED_PATH, site).href : null;
}
