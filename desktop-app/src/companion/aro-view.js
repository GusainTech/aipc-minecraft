// Aro's view in Aro Mini: what Aro would see, drawn with the player's own Minecraft. This side
// reads the blocks and entities round Aro from the engine's Mineflayer world (read only) and sends
// them as block state ids; aro-view-worker.cjs turns each new state into the shape and textures from
// the client jar of the game the player runs, and the mini window (renderer/voxel-view.js) draws them.
// Blocks go as world-aligned 16x16x16 sections, each read and sent only when it is new or changed;
// the camera and the entities are relative to `origin`, which moves only every few blocks so the
// preview can interpolate across recentering.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

// The blocks within 24 of Aro across and 20 up and down, as the whole box covered before sections.
const REACH = 24, RISE = 20;
const SIZE = 16, CELLS = SIZE * SIZE * SIZE, COLUMNS = SIZE * SIZE;
// This runs every 50 ms in the process that runs Aro's game connection and decisions, so time spent
// here delays Aro. The whole box used to cost 12 ms every 750 ms (about 1.6% of the time, in one
// 12 ms stall); one section costs 0.2-0.5 ms (prismarine-chunk columns, 2026-11-12). 2 ms per tick
// reads four to ten sections, so a fresh view fills nearest first within about a second at 4% of
// the time and never stalls Aro for more than 2 ms plus one section; once filled, the one background
// section per tick costs well under 1%.
export const VIEW_BUDGET_MS = 2;
// Mineflayer applies the server's light updates without an event. The server sends one within a
// tick or two of a block change and later ones as its light engine catches up, so a changed section
// and its six face neighbours are read again soon after and once more a second later.
const RECHECK_MS = [250, 1000];
// More pending single-cell changes than this in one section go as the whole section (contract).
const MAX_CHANGES = 256;
const AIR = 0;
const UNKNOWN = 1;
// Crack marks on blocks being mined (contract below). Minecraft's client forgets a mark that got no
// update for 400 ticks (LevelRenderer, 20 s): a player who walked off mid-dig leaves no mark for ever.
const MARK_EXPIRE_MS = 20000;
// Each miner works on one block at a time, so a handful covers Aro and the few players who can mine near
// it at once; the nearest go when more mine together. The view checks the same number.
export const MAX_MARKS = 8;
// Blocks that broke (`bursts`, contract below). The server tells players near a block someone broke with
// the level event 2001 (LevelEvent.PARTICLES_DESTROY_BLOCK, its data the block state's id), which the game
// client answers with the block's fragments (LevelRenderer.levelEvent -> ParticleEngine.destroy).
export const BREAK_EVENT = 2001;
// A burst rides in every frame for this long (five frames at 20 Hz), so a frame the view missed does not
// lose it; the view draws each id once. A burst is a one-off: an older one has nothing left to show.
export const BURST_KEEP_MS = 250;
// Breaks within those 250 ms, newest kept: a player breaks at most a few blocks in that time; a command
// that destroys a whole region would otherwise fill frames with hundreds. The view checks the same number.
export const MAX_BURSTS = 16;
// The faces Mineflayer names a dig by (prismarine-world's BlockFace, the game's Direction order): down, up,
// north, south, west, east.
const FACES = 6;
// The arm swing (contract below). The game swings an arm for six ticks; a second swing restarts it only
// once four ticks of the first have gone (LivingEntity.swing: swingTime >= half the duration), which is
// why a miner's arm pumps every 200 ms. Frames carry the start of each swing this long, so the view can
// still play it behind its interpolation delay (view-motion.js keeps the last few).
export const SWING_RESTART_MS = 200;
const SWING_KEEP_MS = 1000;
// Mojang's Pose enum, which the entity metadata `pose` holds (Mineflayer reads 2 as sleeping too). Its
// first members (STANDING 0, FALL_FLYING 1, SLEEPING 2, SWIMMING 3, SPIN_ATTACK 4, CROUCHING 5) have kept
// their numbers since 1.14; minecraft-data has the `pose` key (index 6 on 1.20 to 26.1) but not the enum.
const POSES = { 2: 'sleeping', 5: 'crouching' };
// The game's ten crack textures, stage 0 to 9 (assets/minecraft/textures/block/destroy_stage_N.png).
export const DESTROY_TEXTURES = Object.freeze(Array.from({ length: 10 }, (_, stage) => `block/destroy_stage_${stage}`));
const NO_CELLS = new Uint16Array(CELLS);
// A column of a chunk in which nothing stops sky light: every cell is above this height.
const NO_TOP = -32768;
// Each X of a row of cells asked for as itself (see lightOrder).
const IN_ORDER = Uint8Array.from({ length: 16 }, (_, x) => x);
const AIR_NAMES = new Set(['air', 'cave_air', 'void_air', 'structure_void', 'light']);
// The engine's block model reader in the staged engine (engine/minecraft/player-app/).
export const BLOCK_MODELS_MODULE = 'minecraft/player-app/minecraft-block-models.js';
const WORKER = new URL('./aro-view-worker.cjs', import.meta.url);
// Mobs and dropped items without a drawn shape are a box in a colour close to their own.
const ACTOR_COLORS = {
    sheep: 0xe6e6e6, cow: 0x4a3a2a, mooshroom: 0xa8302a, pig: 0xf0a3a0, chicken: 0xf2f2f2, horse: 0x8a5a32,
    wolf: 0xd8d2cc, cat: 0xc9a46a, fox: 0xd8742c, villager: 0x8a6a4a, iron_golem: 0xcfc8bf, spider: 0x3a332c,
    enderman: 0x1b1b1f, slime: 0x7cc35d, witch: 0x4a3a5a, item: 0xd8b25a, experience_orb: 0xb8e04a
};

// Without the jar or the engine's reader: every block is a cube (blocks you walk through are left
// out), which the mini window colours by name.
export function fallbackModels(registry) {
    return {
        jar: false,
        request(type, fields) {
            if (type === 'states') {
                return Promise.resolve({ jar: false, textures: [], defs: fields.states.map((id) => {
                    const block = registry?.blocksByStateId?.[id];
                    const liquid = /water|lava/.test(block?.name ?? '');
                    const solid = block?.boundingBox !== 'empty' || liquid;
                    return { id, name: block?.name ?? 'unknown', cube: solid && !block?.transparent, fluid: liquid, box: solid, quads: [] };
                }) });
            }
            if (type === 'entities') return Promise.resolve({ textures: [], defs: fields.names.map((name) => ({ name, model: null })) });
            // No jar, no item shapes: Simple view draws empty hands (its characters are plain boxes anyway).
            if (type === 'items') return Promise.resolve({ textures: [], defs: fields.names.map((name) => ({ name, quads: null })) });
            // No jar, no crack textures: the view darkens a block being mined instead.
            if (type === 'textures') return Promise.resolve({ textures: [] });
            return Promise.resolve({ textures: [], png: null });
        },
        close() {}
    };
}

// One worker per game session: the jar is read once, however often the player opens the view.
// gameJars: where the running game's client jar may lie, best first (src/core/game-jar.js); the worker
// tries them before the official launcher's folder.
export function createViewModels({ engineDir, version, gameVersion, registry, gameJars = [] }) {
    const fallback = fallbackModels(registry);
    let worker = null, failed = !engineDir || !version, next = 0;
    const pending = new Map();
    function fail() {
        failed = true;
        for (const resolve of pending.values()) resolve(null);
        pending.clear();
        void worker?.terminate();
        worker = null;
    }
    function start() {
        try {
            worker = new Worker(fs.readFileSync(WORKER, 'utf8'), { eval: true, workerData: {
                modelsUrl: pathToFileURL(path.join(engineDir, ...BLOCK_MODELS_MODULE.split('/'))).href, version, gameVersion,
                gameJars: Array.isArray(gameJars) ? gameJars : [] } });
            worker.unref();
            worker.on('message', (reply) => { pending.get(reply?.id)?.(reply); pending.delete(reply?.id); });
            worker.on('error', fail);
            worker.on('exit', () => { if (worker) fail(); });
        } catch { fail(); }
    }
    return {
        version,
        async request(type, fields) {
            if (!failed && !worker) start();
            if (failed) return fallback.request(type, fields);
            const id = ++next;
            const reply = await new Promise((resolve) => { pending.set(id, resolve); worker.postMessage({ id, type, ...fields }); });
            return reply && !reply.error ? reply : fallback.request(type, fields);
        },
        close() { const running = worker; worker = null; failed = true; void running?.terminate(); }
    };
}

