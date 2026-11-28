import { isGatewayBaseUrl } from './gateway-config.js';

// Operator-owned release metadata only. No files, environment or DNS queries.
// This proves URL shape, not that a deployment exists or is reachable.
const PRIVATE_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'home', 'test', 'invalid', 'example', 'onion'];
export const HOSTED_CONFIG_ERROR = 'Provide a public HTTPS gateway URL ending in /v1 when building a hosted release.';

export function isHostedGatewayUrl(value) {
    if (typeof value !== 'string' || value.length > 2048 || !isGatewayBaseUrl(value)) return false;
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.href !== value || url.port === '0') return false;
    const labels = url.hostname.split('.');
    if (labels.length < 2 || url.hostname.length > 253 || PRIVATE_SUFFIXES.includes(labels.at(-1))) return false;
    if (!/^[a-z][a-z0-9-]*$/.test(labels.at(-1))) return false;
    return labels.every((label) => label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
}

export function isHostedServiceConfig(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).length === 2 && Object.hasOwn(value, 'schema') && value.schema === 1
        && Object.hasOwn(value, 'gatewayUrl') && isHostedGatewayUrl(value.gatewayUrl);
}

export function createHostedServiceConfig(gatewayUrl) {
    if (!isHostedGatewayUrl(gatewayUrl)) throw Object.assign(new Error(HOSTED_CONFIG_ERROR), { code: 'EHOSTED_CONFIG' });
    return Object.freeze({ schema: 1, gatewayUrl });
}

export function hostedGatewayFromPackage(metadata) {
    return isHostedServiceConfig(metadata?.companionService) ? metadata.companionService.gatewayUrl : '';
}
