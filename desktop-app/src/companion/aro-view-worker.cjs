'use strict';
// Aro's view, worker side: block shapes and textures from the client jar of the game the player runs,
// read with the engine's own block model reader (engine/minecraft/player-app/minecraft-block-models.js),
// and the shapes of items characters hold or that lie on the ground, from the same jar (itemDef).
// The jar is the first of `workerData.gameJars` (src/core/game-jar.js: what the running game's command line
// says, for any launcher) that holds block assets, else the official launcher's default folder
// (installedGameJar), else none and the view draws plain cubes ("Simple view").
// Nothing is copied: the textures go only to this PC's Aro Mini window. Reading a 30 MB jar takes
// a moment, so it happens here and never holds up Aro in the game (aro-view.js runs it with eval,
// since a worker cannot start from a file inside the packaged app's archive).
const fs = require('node:fs');
const zlib = require('node:zlib');
const { parentPort, workerData } = require('node:worker_threads');

// Block states and models (models/item among them), the 1.21.4+ item definitions (items/) and the block,
// entity and item textures.
const WANTED = /^assets\/minecraft\/(?:blockstates\/.*\.json|models\/.*\.json|items\/[^/]+\.json|textures\/(?:block|entity|item)\/.*\.png)$/;
const TEXTURE = (key) => `assets/minecraft/textures/${key}.png`;
// Textures the view asks for by name rather than through a block's model: only the ten crack stages
// Minecraft draws over a block being mined (aro-view.js DESTROY_TEXTURES).
const TEXTURE_BY_NAME = /^block\/destroy_stage_[0-9]$/;
// Entities whose shape the mini window draws (voxel-view.js MODELS): the model, its texture and
// for sheep the wool, each with the paths different versions use (1.20, 1.21.5+, 26.x), newest first.
// Any other entity is a plain box in its colour from aro-view.js.
const ENTITIES = {
    player: ['humanoid', ['entity/player/wide/steve', 'entity/steve']],
    zombie: ['zombie', ['entity/zombie/zombie']], husk: ['zombie', ['entity/zombie/husk']], drowned: ['zombie', ['entity/zombie/drowned']],
    skeleton: ['skeleton', ['entity/skeleton/skeleton']], stray: ['skeleton', ['entity/skeleton/stray']],
    wither_skeleton: ['skeleton', ['entity/skeleton/wither_skeleton']],
    creeper: ['creeper', ['entity/creeper/creeper']],
    cow: ['cow', ['entity/cow/cow_temperate', 'entity/cow/temperate_cow', 'entity/cow/cow']],
    mooshroom: ['cow', ['entity/cow/mooshroom_red', 'entity/cow/red_mooshroom']],
    pig: ['pig', ['entity/pig/pig_temperate', 'entity/pig/temperate_pig', 'entity/pig/pig']],
    sheep: ['sheep', ['entity/sheep/sheep'], ['entity/sheep/sheep_wool', 'entity/sheep/sheep_fur']],
    chicken: ['chicken', ['entity/chicken/chicken_temperate', 'entity/chicken/temperate_chicken', 'entity/chicken']],
    spider: ['spider', ['entity/spider/spider']], cave_spider: ['spider', ['entity/spider/cave_spider']],
    enderman: ['enderman', ['entity/enderman/enderman']],
    piglin: ['piglin', ['entity/piglin/piglin']], zombified_piglin: ['piglin', ['entity/piglin/zombified_piglin']],
    piglin_brute: ['piglin', ['entity/piglin/piglin_brute']],
    villager: ['villager', ['entity/villager/villager']], witch: ['villager', ['entity/witch/witch', 'entity/witch']],
    iron_golem: ['iron_golem', ['entity/iron_golem/iron_golem']],
    wolf: ['wolf', ['entity/wolf/wolf']],
    slime: ['slime', ['entity/slime/slime']]
};
// The jar is a zip: read its central directory and inflate only the entries the view needs.
function readJar(file) {
    const zip = fs.readFileSync(file);
    let end = zip.length - 22;
    const stop = Math.max(0, zip.length - 22 - 65535);
    while (end >= stop && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
    if (end < stop) return {};
    const out = {};
    for (let at = zip.readUInt32LE(end + 16); at + 46 <= zip.length && zip.readUInt32LE(at) === 0x02014b50;) {
        const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), local = zip.readUInt32LE(at + 42);
        const nameLength = zip.readUInt16LE(at + 28);
        const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
        at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
        if (!WANTED.test(name)) continue;
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        try { out[name] = method === 0 ? Buffer.from(zip.subarray(start, start + size)) : method === 8 ? zlib.inflateRawSync(zip.subarray(start, start + size)) : undefined; }
        catch { /* A damaged entry stays missing; the block then shows in its fallback colour. */ }
    }
    return out;
}