// Grass, leaves and water colours of each biome ([grass, foliage, water]), as Minecraft draws them;
// any other overworld biome takes the plains colours.
const PLAINS = [0x91bd59, 0x77ab2f, 0x3f76e4];
const BIOME_TINTS = {
    forest: [0x79c05a, 0x59ae30], flower_forest: [0x79c05a, 0x59ae30], dark_forest: [0x507a32, 0x59ae30],
    birch_forest: [0x88bb67, 0x6ba941], old_growth_birch_forest: [0x88bb67, 0x6ba941],
    taiga: [0x86b783, 0x68a464], old_growth_pine_taiga: [0x86b87f, 0x68a464], old_growth_spruce_taiga: [0x86b87f, 0x68a464],
    snowy_taiga: [0x80b497, 0x60a17b], snowy_plains: [0x80b497, 0x60a17b], ice_spikes: [0x80b497, 0x60a17b],
    snowy_slopes: [0x80b497, 0x60a17b], grove: [0x80b497, 0x60a17b], frozen_peaks: [0x80b497, 0x60a17b], jagged_peaks: [0x80b497, 0x60a17b],
    snowy_beach: [0x83b593, 0x64a278], frozen_river: [0x80b497, 0x60a17b, 0x3938c9], frozen_ocean: [0x80b497, 0x60a17b, 0x3938c9],
    deep_frozen_ocean: [0x80b497, 0x60a17b, 0x3938c9], cold_ocean: [0x8eb971, 0x71a74d, 0x3d57d6], deep_cold_ocean: [0x8eb971, 0x71a74d, 0x3d57d6],
    lukewarm_ocean: [0x8eb971, 0x71a74d, 0x45adf2], deep_lukewarm_ocean: [0x8eb971, 0x71a74d, 0x45adf2], warm_ocean: [0x8eb971, 0x71a74d, 0x43d5ee],
    ocean: [0x8eb971, 0x71a74d], deep_ocean: [0x8eb971, 0x71a74d], river: [0x8eb971, 0x71a74d],
    jungle: [0x59c93c, 0x30bb0b], bamboo_jungle: [0x59c93c, 0x30bb0b], sparse_jungle: [0x64c73f, 0x3eb80f],
    savanna: [0xbfb755, 0xaea42a], savanna_plateau: [0xbfb755, 0xaea42a], windswept_savanna: [0xbfb755, 0xaea42a],
    desert: [0xbfb755, 0xaea42a], badlands: [0x90814d, 0x9e814d], eroded_badlands: [0x90814d, 0x9e814d], wooded_badlands: [0x90814d, 0x9e814d],
    swamp: [0x6a7039, 0x6a7039, 0x617b64], mangrove_swamp: [0x6a7039, 0x8db127, 0x3a7a6a],
    meadow: [0x83bb6d, 0x63a948, 0x0e4ecf], cherry_grove: [0xb6db61, 0xb6db61, 0x5db7ef],
    windswept_hills: [0x8ab689, 0x6da36b], windswept_gravelly_hills: [0x8ab689, 0x6da36b], windswept_forest: [0x8ab689, 0x6da36b],
    stony_peaks: [0x9abe4b, 0x82ac1e], mushroom_fields: [0x55c93f, 0x2bbb0f]
};
export const tintsOf = (name) => {
    const [grass, foliage, water] = BIOME_TINTS[name] ?? [];
    return [grass ?? PLAINS[0], foliage ?? PLAINS[1], water ?? PLAINS[2]];
};

// Block states as palette numbers: 0 air, 1 unknown, 2 and up one number per state in this sampler.
function paletteIndex(state, blocks, palette) {
    let index = palette.get(state);
    if (index === undefined) {
        const block = blocks[state];
        index = !block ? UNKNOWN : AIR_NAMES.has(block.name) ? AIR : palette.size + 2;
        // A full palette (65,534 states in one view) shows the rest as unknown.
        if (index > 0xffff) index = UNKNOWN;
        palette.set(state, index);
    }
    return index;
}

// What the view needs to work light out after a block change (src/renderer/voxel-light.js), for a block
// state: [filter, emit, pass, unsure]. `filter` is the light the block takes from light entering it (minecraft-data's
// filterLight: stone and tinted glass 15, leaves, water, ice and lava 1, air, glass, slabs, stairs and fences
// 0); minecraft-data's `transparent` says nothing about light (a slab or a fence is not transparent and
// filters nothing). A state without filterLight counts as 15: the view then adds no light through it, the
// safe side, since light leaking where the game has none is worse than light left stale. `emit` is its
// emitLight. `pass` is 1 when light the view adds may go on through the cell: it filters less than 15 and
// has no collision box or exactly one full cube, the shapes the view's light treats as open. A slab, stairs,
// a fence, a pane, a door, a carpet, a chest, a ladder or farmland takes light but passes none on, since the
// game lets light past such shapes by face rules the view does not model. `unsure` is 1 when the block may
// give light its `emit` does not state: minecraft-data's emitLight is the default state's, so glow lichen
// (7 in the game, its default state has no faces) and a lit furnace, lamp, candle, sea pickle, cave vine,
// respawn anchor or copper bulb read as giving none, and the view would take their real light away. A block
// with one of the state properties that switch such light (UNSURE_STATES) or one of the blocks whose light
// depends on other state (UNSURE_BLOCKS) is unsure. Marking a block unsure wrongly only leaves stale light
// at it; leaving one unmarked wrongly removes real light, so when in doubt it is marked. The state `level`
// is not in the list: it is the height of water and lava and the fill of a cauldron, none of which changes
// what the block gives, and an unsure sea would keep every torch's light that once spread into it. The light
// block, whose `level` is its light, is named instead.
const FULL_CUBE = [0, 0, 0, 1, 1, 1];
const UNSURE_STATES = new Set(['lit', 'berries', 'pickles', 'candles', 'charges']);
const UNSURE_BLOCKS = new Set(['glow_lichen', 'light', 'vault', 'trial_spawner', 'creaking_heart', 'firefly_bush', 'sculk_sensor', 'calibrated_sculk_sensor']);
export function lightFacts(registry, state) {
    const block = registry?.blocksByStateId?.[state];
    const level = (value, missing) => Number.isFinite(value) ? Math.min(15, Math.max(0, Math.round(value))) : missing;
    const filter = level(block?.filterLight, 15), emit = level(block?.emitLight, 0);
    let open = block?.boundingBox === 'empty';
    const shapes = registry?.blockCollisionShapes;
    if (!open && block && shapes?.blocks && shapes.shapes) {
        const entry = shapes.blocks[block.name];
        const id = Array.isArray(entry) ? entry[state - block.minStateId] : entry;
        const boxes = shapes.shapes[id];
        open = Array.isArray(boxes) && boxes.length === 1 && Array.isArray(boxes[0]) && FULL_CUBE.every((value, i) => boxes[0][i] === value);
    }
    const unsure = UNSURE_BLOCKS.has(block?.name) || (Array.isArray(block?.states) && block.states.some((property) => UNSURE_STATES.has(property?.name)));
    return [filter, emit, filter < 15 && open ? 1 : 0, unsure ? 1 : 0];
}

// prismarine-chunk (1.41.0, loadParsedLight) reads each light array of a chunk packet eight bytes at a
// time as a big-endian word, but the server's array is plain bytes with two cells in each. So within
// every row of 16 cells along X it returns another cell's light: asked for x 0..15 it reads the cells
// 14 15 12 13 10 11 8 9 6 7 4 5 2 3 0 1 (every game version from 1.20 to 26.3; in a real 1.21.6 world
// on 2026-11-13 a room closed on all sides read sky light 15 and the wall beside it 0). Caves, torchlight
// and shade were all drawn at the wrong cells. `lightOrder` asks the column's own class instead of
// assuming this: it loads one section whose cell at x holds light x, reads it back, and returns for
// each x the x to ask the column for. A library that reads in order gets the identity, and so does a
// column the check cannot run on (the tests' fakes).
const orders = new WeakMap();
export function lightOrder(column) {
    const Column = column?.constructor;
    if (typeof Column !== 'function' || Column === Object || typeof column.loadParsedLight !== 'function') return IN_ORDER;
    const known = orders.get(Column);
    if (known) return known;
    let order = IN_ORDER;
    const bytes = new Uint8Array(CELLS / 2);
    for (let i = 0; i < CELLS; i += 1) bytes[i >> 1] |= (i & 15) << (4 * (i & 1));
    // The masks name the second light section (the first is the extra one below the world): a list of
    // 64-bit numbers up to 26.1, bytes from 26.3.
    for (const [mask, none] of [[[[0, 2]], [[0, 0]]], [Uint8Array.of(2), Uint8Array.of(0)]]) {
        try {
            const probe = new Column({ minY: 0, worldHeight: SIZE });
            probe.loadParsedLight([bytes], [], mask, none, none, none);
            const ask = new Uint8Array(SIZE).fill(255);
            for (let x = 0; x < SIZE; x += 1) {
                const got = probe.getSkyLight({ x, y: 0, z: 0 });
                if (Number.isInteger(got) && got >= 0 && got < SIZE) ask[got] = x;
            }
            if (!ask.includes(255)) { order = ask; break; }
        } catch { /* The other form of the masks, or the identity. */ }
    }
    orders.set(Column, order);
    return order;
}

