import { isLoopbackAddress, isUnspecifiedAddress, snapshotTcp as tcpSnapshot } from '@companion/minecraft-lan/netstat.js';
import { readActiveGameProcess, realGameDirectory } from './active-game.js';
import { fileTimeToMs, findOpenWorldFolder } from './world-key.js';

// The save of a world opened to LAN or added by its port, found the way a Helper world's is
// (SessionSource.identifyWorld): the one game process listening on that port on this PC, its
// --gameDir and the one save it holds open. Main process only; the paths never leave it. Any
// doubt gives no identity, and the world is then keyed by its name (src/core/world-key.js). Once that game
// process is read, `gameJars` (where its client jar may lie, for Aro's view) comes with every answer.
export async function identifyLocalWorld(port, {
    signal,
    snapshotTcp = () => tcpSnapshot(),
    inspectGameProcess = readActiveGameProcess,
    validateGameDirectory = realGameDirectory,
    findOpenWorld = findOpenWorldFolder
} = {}) {
    let jars = {}, folderOnly = {};
    // A failure after the game folder was verified still names it (a problem report reads that game's mods and log).
    const fail = (reason) => ({ ok: false, reason, ...jars, ...folderOnly });
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail('bad-port');
    try {
        const rows = await snapshotTcp();
        if (signal?.aborted) return fail('cancelled');
        const listeners = new Set((Array.isArray(rows) ? rows : [])
            .filter((row) => row?.state === 'LISTENING' && row.local?.port === port
                && (isLoopbackAddress(row.local.address) || isUnspecifiedAddress(row.local.address)))
            .map((row) => row.pid));
        if (listeners.size !== 1) return fail(listeners.size ? 'several-listeners' : 'no-listener');
        const [pid] = listeners;
        const proc = await inspectGameProcess(pid, { signal });
        if (signal?.aborted) return fail('cancelled');
        if (!proc || proc.pid !== pid) return fail('not-a-game');
        if (proc.gameJars) jars = { gameJars: proc.gameJars };
        if (!proc.source) return fail('game-folder-unavailable');
        const gameDir = validateGameDirectory(proc.source);
        folderOnly = { gameDir };
        const open = findOpenWorld(gameDir, { notBeforeMs: fileTimeToMs(proc.createdAt) });
        return open.ok ? { ok: true, gameDir, folder: open.folder, ...jars } : fail(open.reason);
    } catch { return fail(signal?.aborted ? 'cancelled' : 'game-folder-unavailable'); }
}