// The jar's grass, leaves and water are grey; the game colours them by biome. 'grass', 'foliage' and
// 'water' take the colour of the biome they stand in (aro-view.js BIOME_TINTS); the rest are fixed.
function tintOf(key) {
    const name = key?.replace(/^block\//, '') ?? '';
    if (/^(grass_block_top|grass_block_side_overlay|short_grass|grass|tall_grass_(top|bottom)|fern|large_fern_(top|bottom)|sugar_cane)$/.test(name)) return 'grass';
    if (name === 'spruce_leaves') return 0x619961;
    if (name === 'birch_leaves') return 0x80a755;
    if (/^(oak|jungle|acacia|dark_oak|mangrove)_leaves$|^vine$/.test(name)) return 'foliage';
    if (/^water_(still|flow|overlay)$/.test(name)) return 'water';
    if (name === 'lily_pad') return 0x208030;
    if (name.startsWith('redstone_dust')) return 0x9b0000;
    return 0;
}

// A jar path from the main process is text it read from another process's command line: only an absolute
// drive path (backslashes, no . or .. segment, no device or stream syntax) ending in .jar, of a regular file
// (never a link) of a sane size, is read, and only the way readJar reads any jar. A client jar is 20-45 MB
// (1.20.1 to 26.3).
const JAR_PATH = /^[A-Za-z]:\\(?:[^\\/:*?"<>|\p{C}]+\\)*[^\\/:*?"<>|\p{C}]+\.jar$/iu;
const MAX_JAR_BYTES = 256 * 1024 * 1024;
const hasBlocks = (files) => Object.keys(files).some((name) => name.startsWith('assets/minecraft/blockstates/')
    || name.startsWith('assets/minecraft/textures/block/'));
function gameJarAssets(file) {
    if (typeof file !== 'string' || file.length > 1024 || !JAR_PATH.test(file)
        || file.slice(3).split('\\').some((part) => part === '.' || part === '..' || /[ .]$/.test(part))) return null;
    try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > MAX_JAR_BYTES) return null;
        const files = readJar(file);
        // A modded launcher's own jar may hold only its loader.
        return hasBlocks(files) ? files : null;
    } catch { return null; }
}

