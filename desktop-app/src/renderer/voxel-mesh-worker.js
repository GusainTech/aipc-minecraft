/* global importScripts */
importScripts('voxel-geometry.js', 'voxel-light.js');
// Aro's view keeps its own copy of the terrain here, section by section, so a mesh job names a section
// instead of cloning the world (voxel-view.js). Messages run in the order they were posted, so a mesh
// request sees every update posted before it, and an update posted after it cannot change the job.
//   { type: 'update', seq, defs, tiles: [[key, slot]], tints, lights: [[index, filter, emit, pass, unsure]], drop: [key],
//     sections: [{ key, cells, light, biomes }], changes: [[key, index, cell, light or -1]] }, applied in that
//     order; a key is [sx, sy, sz]. `seq` counts the view's updates.
//   { type: 'mesh', id, key } -> { id, solid, water, missingDefs, missingTiles, missingTints }, the two
//     vertex arrays transferred; any failure -> { id, error: true }.
// The light of the sections it holds is worked out again where blocks changed (voxel-light.js): sections that
// arrive are checked and a change's own light is never stored (the sampler's is stale), so after each update
// with sections or changes, and whenever unfinished light work goes on, the worker posts
//   { type: 'light', seq, sections: [[sectionKey, light]], remesh: [sectionKey] }: the new light of every
//   section whose light changed or that a change in the update touched (the view wrote the change's light
//   into its own copy), each a copy transferred, and the sections whose mesh reads a changed cell. `seq` is
//   the last update applied before it; a section key is voxel-geometry.js's sectionKey number.
const { CELLS, sectionKey, meshSection } = globalThis.voxelGeometry;
const sections = new Map(), defs = new Map(), tiles = new Map();
const light = globalThis.voxelLight.createLight(sections);
let tints = [], seq = 0, timer = null;
// Sections a change touched since the last light message.
const touched = new Set();
function update(data) {
    for (const def of data.defs ?? []) defs.set(def.index, def);
    for (const [key, slot] of data.tiles ?? []) tiles.set(key, slot);
    if (data.tints) tints = data.tints;
    if (data.lights) light.define(data.lights);
    if (Number.isInteger(data.seq)) seq = data.seq;
    for (const key of data.drop ?? []) sections.delete(sectionKey(...key));
    for (const { key, cells, light: lit, biomes } of data.sections ?? []) {
        const id = sectionKey(...key);
        sections.set(id, { cells, light: lit, biomes });
        light.arrived(id);
    }
    for (const [key, index, cell, lit] of data.changes ?? []) {
        const id = sectionKey(...key), section = sections.get(id);
        if (!section) continue;
        // A block placed in an all-air section gives it cells of its own.
        section.cells ??= new Uint16Array(CELLS);
        const before = section.cells[index];
        section.cells[index] = cell;
        light.changed(id, index, before, cell, lit);
        touched.add(id);
    }
}
// Runs the waiting light work within the engine's budget and posts what changed; work left over goes on
// after the messages already queued, or with the next message, whichever comes first.
function relight() {
    if (!light.pending && !touched.size) return;
    // Read on each run, so a test can lower it to see unfinished work go on.
    const result = light.run(globalThis.voxelLight.BUDGET);
    const keys = new Set([...result.sections, ...touched]);
    touched.clear();
    const lights = [], transfer = [];
    for (const key of keys) {
        const section = sections.get(key);
        if (!section) continue;
        const copy = section.light.slice();
        lights.push([key, copy]); transfer.push(copy.buffer);
    }
    const remesh = [...result.remesh].filter((key) => sections.has(key));
    if (lights.length || remesh.length) self.postMessage({ type: 'light', seq, sections: lights, remesh }, transfer);
    if (!result.done && timer === null) {
        timer = setTimeout(() => {
            timer = null;
            try { relight(); } catch { self.postMessage({ id: null, error: true }); }
        }, 0);
    }
}
self.onmessage = ({ data }) => {
    try {
        if (data.type === 'mesh') {
            // A mesh shows finished light when the budget allows.
            relight();
            const mesh = meshSection(sections, data.key, defs, tiles, tints);
            self.postMessage({ id: data.id, ...mesh }, [mesh.solid.buffer, mesh.water.buffer]);
        } else if (data.type === 'update') {
            update(data);
            relight();
        } else throw new Error('unknown message');
    } catch {
        self.postMessage({ id: data?.id ?? null, error: true });
    }
};
