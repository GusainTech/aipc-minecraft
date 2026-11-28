import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCHEMATIC_MODULE } from './companion-runtime.js';

// How many cells Aro's build_schematic would place for a .litematic file (#219), counted by the engine's own
// reader in the staged companion (SCHEMATIC_MODULE: readLitematic, schematicWorkCells and the one-job limit
// SCHEMATIC_MAX_CELLS), so the app refuses exactly what the game would. The app knows no game version here, so
// every block counts as known; the game, which leaves out blocks its version lacks, never counts more.
// Runs in its own utility process (schematic-size-entry.js): reading a large file takes a second or more.
// Resolves to { ok: true, cells, max }, { ok: false, code: 'unreadable' }, or { ok: false, code: 'unsupported' }
// when the staged engine cannot count (one staged before the limit was shared).
export async function measureSchematic({ sourceDir, bytes } = {}) {
    if (typeof sourceDir !== 'string' || !path.isAbsolute(sourceDir) || !(bytes instanceof Uint8Array)) return { ok: false, code: 'unsupported' };
    let engine;
    try { engine = await import(pathToFileURL(path.join(sourceDir, ...SCHEMATIC_MODULE.split('/'))).href); } catch { return { ok: false, code: 'unsupported' }; }
    const { readLitematic, schematicWorkCells, SCHEMATIC_MAX_CELLS: max } = engine;
    if (typeof readLitematic !== 'function' || typeof schematicWorkCells !== 'function' || !Number.isSafeInteger(max)) return { ok: false, code: 'unsupported' };
    try { return { ok: true, cells: schematicWorkCells(readLitematic(bytes)), max }; } catch { return { ok: false, code: 'unreadable' }; }
}