const WATERY = /^(kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/;
let models = null, assets = {}, Block = null;

async function load() {
    const { BlockModels, installedGameJar } = await import(workerData.modelsUrl);
    assets = {};
    for (const file of Array.isArray(workerData.gameJars) ? workerData.gameJars.slice(0, 16) : []) {
        const found = gameJarAssets(file);
        if (found) { assets = found; break; }
    }
    if (!hasBlocks(assets)) {
        try { assets = readJar(installedGameJar(workerData.gameVersion || workerData.version)); }
        catch { assets = {}; }
    }
    // The engine's reader keeps a texture's transparency but not its name; the view needs both.
    // 26.x models may name a texture as { sprite }; an engine reader from before #381 cannot read that,
    // so the models are read with plain names.
    const plain = (value) => value && typeof value === 'object' && typeof value.sprite === 'string' ? value.sprite : value;
    class ViewModels extends BlockModels {
        json(name) {
            const value = super.json(name);
            if (value?.textures) for (const key of Object.keys(value.textures)) value.textures[key] = plain(value.textures[key]);
            for (const element of value?.elements ?? []) for (const face of Object.values(element.faces ?? {})) face.texture = plain(face.texture);
            return value;
        }
        texture(name) {
            const key = (name && typeof name === 'object' ? name.sprite : name)?.replace?.(/^minecraft:/, '');
            const texture = super.texture(key);
            if (texture && !texture.key) texture.key = key;
            return texture;
        }
    }
    models = new ViewModels(workerData.version, assets);
    Block = models.Block;
}

function texturePng(key, textures) {
    if (!key || textures.has(key)) return;
    const png = assets[TEXTURE(key)];
    if (png) textures.set(key, new Uint8Array(png));
}

function quadOf(quad, textures, extra = {}) {
    const key = quad.texture?.key ?? extra.texture ?? null;
    texturePng(key, textures);
    const texture = key ? models.texture(key) : null;
    return { p: quad.points.flat(), uv: quad.uv.flat(), cull: quad.cull ?? null, tex: key && texture ? key : null,
        tint: tintOf(key), pass: !texture || texture.opaque ? 0 : texture.translucent ? 2 : 1 };
}

function stateDef(id, textures) {
    let state, name = 'unknown', properties = {};
    try {
        const block = Block.fromStateId(id, 0);
        name = block.name; properties = block.getProperties();
        state = models.state(id);
    } catch { state = null; }
    // A block hides the faces next to it when it is a full, solid cube (stone, grass, planks), even
    // when a tinted overlay on it has see-through pixels (the reader then says it is not opaque).
    const shapes = state ? Block.fromStateId(id, 0).shapes : null;
    const full = shapes?.length === 1 && shapes[0].every((value, i) => value === (i < 3 ? 0 : 1));
    const def = { id, name, cube: Boolean(state?.opaqueCube || (full && !Block.fromStateId(id, 0).transparent)),
        fluid: Boolean(state?.fluid), quads: [] };
    // A block the reader cannot shape (an unknown state) is a full cube in its fallback colour.
    if (!state) return { ...def, cube: true, box: true };
    const liquid = name === 'water' ? 'block/water_still' : name === 'lava' ? 'block/lava_still' : null;
    def.quads = state.quads.map((quad) => quadOf(quad, textures, { texture: liquid }));
    // Kelp, seagrass and waterlogged blocks stand in water: add the water around them.
    if (WATERY.test(name) || properties.waterlogged === true) {
        try {
            const water = models.state(Block.fromProperties('water', { level: 0 }, 0).stateId);
            def.quads.push(...water.quads.map((quad) => quadOf(quad, textures, { texture: 'block/water_still' })));
            def.water = true;
        } catch { /* Without water's shape the plant stands in air. */ }
    }
    return def;
}

function entityDef(name, textures) {
    const [model, keys = [], layerKeys = []] = ENTITIES[name] ?? [];
    const found = (candidates) => candidates.find((candidate) => assets[TEXTURE(candidate)]);
    const key = found(keys), layer = found(layerKeys);
    if (!model || !key) return { name, model: null };
    texturePng(key, textures);
    if (layer) texturePng(layer, textures);
    return { name, model, tex: key, ...(layer ? { layer } : {}) };
}

// Items. An item's def is its shape as quads in the item model's own space (0..1 a block, as block
// quads are), with texture coordinates in its texture's 16 x 16 units, and the display transforms the
// game places it by: in the right hand, in the left hand (thirdperson_righthand and _lefthand) and on
// the ground (which CrossedArmsItemLayer and dropped items use). voxel-view.js places it in the hand or on
// the ground.
//
// A Minecraft item name (minecraft-data's, no namespace), as the sampler sends it.
const ITEM_NAME = /^[a-z0-9_]{1,64}$/;
// A model's quads are counted in the dozens; a sprite's sides in the hundreds (a 16 x 16 sprite has at
// most 512 pixel edges). More is a model the view will not draw.
const MAX_ITEM_QUADS = 2048;
// The corners of each face of a box as the engine's block model reader lays them out (wound clockwise
// seen from outside), so held items light and mesh as blocks do.
const FACES = {
    north: [[1, 1, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]],
    south: [[0, 1, 1], [1, 1, 1], [1, 0, 1], [0, 0, 1]],
    west: [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]],
    east: [[1, 1, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1]],
    up: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
    down: [[0, 0, 1], [1, 0, 1], [1, 0, 0], [0, 0, 0]]
};
// Colours of tinted faces of held items where the jar names none. Before 1.21.4 every item tint is the
// game's code (ItemColors); from 1.21.4 items/<name>.json names it, but a grass tint asks for a biome a
// hand does not have. Grass and leaves take the plains colours the view gives terrain (aro-view.js
// BIOME_TINTS); a potion the water bottle's colour (items/potion.json's default, -13083194). Spawn eggs
// before 1.21.5 and leather take colours only the item's data holds: they stay untinted.
const HELD_TINTS = { grass: 0x91bd59, foliage: 0x77ab2f, water: 0x3f76e4 };
const POTION_TINT = 0x385dc6;
const plainName = (name) => typeof name === 'string' ? name.replace(/^minecraft:/, '') : null;