// Reads one section into buffers reused for every read: `cells` (palette numbers), `light` (sky light
// << 4 | block light) and `biomes` (one per X/Z column, a number into the tints list). The caller
// copies them only when the section goes out, so a background read that finds nothing new allocates
// nothing. Cell index (y * 16 + z) * 16 + x, as the contract with the view says.
function createSectionReader(palette, biomes) {
    const cells = new Uint16Array(CELLS), light = new Uint8Array(CELLS), columnBiome = new Uint8Array(COLUMNS);
    const opaque = new Uint8Array(CELLS), emit = new Uint8Array(CELLS), sky = new Uint8Array(COLUMNS);
    // A cell is queued again only when its block light rises, which happens at most 15 times.
    const flood = new Uint16Array(CELLS * 16);
    const local = { x: 0, y: 0, z: 0 };

    // Mineflayer reports sky light 0 where the server sent no sky light for a section, and anything
    // there would be drawn black. prismarine-chunk keeps one entry per light section (one extra
    // below and above the world): the array the server sent, a zero array where the server marked
    // the section empty, and null where it sent nothing. Minecraft's client reads a section without
    // sky data from the bottom layer of the nearest section above that has data, and 15 when none
    // does (open air above the terrain). Only the overworld has sky light. Fills `sky` and returns
    // true when that rule applies; a column without these fields (the tests' fakes) keeps its values.
    function unsentSky(column, sy, hasSky) {
        const layers = column.skyLightSections, minY = column.minY;
        if (!Array.isArray(layers) || !Number.isInteger(minY)) return false;
        const index = sy - (minY >> 4) + 1;
        if (index >= 0 && index < layers.length && layers[index]) return false;
        if (!hasSky) { sky.fill(0); return true; }
        let above = Math.max(0, index + 1);
        while (above < layers.length && !layers[above]) above += 1;
        if (above >= layers.length) { sky.fill(15); return true; }
        local.y = minY + (above - 1) * SIZE;
        const ask = lightOrder(column);
        for (let z = 0; z < SIZE; z += 1) {
            local.z = z;
            for (let x = 0; x < SIZE; x += 1) {
                local.x = ask[x];
                try { sky[z * SIZE + x] = column.getSkyLight(local) & 15; } catch { sky[z * SIZE + x] = 15; }
            }
        }
        return true;
    }

    // The server sends light only with a chunk, never after a block change (the game's own client works
    // the new light out itself; seen 2026-11-13 on 1.21.6: no light packet followed a roof or a torch), so
    // what Mineflayer holds goes stale where blocks changed: a shaft Aro digs from the surface keeps the
    // light 0 its stone had. Sky light comes straight down in Minecraft, so every cell above the highest
    // block that stops it has 15, whatever the array says; cells below keep the game's values (a cave stays
    // dark). A block stops the sky when it takes any light (minecraft-data's filterLight above 0: water, ice
    // and leaves take 1, so the game's sky under them is 15 less the depth) or, for a block without that
    // field, when it has a collision box and is not transparent. Measured on an untouched 1.21.6 world
    // (2026-11-13): every open-air cell the server sent as sky 15 was 15 (68,255 of 68,255), so the rule
    // forces 15 only where the server has 15 too; the earlier test let 15 through water and leaves, and
    // tens of thousands of water cells under open sky went out as 15. Its use is cells a block change
    // opened to the sky (and the open sky the view reads at the top of what it holds). `skyTops` finds
    // that block for each X/Z column of a chunk, from the top of the world down, and `skyTopAt` for one
    // column from a given height. (The black hillsides this rule was first written for, 2026-11-13, were
    // the wrong cell order lightOrder undoes.) A column without the fields prismarine-chunk has (the tests'
    // fakes) gets null: its values stay as they are.
    const stops = (block) => !block || (!AIR_NAMES.has(block.name)
        && (block.filterLight > 0 || (block.boundingBox !== 'empty' && !block.transparent)));
    const bounds = (column) => Number.isInteger(column?.minY) && Number.isInteger(column.worldHeight) && column.worldHeight > 0;
    function skyTops(registry, column) {
        if (!bounds(column)) return null;
        const blocks = registry.blocksByStateId, tops = new Int16Array(COLUMNS).fill(NO_TOP), minY = column.minY;
        let left = COLUMNS, lastState, lastStops = false, first = true;
        for (let base = minY + column.worldHeight - SIZE; base >= minY && left > 0; base -= SIZE) {
            // prismarine-chunk counts the blocks of each section: one without any stops nothing.
            if (column.sections?.[(base - minY) >> 4]?.solidBlockCount === 0) continue;
            for (let y = base + SIZE - 1; y >= base && left > 0; y -= 1) {
                local.y = y;
                for (let z = 0, i = 0; z < SIZE; z += 1) {
                    local.z = z;
                    for (let x = 0; x < SIZE; x += 1, i += 1) {
                        if (tops[i] !== NO_TOP) continue;
                        local.x = x;
                        const state = column.getBlockStateId(local);
                        if (first || state !== lastState) { first = false; lastState = state; lastStops = stops(blocks[state]); }
                        if (lastStops) { tops[i] = y; left -= 1; }
                    }
                }
            }
        }
        return tops;
    }
    function skyTopAt(registry, column, x, z, from) {
        const blocks = registry.blocksByStateId;
        local.x = x; local.z = z;
        for (let y = Math.min(from, column.minY + column.worldHeight - 1); y >= column.minY; y -= 1) {
            local.y = y;
            if (stops(blocks[column.getBlockStateId(local)])) return y;
        }
        return NO_TOP;
    }

    // Mineflayer keeps the light the server sent with the chunk but not a block placed since, and the
    // server sends no light after a block change (see skyTops), so a torch just placed would light
    // nothing. Block light spreads from each block that gives light (minecraft-data's emitLight: torch 14,
    // lava and glowstone 15) one level less per step through anything not solid, as in Minecraft; the
    // brighter of that and the server's value wins. Only inside this section: a new torch's light does
    // not cross into the neighbouring section, and light never goes down again where a torch was taken away.
    function spread(j, level, tail) {
        if (opaque[j] || (light[j] & 15) >= level) return tail;
        light[j] = (light[j] & 0xf0) | level;
        flood[tail] = j;
        return tail + 1;
    }
    function floodBlockLight() {
        let tail = 0;
        for (let i = 0; i < CELLS; i += 1) {
            if (emit[i] > (light[i] & 15)) { light[i] = (light[i] & 0xf0) | emit[i]; flood[tail++] = i; }
        }
        for (let head = 0; head < tail; head += 1) {
            const i = flood[head], level = (light[i] & 15) - 1;
            if (level <= 0) continue;
            const x = i & 15, z = (i >> 4) & 15, y = i >> 8;
            if (x > 0) tail = spread(i - 1, level, tail);
            if (x < 15) tail = spread(i + 1, level, tail);
            if (z > 0) tail = spread(i - SIZE, level, tail);
            if (z < 15) tail = spread(i + SIZE, level, tail);
            if (y > 0) tail = spread(i - COLUMNS, level, tail);
            if (y < 15) tail = spread(i + COLUMNS, level, tail);
        }
    }

    // Returns true when every cell is air. `tops` is the chunk's skyTops, or null where there is no sky.
    function read(registry, column, sy, hasSky, tops = null) {
        const blocks = registry.blocksByStateId, base = sy * SIZE;
        const lit = typeof column.getSkyLight === 'function' && typeof column.getBlockLight === 'function';
        const skyKnown = lit && unsentSky(column, sy, hasSky);
        const ask = lit ? lightOrder(column) : IN_ORDER;
        const open = hasSky ? tops : null;
        // Each column's biome at the section's middle height.
        if (typeof column.getBiome === 'function') {
            local.y = base + SIZE / 2;
            let lastBiome = -1, lastIndex = 0;
            for (let z = 0; z < SIZE; z += 1) {
                local.z = z;
                for (let x = 0; x < SIZE; x += 1) {
                    local.x = x;
                    let biome = 0;
                    try { biome = column.getBiome(local); } catch { biome = 0; }
                    if (biome !== lastBiome) {
                        const name = registry.biomes?.[biome]?.name ?? '';
                        if (!biomes.has(name) && biomes.size < 255) biomes.set(name, { index: biomes.size, tints: tintsOf(name) });
                        lastBiome = biome; lastIndex = biomes.get(name)?.index ?? 0;
                    }
                    columnBiome[z * SIZE + x] = lastIndex;
                }
            }
        } else columnBiome.fill(0);
        let air = true, glow = false, lastState, lastCell = AIR, lastOpaque = 0, lastEmit = 0, first = true;
        for (let y = 0, i = 0; y < SIZE; y += 1) {
            local.y = base + y;
            for (let z = 0; z < SIZE; z += 1) {
                local.z = z;
                for (let x = 0; x < SIZE; x += 1, i += 1) {
                    local.x = x;
                    const state = column.getBlockStateId(local);
                    // Neighbouring cells mostly hold the same state: look it up once per run.
                    if (first || state !== lastState) {
                        const block = blocks[state];
                        first = false; lastState = state;
                        lastCell = paletteIndex(state, blocks, palette);
                        lastOpaque = lastCell !== AIR && block && block.boundingBox !== 'empty' && !block.transparent ? 1 : 0;
                        lastEmit = Math.min(15, Math.max(0, block?.emitLight ?? 0));
                    }
                    cells[i] = lastCell; opaque[i] = lastOpaque; emit[i] = lastEmit;
                    if (lastCell !== AIR) air = false;
                    let value = 0xf0;
                    if (lit) {
                        try {
                            const above = open !== null && base + y > open[z * SIZE + x];
                            local.x = ask[x];
                            value = (above ? 15 : skyKnown ? sky[z * SIZE + x] : column.getSkyLight(local) & 15) << 4 | (column.getBlockLight(local) & 15);
                        } catch { value = 0xf0; }
                    }
                    light[i] = value;
                    if (lastEmit > (value & 15)) glow = true;
                }
            }
        }
        if (glow) floodBlockLight();
        return air;
    }
    return { read, skyTops, skyTopAt, cells, light, biomes: columnBiome };
}

