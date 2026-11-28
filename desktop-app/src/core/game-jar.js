import path from 'node:path';
import { isGameDirectoryPath } from './active-game.js';

// Aro's view draws blocks with the shapes and textures of the player's own Minecraft client jar
// (src/companion/aro-view-worker.cjs). Each launcher keeps that jar somewhere else, so the view reads the jar of
// the game that is running: the main process reads hints from that game's command line (gameJarHints in
// active-game.js) and this turns them into the places to look, best first. The worker opens only the first of
// them that holds block assets, then the official launcher's default folder, then none ("Simple view").
// Main process only; the list goes to the companion process for its view and nowhere else.

export const MAX_GAME_JARS = 12;
// Minecraft release names: 1.20.1, 1.21.11, 26.3.
const RELEASE = /^\d{1,3}(?:\.\d{1,3}){1,3}$/;
const VERSION_JAR = /\\versions\\([^\\]+)\\[^\\]+\.jar$/i;
const CLIENT_LIBRARY = /\\minecraft-([^\\]+)-client\.jar$/i;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The client jars to try for a game of this Minecraft version, best first:
 *   1. a classpath jar that is exactly this version's client (versions\<v>\<v>.jar, minecraft-<v>-client.jar):
 *      the very file the running game loaded;
 *   2. this version's client beside each launcher folder the hints name, in both layouts
 *      (<root>\versions\<v>\<v>.jar: the official launcher, with or without --workDir, the Modrinth App's meta
 *      folder, CurseForge's Install folder; <root>\libraries\com\mojang\minecraft\<v>\minecraft-<v>-client.jar:
 *      Prism and MultiMC): a modded game keeps the vanilla jar there even when it does not load it (Forge);
 *   3. a classpath jar of a modded version id that names this version as a whole word (1.20.1-forge-47.2.0,
 *      fabric-loader-0.16.5-1.21.1): a launcher may run a copy of the client under that id. Last, because such a
 *      jar may hold only a loader; the worker skips a jar without block assets.
 * The version is the Minecraft one (the world's), never a launcher's id, so 1.21 never matches 1.21.1.
 * @param {{ jars?: string[], roots?: string[] } | null | undefined} hints From readActiveGameProcess.
 * @param {string} version Minecraft release name of the running world.
 * @returns {string[]} Absolute Windows paths, at most MAX_GAME_JARS.
 */
export function gameJarCandidates(hints, version) {
    if (typeof version !== 'string' || !RELEASE.test(version)) return [];
    const jars = Array.isArray(hints?.jars) ? hints.jars.filter(isGameDirectoryPath) : [];
    const roots = Array.isArray(hints?.roots) ? hints.roots.filter(isGameDirectoryPath) : [];
    const exact = [], modded = [];
    const word = new RegExp(`(?:^|[^0-9.])${escape(version)}(?:$|[^0-9.])`, 'i');
    for (const jar of jars) {
        const file = path.win32.normalize(jar);
        const library = CLIENT_LIBRARY.exec(file);
        if (library) { if (library[1] === version) exact.push(file); continue; }
        const id = VERSION_JAR.exec(file)?.[1];
        if (!id || path.win32.basename(file, path.win32.extname(file)).toLowerCase() !== id.toLowerCase()) continue;
        if (id === version) exact.push(file);
        else if (word.test(id)) modded.push(file);
    }
    const beside = roots.flatMap((root) => [
        path.win32.join(root, 'versions', version, `${version}.jar`),
        path.win32.join(root, 'libraries', 'com', 'mojang', 'minecraft', version, `minecraft-${version}-client.jar`)
    ]);
    const seen = new Set(), out = [];
    for (const file of [...exact, ...beside, ...modded]) {
        const key = file.toLowerCase();
        if (seen.has(key) || !isGameDirectoryPath(file)) continue;
        seen.add(key);
        out.push(file);
    }
    return out.slice(0, MAX_GAME_JARS);
}