function heldTint(index, tints, key) {
    if (!Number.isInteger(index) || index < 0) return 0xffffff;
    const tint = Array.isArray(tints) ? tints[index] : null;
    if (tint && typeof tint === 'object') {
        const type = plainName(tint.type);
        const value = type === 'constant' ? tint.value : Number.isInteger(tint.default) ? tint.default : type === 'grass' ? HELD_TINTS.grass : null;
        return Number.isInteger(value) ? value & 0xffffff : 0xffffff;
    }
    // Potions, splash and lingering potions share this tinted layer.
    if (key === 'item/potion_overlay') return POTION_TINT;
    const fixed = tintOf(key);
    return typeof fixed === 'string' ? HELD_TINTS[fixed] : fixed || 0xffffff;
}

// A display transform as the game reads it (ItemTransform's deserializer): rotation in degrees,
// translation in model pixels within +-80 (5 blocks), scale within +-4.
const triple = (value, fallback) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value.slice() : fallback;
function transformOf(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const clamp = (limit) => (value) => Math.min(limit, Math.max(-limit, value));
    return { rotation: triple(raw.rotation, [0, 0, 0]), translation: triple(raw.translation, [0, 0, 0]).map(clamp(80)),
        scale: triple(raw.scale, [1, 1, 1]).map(clamp(4)) };
}

// Which models an item definition (1.21.4+, items/<name>.json) draws for one display context: an idle
// item (condition: its on_false), the context's own case where the definition selects by context, else
// its fallback, every model of a composite. A `special` model (shield, trident, chest, banner, head, bed
// before 26.x) is drawn by the game's code, not by a model: it yields its base model, which has a display
// but no shape. Anything else (empty, a bundle's selected item, a type newer than this) yields nothing.
function pickItem(node, context, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 16) return [];
    const type = plainName(node.type);
    const tints = Array.isArray(node.tints) ? node.tints : [];
    if (type === 'model') return typeof node.model === 'string' ? [{ model: node.model, tints, transformation: node.transformation ?? null }] : [];
    if (type === 'condition') return pickItem(node.on_false, context, depth + 1);
    if (type === 'select') {
        const cases = Array.isArray(node.cases) ? node.cases : [];
        const own = plainName(node.property) === 'display_context' ? cases.find((entry) => [].concat(entry?.when).includes(context)) : null;
        return pickItem(own ? own.model : node.fallback ?? cases[0]?.model, context, depth + 1);
    }
    if (type === 'range_dispatch') return pickItem(node.fallback ?? node.entries?.[0]?.model, context, depth + 1);
    if (type === 'composite') return (Array.isArray(node.models) ? node.models : []).flatMap((model) => pickItem(model, context, depth + 1));
    if (type === 'special') return typeof node.base === 'string' ? [{ model: node.base, tints, transformation: null }] : [];
    return [];
}

// One face of the box from..to (model pixels) as a quad, its texture coordinates [u0, v0, u1, v1] laid on
// the corners as the engine's reader lays them (face `rotation` turns them in 90 degree steps).
function faceQuad(from, to, face, [u0, v0, u1, v1], key, tint, turn = 0) {
    const points = FACES[face].map((corner) => corner.map((v, i) => (v ? to[i] : from[i]) / 16));
    const uv = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
    for (let i = 0; i < turn / 90; i++) uv.unshift(uv.pop());
    return { points, uv, tex: key, tint };
}
const flatQuad = ({ points, uv, tex, tint }) => ({ p: points.flat(), uv: uv.flat(), tex, tint });

