// Light that Aro's view works out itself where blocks changed. The terrain worker (voxel-mesh-worker.js) runs
// it on its own copy of the sections; this file does no work on load and touches no DOM.
//
// The light the sampler (src/companion/aro-view.js) reads from Mineflayer is the light the server sent with
// each chunk. After a block change the server sends none, because the game's own client works it out
// (measured 2026-11-13), so that light goes stale: a tunnel dug since keeps the 0 its stone had, a roof built
// since leaves the room under it at sky 15, a torch taken away leaves its light. This engine trusts the
// server's light as the baseline and repairs only what block changes broke, plus what fails two checks that
// vanilla light passes whatever the block shapes (`arrived`). It never works light out afresh for terrain no
// change touched: vanilla lets light past slabs, stairs and other shapes by rules this engine does not model,
// and a wholesale re-derivation would leak light through them. Stale light left over is the lesser harm.
//
// Each cell holds sky light << 4 | block light, the two channels worked out separately by the same code. What
// a block does to light comes from the sampler's `lightDefs` (`define`), per palette number:
//   filter  the light a cell takes from light entering it, 0..15; 15 stops light (opaque)
//   emit    the light the block gives, 0..15
//   pass    1 when light the view adds may go on through the cell
//   unsure  1 when the block may give light `emit` does not state (a lit furnace, glow lichen: minecraft-data's
//           emitLight is the default state's)
// Air (0) lets everything through. Unknown blocks (1) and palette numbers without facts yet are opaque. A cell
// neither opaque nor passing (a slab, stairs, a fence) is partial: light enters it but goes no further, and
// it gives its neighbours only its own emit. An opaque cell's stored sky light is never read; it gives its
// neighbours its emit, and no light the view spreads enters it.
// Block light the game gives may come from a block whose facts say it gives none, so the engine never takes
// block light away on the strength of those facts: only an air cell starts a removal when a section arrives
// (`checkCell`), a neighbour's stored block light supports a cell even when the neighbour is opaque (the game
// stores an emitter's light in its own cell: a lit furnace holds 13 there), and an unsure cell is never
// removed and gives what it holds. A cell the engine sees become opaque gets its own light written (sky 0,
// block its emit), so stale light in it never counts.
(() => {
    const { SECTION, CELLS, sectionKey } = globalThis.voxelGeometry;
    const SKY = 0, BLOCK = 1;
    // The six neighbours: west, east (x), down, up (y), north, south (z). `d ^ 1` is the opposite direction.
    const DOWN = 2, UP = 3;
    const INDEX_STEP = [1, 1, SECTION * SECTION, SECTION * SECTION, SECTION, SECTION];
    // A cell visit is one queue entry handled or one cell checked. A torch's light (level 14) fills a cone of
    // about 15,000 cells and a room lit again a few thousand, so 400,000 covers any ordinary change with room
    // to spare, while a pathological frame (a whole region changed at once) costs only a few milliseconds per
    // 100,000 visits on a slow PC before the worker meshes again; what is left continues on the next call.
    const BUDGET = 400000;
    // A queue entry packs its cell index (12 bits), its channel (1 bit) and a level (4 bits) into one number.
    const pack = (index, channel, level = 0) => index | channel << 12 | level << 13;

    function createLight(sections) {
        // How the keys of neighbouring sections differ (voxel-geometry.js packs x, z and y into one number).
        // A step past the build or world limit lands on a key no section can have, which reads as not held.
        const origin = sectionKey(0, 0, 0);
        const keyStep = [sectionKey(1, 0, 0) - origin, sectionKey(1, 0, 0) - origin, sectionKey(0, 1, 0) - origin,
            sectionKey(0, 1, 0) - origin, sectionKey(0, 0, 1) - origin, sectionKey(0, 0, 1) - origin];
        const filter = new Uint8Array(65536).fill(15), emit = new Uint8Array(65536), pass = new Uint8Array(65536), unsure = new Uint8Array(65536);
        filter[0] = 0; pass[0] = 1;
        // Lower first, then the cells to settle, then raise; then the next arrived section's checks. Each queue
        // holds section keys, the section objects (an entry whose section was dropped or replaced since is
        // skipped) and packed cells.
        const lower = { keys: [], sections: [], cells: [], head: 0 };
        const settle = { keys: [], sections: [], cells: [], head: 0 };
        const raise = { keys: [], sections: [], cells: [], head: 0 };
        const checks = new Set();
        // What changed since the last run: sections whose light array changed, and those whose mesh reads it.
        let changed = new Set(), remesh = new Set(), raised = 0, lowered = 0;
        // The neighbour `step` found.
        let nKey = 0, nSection = null, nIndex = 0;

        const cellOf = (section, i) => section.cells ? section.cells[i] : 0;
        const get = (section, i, channel) => channel === BLOCK ? section.light[i] & 15 : section.light[i] >> 4;
        const opaque = (cell) => filter[cell] >= 15;
        // The light a cell gives its neighbours: what it holds when it passes light, else only its own emit; an
        // unsure cell's block light also what it holds (a lit furnace's 13).
        function gives(section, i, channel, cell) {
            if (pass[cell]) return get(section, i, channel);
            if (channel === SKY) return 0;
            return unsure[cell] ? Math.max(emit[cell], get(section, i, channel)) : emit[cell];
        }
        // Light `level` going in direction `d` into a cell holding `cell` loses max(1, filter). Sky light at 15
        // going straight down into a cell that filters nothing stays 15, as in Minecraft.
        function into(level, d, cell, channel) {
            if (channel === SKY && d === DOWN && level === 15 && filter[cell] === 0) return 15;
            return level - (filter[cell] > 1 ? filter[cell] : 1);
        }
        // Finds the cell next to cell `i` of section `key` in direction `d` (nKey, nSection, nIndex); false
        // where that cell's section is not held.
        function step(key, section, i, d) {
            const coordinate = d < 2 ? i & 15 : d < 4 ? i >> 8 : (i >> 4) & 15, up = d & 1;
            if (up ? coordinate < 15 : coordinate > 0) {
                nKey = key; nSection = section; nIndex = up ? i + INDEX_STEP[d] : i - INDEX_STEP[d];
                return true;
            }
            nKey = up ? key + keyStep[d] : key - keyStep[d];
            nSection = sections.get(nKey);
            if (!nSection) return false;
            nIndex = up ? i - INDEX_STEP[d] * 15 : i + INDEX_STEP[d] * 15;
            return true;
        }
        // A cell with a neighbour in a section the worker does not hold: that neighbour may be what lights it.
        function edge(key, section, i) {
            for (let d = 0; d < 6; d++) if (!step(key, section, i, d)) return true;
            return false;
        }
        function put(key, section, i, channel, level) {
            const value = section.light[i], next = channel === BLOCK ? (value & 0xf0) | level : (value & 15) | level << 4;
            if (next === value) return;
            section.light[i] = next;
            changed.add(key); remesh.add(key);
            // meshSection reads the 26 sections round its own: a cell on a face, edge or corner is read by the
            // neighbours that touch it there.
            const x = i & 15, z = (i >> 4) & 15, y = i >> 8;
            if (x > 0 && x < 15 && y > 0 && y < 15 && z > 0 && z < 15) return;
            const xs = x === 0 ? -1 : x === 15 ? 1 : 0, ys = y === 0 ? -1 : y === 15 ? 1 : 0, zs = z === 0 ? -1 : z === 15 ? 1 : 0;
            for (let dy = Math.min(0, ys); dy <= Math.max(0, ys); dy++) for (let dz = Math.min(0, zs); dz <= Math.max(0, zs); dz++) {
                for (let dx = Math.min(0, xs); dx <= Math.max(0, xs); dx++) {
                    const near = key + dx * keyStep[0] + dy * keyStep[2] + dz * keyStep[4];
                    if (near !== key && sections.has(near)) remesh.add(near);
                }
            }
        }
        function push(queue, key, section, cell) { queue.keys.push(key); queue.sections.push(section); queue.cells.push(cell); }
        function drained(queue) {
            if (queue.head < queue.keys.length) return false;
            queue.keys.length = queue.sections.length = queue.cells.length = queue.head = 0;
            return true;
        }
        // Takes the light of a cell that may no longer be justified: a passing cell's removal goes on through
        // its neighbours (`lower`); a partial cell passes nothing on, so whatever still lights it raises it
        // again; an emitting cell settles back to its own light.
        function remove(key, section, i, channel, level) {
            put(key, section, i, channel, 0);
            lowered++;
            const cell = cellOf(section, i);
            if (pass[cell]) push(lower, key, section, pack(i, channel, level));
            else {
                for (let d = 0; d < 6; d++) {
                    if (!step(key, section, i, d)) continue;
                    const near = cellOf(nSection, nIndex);
                    if (gives(nSection, nIndex, channel, near) > 0) push(raise, nKey, nSection, pack(nIndex, channel));
                }
            }
            if (channel === BLOCK && emit[cell]) push(settle, key, section, pack(i, channel));
        }
        // One removal step (the classic breadth-first light removal): a neighbour holding less than the light
        // removed here, or sky 15 straight below sky 15, may have had it from here and goes too; one holding
        // as much or more has light of its own and raises the cells removed round it again. An edge cell is
        // kept and raises too, since what lights it may lie in the section not held; so is an unsure cell's
        // block light, since the block may light itself.
        function lowerOne(key, section, packed) {
            const i = packed & 4095, channel = packed >> 12 & 1, level = packed >> 13;
            for (let d = 0; d < 6; d++) {
                if (!step(key, section, i, d)) continue;
                const near = cellOf(nSection, nIndex);
                if (channel === BLOCK && unsure[near]) { push(raise, nKey, nSection, pack(nIndex, channel)); continue; }
                if (opaque(near)) {
                    if (channel === BLOCK && emit[near]) push(raise, nKey, nSection, pack(nIndex, channel));
                    continue;
                }
                const held = get(nSection, nIndex, channel);
                if (held === 0) continue;
                // `edge` and `remove` step on from the neighbour: keep where it is.
                const k = nKey, s = nSection, j = nIndex;
                if (held < level || (channel === SKY && d === DOWN && level === 15 && held === 15)) {
                    if (edge(k, s, j)) push(raise, k, s, pack(j, channel));
                    else remove(k, s, j, channel, held);
                } else push(raise, k, s, pack(j, channel));
            }
        }
        // A cell whose block changed, or an emitting cell a removal took: it holds what its neighbours give it,
        // its own emit and `floor` (sky only, see `changed`), and raises its neighbours from that.
        function settleOne(key, section, packed) {
            const i = packed & 4095, channel = packed >> 12 & 1, floor = packed >> 13, cell = cellOf(section, i);
            if (!opaque(cell)) {
                let level = Math.max(channel === BLOCK ? emit[cell] : 0, floor);
                for (let d = 0; d < 6; d++) {
                    if (!step(key, section, i, d)) continue;
                    level = Math.max(level, into(gives(nSection, nIndex, channel, cellOf(nSection, nIndex)), d ^ 1, cell, channel));
                }
                if (level > get(section, i, channel)) { put(key, section, i, channel, level); raised++; }
            }
            if (pass[cell] || (channel === BLOCK && emit[cell])) push(raise, key, section, pack(i, channel));
        }
        // One raising step (the classic breadth-first light spread): each neighbour that is not opaque takes
        // this cell's light less its filter when that is more than it holds, and goes on only if it passes.
        function raiseOne(key, section, packed) {
            const i = packed & 4095, channel = packed >> 12 & 1;
            const level = gives(section, i, channel, cellOf(section, i));
            if (level <= 1) return;
            for (let d = 0; d < 6; d++) {
                if (!step(key, section, i, d)) continue;
                const near = cellOf(nSection, nIndex);
                if (opaque(near)) continue;
                const next = into(level, d, near, channel);
                if (next <= get(nSection, nIndex, channel)) continue;
                put(nKey, nSection, nIndex, channel, next);
                raised++;
                if (pass[near]) push(raise, nKey, nSection, pack(nIndex, channel));
            }
        }
        // The two checks for a cell of a section that arrived, or of a neighbour's layer facing it. N2: light
        // flows between two adjacent cells that both pass, so a passing cell holds at least what each passing
        // neighbour gives it; where it does not (a tunnel dug since its chunk came, still dark beside lit
        // air), the neighbour raises it. N1: a lit cell that is no light source is lit by a neighbour holding
        // more, or for sky 15 by sky 15 straight above; where none does (a room roofed since its chunk came,
        // still at sky 15), its light goes. Edge cells skip N1: what lights them may lie in a section not held.
        // For block light only an air cell can fail N1, since any other block may give light its facts do not
        // state, and any neighbour's stored block light supports, an opaque one's included.
        function checkCell(key, section, i, seeds, sources) {
            const cell = cellOf(section, i);
            if (opaque(cell)) return;
            for (let channel = SKY; channel <= BLOCK; channel++) {
                const level = get(section, i, channel);
                if (pass[cell]) {
                    for (let d = 0; d < 6; d++) {
                        if (!step(key, section, i, d)) continue;
                        const near = cellOf(nSection, nIndex);
                        if (pass[near] && level < into(get(nSection, nIndex, channel), d ^ 1, cell, channel)) sources.push(nKey, nSection, pack(nIndex, channel));
                    }
                }
                if (level === 0 || (channel === BLOCK && cell !== 0)) continue;
                let supported = false, outside = false;
                for (let d = 0; d < 6 && !supported; d++) {
                    if (!step(key, section, i, d)) { outside = true; break; }
                    const near = cellOf(nSection, nIndex);
                    const held = channel === BLOCK ? Math.max(get(nSection, nIndex, channel), opaque(near) ? emit[near] : 0)
                        : opaque(near) ? 0 : get(nSection, nIndex, channel);
                    supported = held > level || (channel === SKY && d === UP && level === 15 && held === 15);
                }
                if (!supported && !outside) seeds.push(key, section, pack(i, channel, level));
            }
        }
        function check(key) {
            const section = sections.get(key);
            if (!section) return 1;
            // All checks first, on the light as it arrived; then the removals, all taken before any spreads
            // again, so a room's cells do not hold each other up; then the raises.
            const seeds = [], sources = [];
            let visits = CELLS;
            for (let i = 0; i < CELLS; i++) checkCell(key, section, i, seeds, sources);
            for (let d = 0; d < 6; d++) {
                const up = d & 1, nearKey = up ? key + keyStep[d] : key - keyStep[d], near = sections.get(nearKey);
                if (!near) continue;
                // The neighbour's layer facing this section: its cells stop being edge cells.
                const axis = d >> 1, layer = up ? 0 : 15;
                for (let a = 0; a < SECTION; a++) for (let b = 0; b < SECTION; b++) {
                    const i = axis === 0 ? (a * SECTION + b) * SECTION + layer : axis === 1 ? (layer * SECTION + a) * SECTION + b : (a * SECTION + layer) * SECTION + b;
                    checkCell(nearKey, near, i, seeds, sources);
                }
                visits += SECTION * SECTION;
            }
            for (let s = 0; s < seeds.length; s += 3) {
                const packed = seeds[s + 2];
                remove(seeds[s], seeds[s + 1], packed & 4095, packed >> 12 & 1, packed >> 13);
            }
            for (let s = 0; s < sources.length; s += 3) push(raise, sources[s], sources[s + 1], sources[s + 2]);
            return visits;
        }

        return {
            // The sampler's light facts, [[index, filter, emit, pass, unsure]] (aro-view.js `lightDefs`).
            define(lightDefs) {
                for (const fact of Array.isArray(lightDefs) ? lightDefs : []) {
                    const [index, f, e, p, u] = Array.isArray(fact) ? fact : [];
                    if (!Number.isInteger(index) || index < 2 || index > 65535) continue;
                    filter[index] = Math.min(15, Math.max(0, f | 0));
                    emit[index] = Math.min(15, Math.max(0, e | 0));
                    pass[index] = p === 1 && filter[index] < 15 ? 1 : 0;
                    unsure[index] = u === 1 ? 1 : 0;
                }
            },
            // A block change at cell `index` of section `key`, already stored (`oldCell` -> `newCell`). Takes
            // away the light the old block gave on (lower), then lets the cell take its neighbours' light and
            // give it on (settle, raise). `sampledLight` is the sampler's value (sky << 4 | block, or -1): stale,
            // except for one case. Where the cell above lies in a section the worker does not hold, it is the
            // only word on open sky there, so a cell light passes into keeps at least its sky.
            changed(key, index, oldCell, newCell, sampledLight) {
                const section = sections.get(key);
                if (!section || !Number.isInteger(index) || index < 0 || index >= CELLS) return;
                for (let channel = SKY; channel <= BLOCK; channel++) {
                    // Sky light does not depend on what a block gives, only on what it lets through.
                    if (filter[oldCell] === filter[newCell] && pass[oldCell] === pass[newCell]
                        && (channel === SKY || emit[oldCell] === emit[newCell])) continue;
                    // The light the old block gave its neighbours, read before the cell's own is written.
                    const level = gives(section, index, channel, oldCell);
                    let floor = 0;
                    // An opaque cell holds no sky and its own emit as block light; any other starts dark.
                    put(key, section, index, channel, opaque(newCell) && channel === BLOCK ? emit[newCell] : 0);
                    if (!opaque(newCell)) {
                        if (channel === SKY && index >> 8 === 15 && !sections.has(key + keyStep[UP]) && Number.isInteger(sampledLight) && sampledLight >= 0) floor = sampledLight >> 4 & 15;
                    }
                    if (level > 0) push(lower, key, section, pack(index, channel, level));
                    push(settle, key, section, pack(index, channel, floor));
                }
            },
            // A section arrived or was replaced: check it and its neighbours' facing layers (`checkCell`).
            arrived(key) { checks.add(key); },
            // Works through the queues for at most `budget` cell visits; what is left waits for the next call.
            // The result counts what changed since the last call, `changed` included.
            run(budget = BUDGET) {
                let visits = 0;
                while (visits < budget) {
                    if (!drained(lower)) {
                        const at = lower.head++;
                        if (sections.get(lower.keys[at]) === lower.sections[at]) lowerOne(lower.keys[at], lower.sections[at], lower.cells[at]);
                        visits++;
                    } else if (!drained(settle)) {
                        const at = settle.head++;
                        if (sections.get(settle.keys[at]) === settle.sections[at]) settleOne(settle.keys[at], settle.sections[at], settle.cells[at]);
                        visits++;
                    } else if (!drained(raise)) {
                        const at = raise.head++;
                        if (sections.get(raise.keys[at]) === raise.sections[at]) raiseOne(raise.keys[at], raise.sections[at], raise.cells[at]);
                        visits++;
                    } else if (checks.size) {
                        const key = checks.values().next().value;
                        checks.delete(key);
                        visits += check(key);
                    } else break;
                }
                const queued = lower.keys.length - lower.head + settle.keys.length - settle.head + raise.keys.length - raise.head + checks.size;
                const result = { sections: changed, remesh, done: queued === 0, stats: { raised, lowered, visits, queued } };
                changed = new Set(); remesh = new Set(); raised = lowered = 0;
                return result;
            },
            // Whether work waits for `run`.
            get pending() {
                return lower.head < lower.keys.length || settle.head < settle.keys.length || raise.head < raise.keys.length || checks.size > 0;
            }
        };
    }

    globalThis.voxelLight = { createLight, BUDGET };
})();