const keyOf = (sx, sy, sz) => `${sx},${sy},${sz}`;
const sameArray = (a, b) => {
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
};

// How much of the sky light night takes away (0 by day, 11 at midnight), as Minecraft computes it.
export function skyDarken(timeOfDay) {
    if (!Number.isFinite(timeOfDay)) return 0;
    const d = ((timeOfDay / 24000 - .25) % 1 + 1) % 1;
    const angle = (d * 2 + (.5 - Math.cos(d * Math.PI) / 2)) / 3;
    const day = Math.min(1, Math.max(0, Math.cos(angle * 2 * Math.PI) * 2 + .5));
    return Math.round((1 - day) * 11);
}

const metadataOf = (bot, actor, key) => {
    const index = bot.registry.entitiesByName?.[actor.name]?.metadataKeys?.indexOf(key) ?? -1;
    return index >= 0 ? actor.metadata?.[index] : undefined;
};

// The facing of the bed a sleeper lies in (north, south, west or east: from its foot to its head), from
// the bed's block state at the entity's `sleeping_pos`, as the game reads it (LivingEntity.getBedOrientation).
// The state number is decoded as prismarine-block does: the last property varies fastest. Null when that
// block is not a bed or not loaded.
const FACINGS = new Set(['north', 'south', 'west', 'east']);
function bedFacing(bot, at) {
    if (![at?.x, at?.y, at?.z].every(Number.isInteger)) return null;
    let state;
    try {
        state = bot.world.getColumn(Math.floor(at.x / SIZE), Math.floor(at.z / SIZE))?.getBlockStateId({ x: at.x & 15, y: at.y, z: at.z & 15 });
    } catch { return null; }
    const block = bot.registry.blocksByStateId?.[state];
    if (!/_bed$/.test(block?.name ?? '') || !Array.isArray(block.states) || !Number.isInteger(block.minStateId)) return null;
    let data = state - block.minStateId;
    for (let i = block.states.length - 1; i >= 0; i--) {
        const property = block.states[i], count = property?.num_values;
        if (!Number.isInteger(count) || count < 1) return null;
        if (property.name === 'facing') return FACINGS.has(property.values?.[data % count]) ? property.values[data % count] : null;
        data = Math.floor(data / count);
    }
    return null;
}

// What a hand holds, by its item name (minecraft-data's), or null for an empty hand.
const ITEM_NAME = /^[a-z0-9_]{1,64}$/;
const itemName = (item) => typeof item?.name === 'string' && item.name !== 'air' && ITEM_NAME.test(item.name) ? item.name : null;
// The player inventory's off-hand slot (Mineflayer's bot.entity.equipment reads the same one).
const OFF_HAND_SLOT = 45;
// The stack an item entity (something dropped on the ground) carries, or null. It is the entity's metadata
// `item` (index 8 from 1.17 to 26.x, minecraft-data's metadataIxOfItem), which Mineflayer keeps as the
// server sent it, in each version's slot format (1.20-1.20.4 { present, itemId, itemCount }, 1.20.5+
// { itemCount, itemId, components }); prismarine-entity's getDroppedItem reads it with prismarine-item.
// It throws before the server sent that metadata, and an id the registry lacks is named 'unknown'.
function droppedItem(bot, actor) {
    let stack = null;
    try { stack = actor.getDroppedItem?.() ?? null; } catch { return null; }
    const name = itemName(stack);
    if (!name || (bot.registry.itemsByName && !bot.registry.itemsByName[name])) return null;
    return { name, count: Number.isInteger(stack.count) && stack.count > 0 ? stack.count : 1 };
}

function visibleActors(bot, origin, eye, rear, swings) {
    const actors = [];
    for (const [id, actor] of Object.entries(bot.entities ?? {})) {
        const self = actor === bot.entity;
        if ((!rear && self) || !actor.position || !Number.isFinite(actor.height) || actor.height <= 0 || actor.isValid === false) continue;
        const { x, y, z } = actor.position;
        const position = [x, y, z].map((value, i) => value - origin[i]);
        const distance = Math.hypot(...position.map((value, i) => value - eye[i]));
        if (distance > REACH || !Number.isFinite(distance)) continue;
        if (!bot.world.getColumn(Math.floor(x / 16), Math.floor(z / 16))) continue;
        const name = self || actor.type === 'player' ? 'player' : String(actor.name ?? '');
        const skin = name === 'player' ? bot.players?.[self ? bot.username : actor.username]?.skinData : null;
        const yaw = Number.isFinite(actor.yaw) ? actor.yaw : 0;
        // A baby is drawn at half size; a sheep's wool byte holds its colour and whether it was sheared.
        const wool = name === 'sheep' ? Number(metadataOf(bot, actor, 'wool')) : NaN;
        const size = name === 'slime' ? Number(metadataOf(bot, actor, 'size')) : NaN;
        const poseValue = metadataOf(bot, actor, 'pose');
        const pose = Number.isInteger(poseValue) ? POSES[poseValue] ?? null : null;
        const bed = pose === 'sleeping' ? bedFacing(bot, metadataOf(bot, actor, 'sleeping_pos')) : null;
        const swingAt = swings.get(actor);
        // Aro's own hands are its inventory: the server never sends a player its own equipment. Anyone
        // else's are the server's equipment packets (prismarine-entity's equipment: slot 0 the main hand, 1
        // the off hand).
        const mainHand = itemName(self ? bot.heldItem : actor.equipment?.[0]);
        const offHand = itemName(self ? bot.inventory?.slots?.[OFF_HAND_SLOT] : actor.equipment?.[1]);
        const dropped = name === 'item' ? droppedItem(bot, actor) : null;
        actors.push({ id, position, distance, name, yaw, headYaw: Number.isFinite(actor.headYaw) ? actor.headYaw : yaw,
            pitch: Number.isFinite(actor.pitch) ? actor.pitch : 0, width: Math.max(.15, Math.min(4, actor.width || .6)),
            height: Math.min(5, actor.height), skin: typeof skin?.url === 'string' ? skin.url : null, slim: skin?.model === 'slim',
            baby: metadataOf(bot, actor, 'baby') === true,
            ...(Number.isInteger(wool) ? { wool: wool & 15, sheared: (wool & 16) !== 0 } : {}),
            ...(Number.isInteger(size) && size > 0 ? { size: Math.min(8, size) } : {}),
            ...(pose ? { pose } : {}), ...(bed ? { bed } : {}), ...(swingAt === undefined ? {} : { swingAt }),
            ...(mainHand ? { mainHand } : {}), ...(offHand ? { offHand } : {}),
            ...(dropped ? { item: dropped.name, count: dropped.count } : {}),
            color: ACTOR_COLORS[name] ?? 0x9a8068 });
    }
    return actors.sort((a, b) => a.distance - b.distance).slice(0, 32);
}

function rearEye(bot, self, eyeHeight) {
    const { yaw, pitch, position } = self;
    const eye = position.offset(0, eyeHeight, 0);
    const back = position.offset(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).minus(position);
    const wall = bot.world.raycast?.(eye, back, 4);
    const distance = wall?.intersect ? Math.max(0, eye.distanceTo(wall.intersect) - .15) : 4;
    return [eye.x + back.x * distance, eye.y + back.y * distance, eye.z + back.z * distance];
}