// ItemModelGenerator: a sprite layer becomes a slab one model pixel thick round the middle (z 7.5 to 8.5):
// its front and back carry the whole sprite, and every pixel edge between a pixel the game keeps (alpha
// above 0) and one it drops, or the sprite's border, gets a side one pixel square, coloured by its own
// pixel (its centre, so the nearest texel is never a neighbour's). `texture`: { width, height, alpha } of
// the first frame, as the engine's reader decodes it.
function spriteQuads(key, texture, tint, out) {
    const { width: w, height: h, alpha } = texture ?? {};
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 64 || h > 64 || !alpha || alpha.length < w * h) return;
    const size = 16 / w;
    out.push(flatQuad(faceQuad([0, 0, 7.5], [16, 16, 8.5], 'south', [0, 0, 16, 16], key, tint)));
    out.push(flatQuad(faceQuad([0, 0, 7.5], [16, 16, 8.5], 'north', [16, 0, 0, 16], key, tint)));
    const open = (x, y) => x < 0 || y < 0 || x >= w || y >= h || alpha[y * w + x] === 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (open(x, y)) continue;
            const from = [x * size, 16 - (y + 1) * size, 7.5], to = [(x + 1) * size, 16 - y * size, 8.5];
            const u = (x + .5) * size, v = (y + .5) * size;
            for (const [face, dx, dy] of [['up', 0, -1], ['down', 0, 1], ['west', -1, 0], ['east', 1, 0]]) {
                if (open(x + dx, y + dy)) out.push(flatQuad(faceQuad(from, to, face, [u, v, u, v], key, tint)));
            }
        }
    }
}

// A model's elements as quads, as the engine's block model reader shapes a block's (minecraft-block-models.js:
// the element's rotation about its origin, default texture coordinates from its extent, face rotation).
// `texture(name)` resolves a face's texture to a key or null, `tint(index, key)` its colour.
function rotateAbout(point, axis, degrees, origin, rescale) {
    if (!degrees) return point;
    const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const p = point.map((v, i) => v - origin[i]);
    const [u, v] = { x: [1, 2], y: [2, 0], z: [0, 1] }[axis] ?? [];
    if (u === undefined) return point;
    const scale = rescale ? 1 / Math.cos(a) : 1, first = (p[u] * c - p[v] * s) * scale, second = (p[u] * s + p[v] * c) * scale;
    p[u] = first; p[v] = second;
    return p.map((value, i) => value + origin[i]);
}
function elementQuads(elements, texture, tint, out) {
    for (const element of elements) {
        const a = element?.from, b = element?.to;
        if (![a, b].every((corner) => Array.isArray(corner) && corner.length === 3 && corner.every(Number.isFinite))) continue;
        for (const [face, spec] of Object.entries(element.faces ?? {})) {
            if (!FACES[face] || !spec || typeof spec !== 'object') continue;
            const key = texture(spec.texture);
            if (!key) continue;
            const defaults = { north: [16 - b[0], 16 - b[1], 16 - a[0], 16 - a[1]], south: [a[0], 16 - b[1], b[0], 16 - a[1]],
                west: [a[2], 16 - b[1], b[2], 16 - a[1]], east: [16 - b[2], 16 - b[1], 16 - a[2], 16 - a[1]],
                up: [a[0], a[2], b[0], b[2]], down: [a[0], 16 - b[2], b[0], 16 - a[2]] };
            const uv = Array.isArray(spec.uv) && spec.uv.length === 4 && spec.uv.every(Number.isFinite) ? spec.uv : defaults[face];
            const quad = faceQuad(a, b, face, uv, key, tint(spec.tintindex, key), Number(spec.rotation) || 0);
            const rotation = element.rotation;
            if (rotation && typeof rotation === 'object') {
                const origin = triple(rotation.origin, [8, 8, 8]).map((v) => v / 16);
                quad.points = quad.points.map((point) => rotateAbout(point, rotation.axis, Number(rotation.angle) || 0, origin, rotation.rescale === true));
            }
            out.push(flatQuad(quad));
        }
    }
}

