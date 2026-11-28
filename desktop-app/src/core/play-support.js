import { describeMinecraftVersions, findMinecraftVersion } from '@companion/protocol';

// The companion's own labels for a version, worded for players.
export const VERSION_LABELS = Object.freeze({
    supported: 'Supported',
    compatible: 'Compatible',
    experimental: 'Preview'
});
const VERSION_NOTES = Object.freeze({
    supported: 'Aro has played this version.',
    compatible: 'Aro joins this version, but it has not been tested in live play yet.',
    experimental: 'Some newer blocks and game mechanics may not work yet.'
});
// "Java 1.20–1.20.6, 1.21–1.21.11, 26.1–26.3"
export const SUPPORTED_VERSIONS_TEXT = `Java ${describeMinecraftVersions()}`;

// User-facing availability: whether the companion joins this world. A known protocol is
// not proof that it can.
export function worldPlaySupport(world) {
    const result = (available, code, detail, row = null) => ({ available, code, detail,
        ...(row ? { version: row.version, status: row.status } : {}) });
    if (world?.host !== '127.0.0.1') {
        return result(false, 'local-world-required', 'Open a world on this PC. Friends\' servers, Realms and remote worlds are not supported yet.');
    }
    if (world?.versionStatus === 'pending') {
        return result(false, 'checking', 'Checking this world\'s Minecraft version…');
    }
    const protocol = world?.version?.protocol;
    if (world?.versionStatus !== 'ok' || !Number.isInteger(protocol) || protocol <= 0) {
        return result(false, 'version-unknown', 'Could not check this world\'s version. Keep the world open and try again.');
    }
    // The companion selects the version by its exact release name and requires its protocol.
    const name = typeof world.version.name === 'string' ? world.version.name.trim().slice(0, 64) : '';
    const row = findMinecraftVersion(name, protocol);
    if (row) return result(true, 'ready', `${VERSION_LABELS[row.status]}: Java ${row.version}. ${VERSION_NOTES[row.status]}`, row);
    return result(false, 'version-unsupported', `This world runs ${name ? `Java ${name}` : 'an unknown version'}. `
        + `Aro joins ${SUPPORTED_VERSIONS_TEXT}. Snapshots, Bedrock and Realms are not supported.`);
}