// The section itself and its six face neighbours: light from a changed block reaches them first.
const NEAR = [[0, 0, 0], [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];

// Returns frame(): the next frame for the mini window, or null when Aro is not in a world. Each
// frame carries the camera and the entities, and the blocks as sections (see the contract below);
// the shapes and textures of new blocks, entities and skins follow in a later frame once the worker
// has them. `clock` measures the reading time per tick; tests inject one.
//
// `rear` places the camera: true puts the eye up to 4 blocks behind Aro's head (rearEye, third person)
// and lists Aro itself among the actors; false uses Aro's own eye (first person) and leaves Aro out.
// frame.setRear(value) switches it on a live sampler: the next frame has the new eye and actor list,
// and nothing else changes (the same epoch, no section sent again), so the view keeps its picture.
//
// Blocks in a frame, applied by the view in this order:
//   drop:     [[sx, sy, sz]]  sections the view forgets (out of range, chunk unloaded, another bot)
//   sections: [{ key, cells: Uint16Array(4096) | null (all air), light: Uint8Array(4096), biomes: Uint8Array(256) }]
//             new sections and whole refreshes; each replaces what the view had for that key
//   changes:  [{ key, index, cell, light }]  single cells of sections the view already has, never of a
//             section in the same frame's `sections`
// with `tints` (the whole biome colour list) on the first frame and whenever it grew, and `reach`
// and `rise`, the blocks round Aro the view covers. A null frame, a new epoch or another dimension
// makes the view forget every section, and everything goes out again.
//   lightDefs: [[index, filter, emit, pass, unsure]]  what each palette number (2 and up) does to light (lightFacts),
//             once per number for the sampler's life, in the frame whose sections, changes or bursts first
//             carry it; only when there is one. The server sends no light after a block change, so the view
//             works it out itself from these where blocks changed (src/renderer/voxel-light.js).
//   marks:    [{ at: [x, y, z], stage, cell }]  every block someone is mining now, whole each frame (not
//             changes): its cell relative to `origin`, the crack stage 0..9 and the palette number the
//             view has in that cell (its shape), only cells of sections the view has, at most MAX_MARKS,
//             nearest first. Other players' progress is what the server sends Aro (Mineflayer's
//             blockBreakProgressObserved / End); Aro's own the server never sends to Aro, so it is worked out
//             as the game client does for its own mining: the time since the dig started over the dig time.
//             Aro's own mark also carries `face` (0..5: down, up, north, south, west, east), the face its dig
//             names (bot.targetDigFace); nobody tells Aro which face another player mines.
//   bursts:   [{ id, at: [x, y, z], cell }]  blocks that broke, each in every frame for BURST_KEEP_MS from the
//             first frame that carries it, oldest first, at most MAX_BURSTS: `id` counts up from 1 for the
//             sampler's life (never reused, not even across dimensions), so the view draws each burst once
//             however many frames repeat it; `at` its cell relative to `origin`; `cell` the palette number of
//             the block that broke (the view's cell is air by then). Only cells of sections the view has.
//             Someone else's break is the server's level event 2001 (world_event, BREAK_EVENT), which the
//             server sends to players nearby but never to the one who broke the block; Aro's own is
//             Mineflayer's diggingCompleted, with the state the block had before it turned to air. Other
//             changes to air (pistons, explosions, fluids, commands that replace blocks) are not bursts, as
//             the game client shows no fragments for them either.
//
// Actors, at most 32 nearest first (Aro itself among them in the rear view), each with its place and look
// and, only when they apply:
//   pose:     'crouching' | 'sleeping'  from the entity's metadata `pose` (POSES)
//   bed:      'north' | 'south' | 'west' | 'east'  a sleeper's bed's facing, from `sleeping_pos` (bedFacing)
//   swingAt:  the frame time (`time`) the main arm's last swing started, for SWING_KEEP_MS. Others' swings
//             are the server's arm swing packets (Mineflayer's entitySwingArm). The server never sends Aro
//             its own swing for a hit or a dig, so those come from what Aro does: a dig under way
//             (bot.targetDigBlock) swings it again and again as the game client does, a melee hit that
//             landed (the server's damage_event naming Aro as both cause and direct source) once, and a
//             swing the server tells Aro to make (entitySwingArm on Aro itself, after placing a block) once.
//             A swing at the air, or a hit that did no damage, is not seen.
//   mainHand, offHand: the item name in each hand ('diamond_pickaxe'), only when the hand holds something.
//             Aro's own from its inventory (bot.heldItem and the off-hand slot), anyone else's from the
//             server's equipment packets (entity.equipment[0] and [1]).
//   item, count: on an item entity (name 'item', something dropped on the ground), the item's name and
//             its stack size (a whole number from 1), from the entity's metadata (droppedItem); missing
//             while the server has not sent it.
// The shape of each item held or dropped goes once per sampler in `items` ([{ name, quads, display, flat,
// ground }], the worker's itemDef), as entity models and skins do.
export function createAroView(game, { models = fallbackModels(game?.bot?.registry), rear = false, clock = () => performance.now() } = {}) {
    let lastBot, dimension, origin, range = null, eyeWorld = null;
    let watched = null, closed = false;
    // Mining seen from others, by miner (entity id, or the cell when the server named no known entity):
    // { x, y, z, stage, state, at }. `at` is the frame time of the last update, null until the next frame
    // stamps it, so expiry runs on the frame's clock. `own`: Aro's dig, { target, x, y, z, state, start,
    // digMs, ended } for the block object Mineflayer's dig holds in bot.targetDigBlock.
    const observed = new Map();
    let own = null;
    // Blocks that broke, { id, x, y, z, state, at } (`at` as in `observed`), and the last block update that
    // turned a block into air: Mineflayer's diggingCompleted comes right after that update and names only
    // the air. `burstId` is the last id given; it is never reset while the sampler lives.
    const bursts = [];
    let burstId = 0, lastAired = null;
    // Arm swings by entity object: `swings` the start of each one's current swing, `swung` those that asked
    // for a swing since the last frame, which the frame starts by the game's restart rule on its own clock.
    const swings = new Map(), swung = new Set();
    // A new sampler numbers block states afresh, so the mini window drops what it had for the last one.
    const epoch = Math.floor(Math.random() * 0x7fffffff);
    const palette = new Map(), biomes = new Map(), asked = new Set(), sentTextures = new Set();
    const reader = createSectionReader(palette, biomes);
    // A section is { id, key, sx, sy, sz, cells, light, biomes, shared }. `sent` holds what the view
    // has, with the single-cell changes sent since applied; `shared` means the arrays went out as they
    // are and are copied before a change touches them. `queued` holds wanted sections not read yet,
    // `waiting` wanted ones whose chunk column is not loaded.
    const sent = new Map(), queued = new Map(), waiting = new Map();
    let queue = [], queueDirty = false;
    // Sections to read again and resend if they differ: `refresh` (the chunk came again, too many
    // changes) before `due` (the re-checks after a block change, timed in `rechecks`), and when nothing
    // else waits one sent section per tick in turn (`verifyOrder`), for light the server changed
    // silently and anything missed.
    const refresh = new Set(), due = new Set(), rechecks = new Map(), touched = new Set();
    let verifyOrder = [], verifyAt = 0;
    // Pending single-cell changes per sent section: index -> { cell, light }.
    const changes = new Map();
    // Each loaded chunk's skyTops (reader), kept until the chunk loads again or unloads; a block change
    // at or above a column's height moves that one height. `skyNow`: the dimension has sky light.
    const tops = new Map();
    let skyNow = false;
    const columnKey = (cx, cz) => `${cx},${cz}`;
    function topsOf(bot, column, cx, cz) {
        const id = columnKey(cx, cz);
        let heights = tops.get(id);
        if (heights === undefined) { heights = reader.skyTops(bot.registry, column); tops.set(id, heights); }
        return heights;
    }
    let drops = [], tintsSent = -1;
    // How many palette entries (in the palette's order) have had their lightDefs sent. The palette keeps its
    // numbers for the sampler's life and the view keeps the facts for the epoch, so they go once.
    let lightSent = 0;
    let outgoing = { defs: [], entities: [], items: [], textures: [], skins: [] }, jar = models.jar ?? null;
    const eventLocal = { x: 0, y: 0, z: 0 };
    function take(reply, list) {
        if (closed || !reply) return;
        if (typeof reply.jar === 'boolean') jar = reply.jar;
        for (const texture of reply.textures ?? []) {
            if (sentTextures.has(texture.key)) continue;
            sentTextures.add(texture.key);
            outgoing.textures.push(texture);
        }
        outgoing[list].push(...(reply.defs ?? []));
    }
    function ask(key, type, fields, list) {
        if (asked.has(key)) return;
        asked.add(key);
        void models.request(type, fields).then((reply) => {
            if (closed) return;
            if (list === 'skins') { if (reply?.png) outgoing.skins.push({ url: fields.url, png: reply.png }); }
            else take(reply, list);
        }, () => {});
    }
    const current = () => !closed && watched === game?.bot && watched === lastBot && game.alive !== false
        && watched.game?.dimension === dimension;
    const inside = (entry, grow) => entry.sx >= range[0] - grow && entry.sx <= range[1] + grow && entry.sy >= range[2] - grow
        && entry.sy <= range[3] + grow && entry.sz >= range[4] - grow && entry.sz <= range[5] + grow;
    function drop(id, entry) {
        sent.delete(id); changes.delete(id); refresh.delete(id); due.delete(id); rechecks.delete(id);
        entry.cells = entry.light = entry.biomes = null; entry.shared = false;
        drops.push(entry.key);
    }
    // A block change in a section the view has goes out as one cell in the next frame; one in a
    // section not sent yet is in its first read anyway. Nothing here reads the world beyond the cell.
    function changed(before, block) {
        if (!current()) return;
        const position = block?.position, state = block?.stateId;
        if (!position || ![position.x, position.y, position.z, state].every(Number.isInteger) || state < 0) return;
        const blocks = watched.registry?.blocksByStateId;
        if (!blocks) return;
        // A block turned into air: what it was, for Aro's own break (completed, which follows at once).
        const was = before?.stateId;
        lastAired = AIR_NAMES.has(blocks[state]?.name) && Number.isInteger(was) && blocks[was] && !AIR_NAMES.has(blocks[was].name)
            ? { x: position.x, y: position.y, z: position.z, state: was } : null;
        // A mined block that broke or turned into another block has no crack any more. Some servers send
        // the same state again when mining starts (Mineflayer's digging plugin says so): that keeps it.
        for (const [key, mark] of observed) {
            if (mark.x === position.x && mark.y === position.y && mark.z === position.z && mark.state !== state) observed.delete(key);
        }
        if (own && own.x === position.x && own.y === position.y && own.z === position.z && own.state !== state) own.ended = true;
        const cx = Math.floor(position.x / SIZE), cz = Math.floor(position.z / SIZE);
        const id = keyOf(cx, Math.floor(position.y / SIZE), cz);
        // A block placed or broken at the top of its column moves where the open sky ends: the cells
        // between the old height and the new one change their sky light, so their sections are read again.
        const heights = tops.get(columnKey(cx, cz)), spot = (position.z & 15) * SIZE + (position.x & 15);
        if (heights && position.y >= heights[spot]) {
            let next = heights[spot];
            try {
                const column = watched.world.getColumn(cx, cz);
                if (column) next = reader.skyTopAt(watched.registry, column, position.x & 15, position.z & 15, position.y);
            } catch { /* Keep the height if the chunk unloads during the update. */ }
            if (next !== heights[spot]) {
                const low = Math.min(next, heights[spot]), high = Math.max(next, heights[spot]);
                heights[spot] = next;
                if (range) {
                    for (let sy = Math.max(range[2] - 1, Math.floor(low / SIZE)); sy <= Math.min(range[3] + 1, Math.floor(high / SIZE)); sy += 1) {
                        const section = keyOf(cx, sy, cz);
                        if (sent.has(section)) refresh.add(section);
                    }
                }
            }
        }
        const entry = sent.get(id);
        if (!entry) return;
        const known = palette.has(state), cell = paletteIndex(state, blocks, palette);
        if (!known && cell > UNKNOWN) ask(`state:${state}`, 'states', { states: [state] }, 'defs');
        touched.add(entry);
        // The whole section is read again soon: that read has this change too.
        if (refresh.has(id)) return;
        const index = ((position.y - entry.sy * SIZE) * SIZE + position.z - entry.sz * SIZE) * SIZE + position.x - entry.sx * SIZE;
        let pending = changes.get(id);
        let light = pending?.get(index)?.light ?? entry.light[index];
        try {
            const column = watched.world.getColumn(entry.sx, entry.sz);
            if (typeof column?.getSkyLight === 'function' && typeof column.getBlockLight === 'function') {
                eventLocal.x = lightOrder(column)[position.x & 15]; eventLocal.y = position.y; eventLocal.z = position.z & 15;
                // Where the server sent no sky light for the section, the view's value came from the
                // rule in unsentSky, which is the same for every cell of an X/Z column: keep it.
                const layers = column.skyLightSections;
                const unsent = Array.isArray(layers) && Number.isInteger(column.minY) && !layers[entry.sy - (column.minY >> 4) + 1];
                const above = skyNow && heights && position.y > heights[spot];
                light = (above ? 15 : unsent ? light >> 4 : column.getSkyLight(eventLocal) & 15) << 4 | (column.getBlockLight(eventLocal) & 15);
            }
        } catch { /* Keep the view's light if a chunk unloads during the update. */ }
        if (!pending) changes.set(id, pending = new Map());
        pending.set(index, { cell, light });
        // A large fill goes as the whole section, read once, instead of thousands of cells.
        if (pending.size > MAX_CHANGES) { changes.delete(id); refresh.add(id); }
    }
    const columnOf = (corner) => {
        if (!current() || !range) return null;
        const cx = corner?.x / SIZE, cz = corner?.z / SIZE;
        return Number.isInteger(cx) && Number.isInteger(cz) ? [cx, cz] : null;
    };
    // A loaded column releases its waiting sections; a column loaded again (the server sent the chunk
    // again, which Mineflayer loads into the same column) has its sent sections read again.
    function loaded(corner) {
        const at = columnOf(corner);
        if (!at) return;
        tops.delete(columnKey(at[0], at[1]));
        for (const [id, entry] of waiting) {
            if (entry.sx === at[0] && entry.sz === at[1]) { waiting.delete(id); queued.set(id, entry); queueDirty = true; }
        }
        for (const [id, entry] of sent) if (entry.sx === at[0] && entry.sz === at[1]) refresh.add(id);
    }
    function unloaded(corner) {
        const at = columnOf(corner);
        if (!at) return;
        tops.delete(columnKey(at[0], at[1]));
        for (const [id, entry] of sent) {
            if (entry.sx !== at[0] || entry.sz !== at[1]) continue;
            drop(id, entry);
            if (inside(entry, 0)) waiting.set(id, entry);
        }
    }
    // Another player mining near Aro: the server sends the stage (0..9) to players nearby, and a stage
    // outside 0..9 when the miner stops or the block breaks (Mineflayer's block_actions plugin).
    const minerOf = (position, entity) => entity?.id ?? `${position.x},${position.y},${position.z}`;
    function breaking(block, stage, entity) {
        if (!current()) return;
        const position = block?.position;
        if (!position || ![position.x, position.y, position.z, stage, block.stateId].every(Number.isInteger) || stage < 0 || stage > 9) return;
        observed.set(minerOf(position, entity), { x: position.x, y: position.y, z: position.z, stage, state: block.stateId, at: null });
    }
    function unbreaking(block, entity) {
        if (!current()) return;
        // Mineflayer passes a null block where its chunk is not loaded; the miner is still known.
        if (entity?.id !== undefined) { observed.delete(entity.id); return; }
        const position = block?.position;
        if (!position) return;
        for (const [key, mark] of observed) if (mark.x === position.x && mark.y === position.y && mark.z === position.z) observed.delete(key);
    }
    // An entity swung its main arm: Mineflayer's entitySwingArm, from the server's animate packet (swing
    // main hand) or 26.3's swing_animation.
    function swingArm(entity) {
        if (current() && entity && typeof entity === 'object') swung.add(entity);
    }
    // A hit landed (the server's damage_event, 1.19.4+): Aro's own melee hit names Aro as the cause and the
    // direct source (ids + 1); an arrow Aro shot names the arrow as the direct source and is no swing.
    function damaged(packet) {
        if (!current()) return;
        const self = watched.entity;
        if (Number.isInteger(self?.id) && packet?.sourceCauseId === self.id + 1 && packet.sourceDirectId === self.id + 1) swung.add(self);
    }
    // A block at (x, y, z) that was state `state` broke. The same cell twice within a burst's life is one
    // break (Aro's dig finishing as another player's break of the same block arrives).
    function burst(x, y, z, state) {
        const blocks = watched?.registry?.blocksByStateId;
        if (![x, y, z, state].every(Number.isInteger) || !blocks?.[state] || AIR_NAMES.has(blocks[state].name)) return;
        if (bursts.some((other) => other.x === x && other.y === y && other.z === z)) return;
        bursts.push({ id: ++burstId, x, y, z, state, at: null });
        if (bursts.length > MAX_BURSTS) bursts.shift();
    }
    // The server's level event (world_event: effectId, location, data, global; the same fields from 1.20 to
    // 26.x). Only 2001 is a block that broke; Mineflayer turns no level event into one of its own.
    function levelEvent(packet) {
        if (!current() || packet?.effectId !== BREAK_EVENT) return;
        burst(packet.location?.x, packet.location?.y, packet.location?.z, packet.data);
    }
    // Aro's dig finished (Mineflayer's diggingCompleted, with the air the block became): the update that made
    // that air came just before it, and says what the block was. A dig the frames saw (`own`) names it too.
    function completed(block) {
        const position = block?.position;
        if (!current() || !position) return;
        const same = (spot) => spot && spot.x === position.x && spot.y === position.y && spot.z === position.z;
        const state = same(lastAired) ? lastAired.state : same(own) ? own.state : null;
        if (state !== null) burst(position.x, position.y, position.z, state);
    }
    const EVENTS = [['blockUpdate', changed], ['chunkColumnLoad', loaded], ['chunkColumnUnload', unloaded],
        ['blockBreakProgressObserved', breaking], ['blockBreakProgressEnd', unbreaking], ['entitySwingArm', swingArm],
        ['diggingCompleted', completed]];
    // A packet Mineflayer turns into an event that leaves out what the view needs (its entityHurt names only
    // the cause), or into none (world_event), heard on Mineflayer's protocol client, read only.
    const PACKETS = [['damage_event', damaged], ['world_event', levelEvent]];
    const listens = (target) => typeof target?.on === 'function' && (typeof target.off === 'function' || typeof target.removeListener === 'function');
    function listen(target, list, on) {
        for (const [name, handler] of list) {
            if (on) target.on(name, handler);
            else if (typeof target.off === 'function') target.off(name, handler);
            else target.removeListener(name, handler);
        }
    }
    let watchedClient = null;
    function watch(bot) {
        if (watched === bot) {
            // Mineflayer removes every diggingCompleted listener when the bot dies (digging.js, on 'death'):
            // each frame listens again if that happened.
            if (watched && typeof watched.listeners === 'function' && !watched.listeners('diggingCompleted').includes(completed)) watched.on('diggingCompleted', completed);
            return;
        }
        if (watched) listen(watched, EVENTS, false);
        if (watchedClient) listen(watchedClient, PACKETS, false);
        watched = watchedClient = null;
        if (listens(bot)) {
            watched = bot;
            listen(watched, EVENTS, true);
            if (listens(bot._client)) { watchedClient = bot._client; listen(watchedClient, PACKETS, true); }
        }
    }
    // Starts the swings asked for since the last frame, as LivingEntity.swing does each tick: a new swing,
    // or a restart of one at least SWING_RESTART_MS under way; one younger keeps going. Aro digging asks
    // every frame, so its arm pumps as a player's does while mining.
    function swingsOf(bot, now) {
        if (bot.targetDigBlock?.position) swung.add(bot.entity);
        for (const entity of swung) {
            const start = swings.get(entity);
            if (start === undefined || now - start >= SWING_RESTART_MS || now < start) swings.set(entity, now);
        }
        swung.clear();
        for (const [entity, start] of swings) if (now - start > SWING_KEEP_MS) swings.delete(entity);
    }
    function forget() {
        sent.clear(); queued.clear(); waiting.clear(); queue = []; queueDirty = false;
        refresh.clear(); due.clear(); rechecks.clear(); touched.clear(); changes.clear();
        verifyOrder = []; verifyAt = 0; range = null; drops = []; tintsSent = -1;
        tops.clear(); observed.clear(); own = null; swings.clear(); swung.clear();
        // The ids go on counting: the view remembers the last one it drew for this sampler.
        bursts.length = 0; lastAired = null;
    }
    function invalidate() { origin = null; forget(); }
    // The wanted sections are those the block box eye ± reach across and eye ± rise up and down
    // touches; they change only when that box reaches into another row of sections. A sent section
    // goes only once it lies outside the box grown by one section, so walking along an edge does not
    // drop and read the same sections again and again.
    function retarget() {
        const [ex, ey, ez] = eyeWorld.map(Math.floor);
        const next = [Math.floor((ex - REACH) / SIZE), Math.floor((ex + REACH) / SIZE), Math.floor((ey - RISE) / SIZE),
            Math.floor((ey + RISE) / SIZE), Math.floor((ez - REACH) / SIZE), Math.floor((ez + REACH) / SIZE)];
        if (range && next.every((value, i) => value === range[i])) return;
        range = next;
        for (const [id, entry] of sent) if (!inside(entry, 1)) drop(id, entry);
        for (const [id, entry] of queued) if (!inside(entry, 0)) queued.delete(id);
        // A waiting section is tried again: a load event missed is not a section missed for good.
        for (const [id, entry] of waiting) if (inside(entry, 0)) queued.set(id, entry);
        waiting.clear();
        for (let sx = range[0]; sx <= range[1]; sx += 1) {
            for (let sy = range[2]; sy <= range[3]; sy += 1) {
                for (let sz = range[4]; sz <= range[5]; sz += 1) {
                    const id = keyOf(sx, sy, sz);
                    if (!sent.has(id) && !queued.has(id)) queued.set(id, { id, key: [sx, sy, sz], sx, sy, sz, cells: null, light: null, biomes: null, shared: false });
                }
            }
        }
        queueDirty = true;
    }
    function nextJob() {
        for (const id of refresh) { refresh.delete(id); const entry = sent.get(id); if (entry) return entry; }
        for (const id of due) { due.delete(id); const entry = sent.get(id); if (entry) return entry; }
        if (queueDirty) {
            // Nearest first: the sections round Aro appear before the far ones.
            const [ex, ey, ez] = eyeWorld;
            queue = [...queued.values()];
            for (const entry of queue) {
                entry.distance = (entry.sx * SIZE + 8 - ex) ** 2 + (entry.sy * SIZE + 8 - ey) ** 2 + (entry.sz * SIZE + 8 - ez) ** 2;
            }
            queue.sort((a, b) => b.distance - a.distance);
            queueDirty = false;
        }
        while (queue.length) {
            const entry = queue.pop();
            if (queued.get(entry.id) === entry) { queued.delete(entry.id); return entry; }
        }
        return null;
    }
    function nextVerify() {
        while (verifyAt < verifyOrder.length) {
            const entry = sent.get(verifyOrder[verifyAt++]);
            if (entry) return entry;
        }
        verifyOrder = [...sent.keys()]; verifyAt = 0;
        return verifyOrder.length ? sent.get(verifyOrder[verifyAt++]) : null;
    }
    // Reads one section; sends it when it is new or differs from what the view has. Returns false
    // when its chunk column is not loaded (nothing read): it waits for the column.
    function readOne(bot, entry, hasSky, out) {
        const column = bot.world.getColumn(entry.sx, entry.sz);
        if (!column) {
            if (sent.get(entry.id) === entry) drop(entry.id, entry);
            if (inside(entry, 0)) waiting.set(entry.id, entry);
            return false;
        }
        const air = reader.read(bot.registry, column, entry.sy, hasSky, hasSky ? topsOf(bot, column, entry.sx, entry.sz) : null);
        if (sent.get(entry.id) === entry && sameArray(reader.cells, entry.cells ?? NO_CELLS)
            && sameArray(reader.light, entry.light) && sameArray(reader.biomes, entry.biomes)) return true;
        entry.cells = air ? null : reader.cells.slice();
        entry.light = reader.light.slice(); entry.biomes = reader.biomes.slice(); entry.shared = true;
        sent.set(entry.id, entry);
        out.set(entry.id, { key: entry.key, cells: entry.cells, light: entry.light, biomes: entry.biomes });
        return true;
    }
    // Reads while this tick's reading time is under the budget, and at least one section.
    function pump(bot, hasSky, out) {
        const began = clock();
        let verified = false, reads = 0;
        for (;;) {
            let entry = nextJob();
            if (!entry) {
                if (verified || (reads > 0 && clock() - began >= VIEW_BUDGET_MS)) break;
                verified = true;
                entry = nextVerify();
                if (!entry) break;
            }
            if (!readOne(bot, entry, hasSky, out)) continue;
            reads += 1;
            if (clock() - began >= VIEW_BUDGET_MS) break;
        }
    }
    // Starts the re-checks of sections round each block change, and moves those due to `due`.
    function schedule(now) {
        for (const entry of touched) {
            for (const [dx, dy, dz] of NEAR) {
                const id = keyOf(entry.sx + dx, entry.sy + dy, entry.sz + dz), times = rechecks.get(id);
                // The first re-check follows the first change of a burst; the last one follows its end.
                if (!times) rechecks.set(id, { soon: now + RECHECK_MS[0], late: now + RECHECK_MS[1] });
                else { if (times.soon === null) times.soon = now + RECHECK_MS[0]; times.late = now + RECHECK_MS[1]; }
            }
        }
        touched.clear();
        for (const [id, times] of rechecks) {
            if (times.soon !== null && times.soon <= now) { due.add(id); times.soon = null; }
            if (times.late !== null && times.late <= now) { due.add(id); times.late = null; }
            if (times.soon === null && times.late === null) rechecks.delete(id);
        }
    }
    // Applies the pending changes to the view's copy, so that a read later in this tick compares
    // against what the view will have; returns them to send unless their section goes whole.
    function applyChanges() {
        const applied = [];
        for (const [id, pending] of changes) {
            const entry = sent.get(id);
            if (!entry) continue;
            if (entry.shared) { entry.cells = entry.cells ? entry.cells.slice() : null; entry.light = entry.light.slice(); entry.shared = false; }
            if (!entry.cells) entry.cells = new Uint16Array(CELLS);
            for (const [index, change] of pending) { entry.cells[index] = change.cell; entry.light[index] = change.light; }
            applied.push([id, entry.key, pending]);
        }
        changes.clear();
        return applied;
    }
    // The marks of this frame (contract above). Reads no world: the cells come from what the view has.
    function marksOf(bot, now) {
        // Aro's own dig: Mineflayer sets bot.targetDigBlock when the dig starts and clears it when the dig
        // ends or is stopped, but keeps no start time, so the first frame that sees a new target starts the
        // clock (at most one 50 ms tick late). The game client's own stage is floor(progress * 10).
        const target = bot.targetDigBlock;
        const spot = target?.position;
        if (!spot || ![spot.x, spot.y, spot.z, target.stateId].every(Number.isInteger)) own = null;
        else if (own?.target !== target) {
            let digMs = NaN;
            try { digMs = bot.digTime?.(target); } catch { digMs = NaN; }
            own = { target, x: spot.x, y: spot.y, z: spot.z, state: target.stateId, start: now, digMs, ended: false };
        }
        const stages = new Map();
        const add = (x, y, z, stage, face) => {
            const id = `${x},${y},${z}`;
            // Two miners on one block: the further crack shows, as in the game.
            if (!(stages.get(id)?.stage >= stage)) stages.set(id, { x, y, z, stage, face });
        };
        // A dig with no finite positive time (creative, an instant block, a digTime that failed) shows nothing.
        if (own && !own.ended && Number.isFinite(own.digMs) && own.digMs > 0) {
            const face = bot.targetDigFace;
            add(own.x, own.y, own.z, Math.min(9, Math.max(0, Math.floor((now - own.start) / own.digMs * 10))),
                Number.isInteger(face) && face >= 0 && face < FACES ? face : undefined);
        }
        for (const [key, mark] of observed) {
            if (mark.at === null) mark.at = now;
            else if (now - mark.at > MARK_EXPIRE_MS) { observed.delete(key); continue; }
            add(mark.x, mark.y, mark.z, mark.stage);
        }
        const marks = [];
        for (const { x, y, z, stage, face } of stages.values()) {
            const entry = sent.get(keyOf(Math.floor(x / SIZE), Math.floor(y / SIZE), Math.floor(z / SIZE)));
            if (!entry?.cells) continue;
            const cell = entry.cells[((y - entry.sy * SIZE) * SIZE + z - entry.sz * SIZE) * SIZE + x - entry.sx * SIZE];
            // Air and unknown blocks are not drawn, so neither is a crack on them.
            if (cell <= UNKNOWN) continue;
            const distance = (x + .5 - eyeWorld[0]) ** 2 + (y + .5 - eyeWorld[1]) ** 2 + (z + .5 - eyeWorld[2]) ** 2;
            marks.push({ at: [x - origin[0], y - origin[1], z - origin[2]], stage, cell, face, distance });
        }
        marks.sort((a, b) => a.distance - b.distance);
        return marks.slice(0, MAX_MARKS).map(({ at, stage, cell, face }) => (face === undefined ? { at, stage, cell } : { at, stage, cell, face }));
    }
    // The bursts of this frame (contract above). Reads no world: whether the view has the cell's section.
    function burstsOf(bot, now) {
        for (let i = 0; i < bursts.length;) {
            const entry = bursts[i];
            if (entry.at === null) entry.at = now;
            else if (now - entry.at >= BURST_KEEP_MS || now < entry.at) { bursts.splice(i, 1); continue; }
            i += 1;
        }
        const out = [], blocks = bot.registry.blocksByStateId;
        for (const { id, x, y, z, state } of bursts) {
            if (!sent.has(keyOf(Math.floor(x / SIZE), Math.floor(y / SIZE), Math.floor(z / SIZE)))) continue;
            const known = palette.has(state), cell = paletteIndex(state, blocks, palette);
            // A state no section has held yet (rare: the block was placed and broken between reads) needs its shape.
            if (!known && cell > UNKNOWN) ask(`state:${state}`, 'states', { states: [state] }, 'defs');
            if (cell <= UNKNOWN) continue;
            out.push({ id, at: [x - origin[0], y - origin[1], z - origin[2]], cell });
        }
        return out;
    }
    function frame(now = Date.now()) {
        if (closed) return null;
        const bot = game?.bot;
        const self = bot?.entity;
        if (!self?.position || !bot.world?.getColumn || !bot.registry?.blocksByStateId || game.alive === false) {
            invalidate(); watch(null);
            return null;
        }
        const poseIndex = bot.registry.entitiesByName?.player?.metadataKeys?.indexOf('pose') ?? -1;
        const pose = poseIndex >= 0 ? self.metadata?.[poseIndex] : undefined;
        const eyeHeight = ({ 1: .4, 2: .2, 3: .4, 4: .4, 5: 1.27 })[pose] ?? self.eyeHeight ?? 1.62;
        const { x, y, z } = self.position;
        eyeWorld = [x, y + eyeHeight, z];
        if (![...eyeWorld, self.yaw, self.pitch].every(Number.isFinite)) {
            invalidate(); watch(null);
            return null;
        }
        const nextDimension = bot.game?.dimension;
        if (rear && !bot.world.getColumn(Math.floor(x / 16), Math.floor(z / 16))) { invalidate(); return null; }
        if (bot !== lastBot || dimension !== nextDimension) {
            // Another dimension: the view forgets by itself. Another bot in the same one: say so.
            const gone = dimension === nextDimension ? [...sent.values()].map((entry) => entry.key) : [];
            forget();
            drops = gone;
            origin = null;
            lastBot = bot;
            dimension = nextDimension;
        }
        if (!origin || eyeWorld.some((value, i) => Math.abs(value - origin[i] - (i === 1 ? RISE : REACH)) > 4)) {
            origin = eyeWorld.map((value, i) => Math.floor(value) - (i === 1 ? RISE : REACH));
        }
        watch(bot);
        schedule(now);
        const applied = applyChanges();
        retarget();
        const out = new Map(), known = palette.size;
        skyNow = String(dimension ?? '').replace(/^minecraft:/, '') === 'overworld';
        pump(bot, skyNow, out);
        if (palette.size > known) {
            const states = [...palette].slice(known).filter(([, index]) => index > UNKNOWN).map(([state]) => state);
            if (states.length) ask(`states:${states.join(',')}`, 'states', { states }, 'defs');
        }
        const cellChanges = [];
        for (const [id, key, pending] of applied) {
            if (out.has(id) || !sent.has(id)) continue;
            for (const [index, change] of pending) cellChanges.push({ key, index, cell: change.cell, light: change.light });
        }
        // The crack textures, asked for once with the first frame so the first crack can use them.
        ask('textures:destroy', 'textures', { keys: DESTROY_TEXTURES }, 'defs');
        const blocks = { drop: drops, sections: [...out.values()], changes: cellChanges, marks: marksOf(bot, now), bursts: burstsOf(bot, now) };
        drops = [];
        if (biomes.size !== tintsSent) { blocks.tints = [...biomes.values()].map((biome) => biome.tints); tintsSent = biomes.size; }
        // Palette numbers come from section reads, block changes and bursts; their light facts go with them.
        if (palette.size > lightSent) {
            const facts = [];
            let seen = 0;
            for (const [state, index] of palette) if (seen++ >= lightSent && index > UNKNOWN) facts.push([index, ...lightFacts(bot.registry, state)]);
            lightSent = palette.size;
            if (facts.length) blocks.lightDefs = facts;
        }
        const eye = (rear ? rearEye(bot, self, eyeHeight) : eyeWorld).map((value, i) => value - origin[i]);
        swingsOf(bot, now);
        const actors = visibleActors(bot, origin, eye, rear, swings);
        for (const actor of actors) {
            ask(`entity:${actor.name}`, 'entities', { names: [actor.name] }, 'entities');
            if (actor.skin) ask(`skin:${actor.skin}`, 'skin', { url: actor.skin }, 'skins');
            for (const item of [actor.mainHand, actor.offHand, actor.item]) if (item) ask(`item:${item}`, 'items', { names: [item] }, 'items');
        }
        // Each def carries its palette index, the number the cells use for that block state.
        const defs = outgoing.defs.map((def) => ({ ...def, index: palette.get(def.id) }));
        const extra = { defs, entities: outgoing.entities, items: outgoing.items, textures: outgoing.textures, skins: outgoing.skins };
        outgoing = { defs: [], entities: [], items: [], textures: [], skins: [] };
        return { epoch, time: now, origin: [...origin], reach: REACH, rise: RISE, ...blocks, eye, yaw: self.yaw, pitch: self.pitch,
            fov: game.observationState?.vision?.camera?.vertical_fov_degrees ?? 70,
            dimension, darken: skyDarken(bot.time?.timeOfDay), actors, jar, ...extra };
    }
    frame.setRear = (value) => { rear = value === true; };
    frame.close = () => {
        closed = true;
        watch(null); invalidate();
        outgoing = { defs: [], entities: [], items: [], textures: [], skins: [] };
    };
    return frame;
}