// A composite's part may be moved (items/*.json `transformation`, from 26.x: the bed's foot one block
// behind its head): translation, left rotation, scale, right rotation (quaternions [x, y, z, w]), as the
// game's Transformation applies them.
function transformQuads(quads, transformation) {
    if (!transformation || typeof transformation !== 'object' || Array.isArray(transformation)) return;
    const turn = (q) => {
        if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return (p) => p;
        const [x, y, z, w] = q;
        return ([px, py, pz]) => {
            // q p q*: p + 2w (v x p) + 2 v x (v x p)
            const cx = y * pz - z * py, cy = z * px - x * pz, cz = x * py - y * px;
            return [px + 2 * (w * cx + y * cz - z * cy), py + 2 * (w * cy + z * cx - x * cz), pz + 2 * (w * cz + x * cy - y * cx)];
        };
    };
    const right = turn(transformation.right_rotation), left = turn(transformation.left_rotation);
    const scale = triple(transformation.scale, [1, 1, 1]), move = triple(transformation.translation, [0, 0, 0]);
    for (const quad of quads) {
        for (let i = 0; i < 12; i += 3) {
            const [x, y, z] = right([quad.p[i], quad.p[i + 1], quad.p[i + 2]]);
            const turned = left([x * scale[0], y * scale[1], z * scale[2]]);
            quad.p[i] = turned[0] + move[0]; quad.p[i + 1] = turned[1] + move[1]; quad.p[i + 2] = turned[2] + move[2];
        }
    }
}

// An item model and its parents merged as the game merges them: textures and elements from the nearest
// model that has them, each display transform from the nearest that has it, where a model that gives a
// right hand and no left hand gives the right hand for both (ItemTransforms' deserializer). `root` is the
// builtin model the chain ends in: builtin/generated (a sprite) or builtin/entity (the game's own code).
// `guiLight` the nearest `gui_light` (BlockModel.getGuiLight; the game's default is side): item/generated
// says front, which makes an item flat to the game (BakedModel.isGui3d false), and flat items lie in a
// pile on the ground where block items scatter (voxel-view.js dropVertices).
function itemModel(name, json) {
    const merged = { textures: {}, elements: null, display: {}, root: null, guiLight: null };
    let current = plainName(name);
    for (let depth = 0; current && depth < 32; depth++) {
        if (current.startsWith('builtin/')) { merged.root = current; break; }
        const own = json(`models/${current}`);
        if (!own || typeof own !== 'object') break;
        for (const [key, value] of Object.entries(own.textures ?? {})) if (!(key in merged.textures)) merged.textures[key] = value;
        if (!merged.elements && Array.isArray(own.elements)) merged.elements = own.elements;
        if (merged.guiLight === null && typeof own.gui_light === 'string') merged.guiLight = own.gui_light;
        const display = own.display ?? {}, right = display.thirdperson_righthand;
        for (const [context, value] of [['right', right], ['left', display.thirdperson_lefthand ?? right], ['ground', display.ground]]) {
            if (value && !(context in merged.display)) merged.display[context] = transformOf(value);
        }
        current = plainName(own.parent);
    }
    return merged;
}

// The quads and display of the models picked for one context, and `flat` when the first model is flat to
// the game (gui_light front). `json(name)` reads a jar JSON (null when missing), `sprite(key)` decodes a
// texture's first frame, `has(key)` says whether the jar has it.
function itemShape(entries, { json, sprite, has }) {
    const quads = [];
    let display = null, flat = null;
    for (const entry of entries) {
        const model = itemModel(entry.model, json);
        display ??= model.display;
        flat ??= model.guiLight === 'front';
        const texture = (value) => {
            let name = typeof value === 'object' && value ? value.sprite : value;
            for (let i = 0; typeof name === 'string' && name.startsWith('#') && i < 12; i++) {
                name = model.textures[name.slice(1)];
                if (name && typeof name === 'object') name = name.sprite;
            }
            const key = typeof name === 'string' && !name.startsWith('#') ? plainName(name) : null;
            return key && has(key) ? key : null;
        };
        const tint = (index, key) => heldTint(index, entry.tints, key);
        const own = [];
        if (model.elements?.length) elementQuads(model.elements, texture, tint, own);
        else if (model.root === 'builtin/generated') {
            // ItemModelGenerator reads layer0 to layer4, each tinted by its own number.
            for (let layer = 0; layer < 5; layer++) {
                const key = texture(model.textures[`layer${layer}`]);
                if (key) spriteQuads(key, sprite(key), tint(layer, key), own);
            }
        }
        transformQuads(own, entry.transformation);
        quads.push(...own);
    }
    return { quads: quads.length <= MAX_ITEM_QUADS ? quads : [], display: display ?? {}, ...(flat ? { flat: true } : {}) };
}

// What a character holding `name` shows in its hand. Before 1.21.4 the jar's item model is the
// inventory's, and the game's code swaps in <name>_in_hand where there is one (trident, spyglass). An
// item the game draws in hand with its own code shows its flat inventory sprite where there is one
// (trident), else nothing (shield, chest, banner, head, bed before 26.x): never a made-up shape.
function heldShape(name, reader) {
    const definition = reader.json(`items/${name}`);
    const entries = (context) => definition ? pickItem(definition.model, context)
        : context !== 'gui' && reader.json(`models/item/${name}_in_hand`) ? [{ model: `item/${name}_in_hand`, tints: [] }]
            : [{ model: `item/${name}`, tints: [] }];
    const hand = itemShape(entries('thirdperson_righthand'), reader);
    return hand.quads.length ? hand : itemShape(entries('gui'), reader);
}

// What the same item looks like lying on the ground (ItemEntityRenderer draws it in the GROUND context).
// From 1.21.4 its definition picks the model for that context; before, ItemRenderer swaps the inventory
// model in for the ground where the hand has its own (trident, spyglass), so the ground always takes
// models/item/<name>.
function groundShape(name, reader) {
    const definition = reader.json(`items/${name}`);
    return itemShape(definition ? pickItem(definition.model, 'ground') : [{ model: `item/${name}`, tints: [] }], reader);
}

// An item's def: its hand shape (heldShape) as { quads, display, flat }, and `ground` with the same fields
// only where the ground draws another model than the hand (a spyglass: its 3D model in hand, its sprite
// on the ground), so most items go once.
function itemDef(name, textures) {
    if (typeof name !== 'string' || !ITEM_NAME.test(name)) return { name: String(name).slice(0, 64), quads: null };
    // A damaged JSON or PNG in the jar is missing, as a damaged block is.
    const attempt = (read) => (key) => { try { return read(key); } catch { return null; } };
    const reader = { json: attempt((file) => models.json(file)), sprite: attempt((key) => models.texture(key)),
        has: (key) => Boolean(assets[TEXTURE(key)]) };
    const shape = heldShape(name, reader), ground = groundShape(name, reader);
    const own = (value) => ({ quads: value.quads.length ? value.quads : null, display: value.display, ...(value.flat ? { flat: true } : {}) });
    for (const quad of [...shape.quads, ...ground.quads]) texturePng(quad.tex, textures);
    const def = { name, ...own(shape) };
    if (JSON.stringify(ground) !== JSON.stringify(shape)) def.ground = own(ground);
    return def;
}

const SKIN_URL = /^https?:\/\/textures\.minecraft\.net\/texture\/[0-9a-f]{16,128}$/;
async function skin(url) {
    if (!SKIN_URL.test(url)) return null;
    try {
        const response = await fetch(url.replace(/^http:/, 'https:'), { signal: AbortSignal.timeout(8000) });
        const bytes = new Uint8Array(await response.arrayBuffer());
        return response.ok && bytes.length < 65536 ? bytes : null;
    } catch { return null; }
}

if (parentPort) {
    const ready = load();
    parentPort.on('message', async (message) => {
        let reply = { id: message.id };
        try {
            await ready;
            const textures = new Map();
            if (message.type === 'states') reply.defs = message.states.map((id) => stateDef(id, textures));
            else if (message.type === 'entities') reply.defs = message.names.map((name) => entityDef(name, textures));
            else if (message.type === 'items') reply.defs = message.names.slice(0, 16).map((name) => itemDef(name, textures));
            else if (message.type === 'textures') for (const key of message.keys.slice(0, 16)) { if (TEXTURE_BY_NAME.test(key)) texturePng(key, textures); }
            else if (message.type === 'skin') reply.png = await skin(message.url);
            reply.textures = [...textures].map(([key, png]) => ({ key, png }));
            reply.jar = Object.keys(assets).length > 0;
        } catch (error) {
            reply = { id: message.id, error: String(error?.message ?? error) };
        }
        parentPort.postMessage(reply);
    });
} else if (typeof module !== 'undefined') {
    // Required outside a worker (test/aro-view.test.js): the pieces without the engine.
    module.exports = { readJar, gameJarAssets, tintOf, SKIN_URL, heldShape, groundShape, spriteQuads, elementQuads };
}
