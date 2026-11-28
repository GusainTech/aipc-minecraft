// Geometry shared by the view and its terrain worker. This file performs no meshing on load.
(() => {
    const STRIDE = 11, UNKNOWN = 1, ATLAS = 1024, TILE = 16, PER_ROW = ATLAS / TILE;
    // Without the player's jar: flat colours by block name, so the view still shows the place.
    const FALLBACK = [
        [/water|kelp|seagrass|bubble_column/, 0x4a7fd0], [/lava|magma/, 0xe8691b], [/grass_block|moss|leaves|vine|fern|grass/, 0x6f9e45],
        [/snow|quartz|calcite|white_/, 0xeef3f4], [/ice|glass/, 0x9ec3f5], [/sand|end_stone/, 0xdccf9e],
        [/dirt|mud|farmland|podzol/, 0x8b6a48], [/log|wood|planks|fence|door|chest|bamboo|stairs|slab/, 0xa38050],
        [/netherrack|brick|red_|crimson/, 0x8a3f3a], [/deepslate|basalt|blackstone|obsidian/, 0x4f4f57],
        [/gold|yellow_|hay|torch/, 0xe0bb4a]
    ];
    const fallbackColor = (name) => FALLBACK.find(([pattern]) => pattern.test(name))?.[1] ?? 0x8f8f8f;
    const TINTS = { grass: 0, foliage: 1, water: 2 };
    const CUBE = [
        { n: [1, 0, 0], p: [[1,0,1], [1,0,0], [1,1,0], [1,1,1]] }, { n: [-1, 0, 0], p: [[0,0,0], [0,0,1], [0,1,1], [0,1,0]] },
        { n: [0, 1, 0], p: [[0,1,1], [1,1,1], [1,1,0], [0,1,0]] }, { n: [0, -1, 0], p: [[0,0,0], [1,0,0], [1,0,1], [0,0,1]] },
        { n: [0, 0, 1], p: [[0,0,1], [1,0,1], [1,1,1], [0,1,1]] }, { n: [0, 0, -1], p: [[1,0,0], [0,0,0], [0,1,0], [1,1,0]] }
    ];
    const AO = [.52, .68, .84, 1];
    // One quad: its corners, texture coordinates, face shade per corner, colour, and the game's light
    // per corner as [sky, block]. Entity models add `part`, the model part each vertex moves with
    // (voxel-view.js); terrain leaves it out.
    function pushQuad(out, points, uvs, shade, tint, light, part) {
        const r = (tint >> 16) / 255, g = ((tint >> 8) & 255) / 255, b = (tint & 255) / 255;
        // Split along the brighter diagonal so corner shadows do not streak.
        const order = shade[0] + shade[2] >= shade[1] + shade[3] ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 1, 3, 0];
        for (const i of order) {
            out.push(points[i][0], points[i][1], points[i][2], uvs[i][0], uvs[i][1],
                r * shade[i], g * shade[i], b * shade[i], 1, light[i][0], light[i][1]);
            if (part !== undefined) out.push(part);
        }
    }

    // Terrain comes in world-aligned sections of 16 x 16 x 16 cells (src/companion/aro-view.js), cell
    // index (y * 16 + z) * 16 + x. A key packs the section's position into one number so the view can
    // look sections up without building a string each draw: x and z sections reach +-1,875,000 (the
    // world border at 30 million blocks) and fit 22 bits each, y sections +-127 (a datapack's build
    // limit of +-2032) fits 9, 53 bits in all, the exact range of a double.
    const SECTION = 16, CELLS = SECTION * SECTION * SECTION, HALF_XZ = 2 ** 21, HALF_Y = 256;
    const sectionKey = (sx, sy, sz) => ((sx + HALF_XZ) * 2 ** 22 + (sz + HALF_XZ)) * 2 * HALF_Y + (sy + HALF_Y);
    const validSection = (sx, sy, sz) => [sx, sy, sz].every(Number.isInteger)
        && Math.abs(sx) < HALF_XZ && Math.abs(sz) < HALF_XZ && Math.abs(sy) < HALF_Y;
    const part = (v) => v < 0 ? 0 : v >= SECTION ? 2 : 1;

    // One section's mesh, positions local to the section (0..16). `world` maps sectionKey to
    // { cells: Uint16Array | null (all air), light, biomes }. Cells one step outside are read from the 26
    // neighbouring sections: a missing one is unknown (its faces stay hidden, its light open sky, as at the
    // edge of the sampled volume before), so a section looks the same as the same blocks inside one box.
    // Also reports what the mesh lacked, so the view re-meshes it only when that arrives: palette numbers
    // without their def (here or in a neighbour cell it read), textures without an atlas tile yet and a
    // biome without its tints.
    function meshSection(world, [sx, sy, sz], defs, tiles, tints) {
        const solid = [], water = [], missingDefs = new Set(), missingTiles = new Set();
        let missingTints = false;
        const self = world.get(sectionKey(sx, sy, sz));
        const around = new Array(27);
        for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
            around[((dy + 1) * 3 + dz + 1) * 3 + dx + 1] = world.get(sectionKey(sx + dx, sy + dy, sz + dz)) ?? null;
        }
        const sectionAt = (x, y, z) => around[(part(y) * 3 + part(z)) * 3 + part(x)];
        const local = (x, y, z) => ((y & 15) * SECTION + (z & 15)) * SECTION + (x & 15);
        // The game's light in a cell as [sky, block]; in a section the view does not have, open sky.
        function lightAt(x, y, z) {
            const section = sectionAt(x, y, z);
            if (!section?.light) return [15, 0];
            const value = section.light[local(x, y, z)];
            return [value >> 4, value & 15];
        }
        function cell(x, y, z) {
            const section = sectionAt(x, y, z);
            return !section ? -1 : section.cells ? section.cells[local(x, y, z)] : 0;
        }
        function defOf(c) {
            if (c <= UNKNOWN) return undefined;
            const def = defs.get(c);
            if (!def) missingDefs.add(c);
            return def;
        }
        const result = () => ({ solid: new Float32Array(solid), water: new Float32Array(water),
            missingDefs: [...missingDefs], missingTiles: [...missingTiles], missingTints });
        if (!self?.cells) return result();
        const { cells, biomes } = self;
        // Faces towards a section the view does not have, or an unloaded chunk, stay hidden.
        const hides = (c) => c < 0 || c === UNKNOWN || defOf(c)?.cube === true;
        const solidAt = (x, y, z) => { const c = cell(x, y, z); return c > UNKNOWN && defOf(c)?.cube === true ? 1 : 0; };
        const fluidOf = (def) => def?.fluid ? def.name : def?.water ? 'water' : null;
        for (let y = 0; y < SECTION; y += 1) for (let z = 0; z < SECTION; z += 1) for (let x = 0; x < SECTION; x += 1) {
            const index = cells[(y * SECTION + z) * SECTION + x];
            if (index <= UNKNOWN) continue;
            const def = defOf(index);
            if (!def) continue;
            const color = fallbackColor(def.name);
            const biomeIndex = biomes?.[z * SECTION + x];
            const biome = tints?.[biomeIndex];
            const quads = def.box ? CUBE.map((face) => ({ p: face.p.flat(), uv: [0, 0, 16, 0, 16, 16, 0, 16], cull: face.n, tex: null, tint: 0, pass: 0 })) : def.quads;
            const above = defOf(cell(x, y + 1, z));
            const own = lightAt(x, y, z);
            for (const quad of quads) {
                const liquid = quad.tex === 'block/water_still' || quad.tex === 'block/lava_still' || (def.fluid && !quad.tex);
                if (quad.cull) {
                    const near = cell(x + quad.cull[0], y + quad.cull[1], z + quad.cull[2]);
                    const nearDef = defOf(near);
                    if (hides(near)) continue;
                    if (liquid && fluidOf(nearDef) && fluidOf(nearDef) === (def.fluid ? def.name : 'water')) continue;
                    if (nearDef?.id === def.id && /glass|ice/.test(def.name) && !/pane/.test(def.name)) continue;
                }
                const raise = liquid && fluidOf(above) && fluidOf(above) === (def.fluid ? def.name : 'water');
                const points = [0, 1, 2, 3].map((i) => [quad.p[i * 3], raise && quad.p[i * 3 + 1] > .5 ? 1 : quad.p[i * 3 + 1], quad.p[i * 3 + 2]]);
                // The engine's reader winds faces clockwise seen from outside, so the outward normal is e2 x e1.
                const e1 = points[1].map((v, i) => v - points[0][i]), e2 = points[3].map((v, i) => v - points[0][i]);
                let n = quad.cull ?? [e2[1] * e1[2] - e2[2] * e1[1], e2[2] * e1[0] - e2[0] * e1[2], e2[0] * e1[1] - e2[1] * e1[0]];
                const length = Math.hypot(...n) || 1;
                n = n.map((v) => v / length);
                // Minecraft's face light: top 1, bottom .5, north and south .8, east and west .6.
                const shade = n[1] > .7 ? 1 : n[1] < -.7 ? .5 : Math.abs(n[2]) > Math.abs(n[0]) ? .8 : .6;
                const axis = n.findIndex((v) => Math.abs(v) > .99);
                const side = axis >= 0 ? (n[axis] > 0 ? 1 : 0) : -1;
                const onEdge = side >= 0 && points.every((point) => Math.abs(point[axis] - side) < .001);
                const shades = [], lights = [];
                for (const point of points) {
                    if (!onEdge) { shades.push(shade); lights.push(own); continue; }
                    // Smooth lighting: each corner takes the light of the open cells in front of the face
                    // round it, and is darker for each solid block touching it there.
                    const front = [x, y, z].map((v, i) => v + (i === axis ? (side ? 1 : -1) : 0));
                    const [a, b] = [0, 1, 2].filter((i) => i !== axis);
                    const da = point[a] > .5 ? 1 : -1, db = point[b] > .5 ? 1 : -1;
                    const at = (oa, ob) => { const p = [...front]; p[a] += oa; p[b] += ob; return p; };
                    const near = [at(0, 0), at(da, 0), at(0, db), at(da, db)];
                    const s1 = solidAt(...near[1]), s2 = solidAt(...near[2]), corner = solidAt(...near[3]);
                    shades.push(shade * AO[s1 && s2 ? 0 : 3 - s1 - s2 - corner]);
                    const open = near.filter((p, i) => i === 0 || !solidAt(...p)).map((p) => lightAt(...p));
                    lights.push([open.reduce((sum, l) => sum + l[0], 0) / open.length, open.reduce((sum, l) => sum + l[1], 0) / open.length]);
                }
                const slot = quad.tex ? tiles.get(quad.tex) : 0;
                if (slot === undefined) missingTiles.add(quad.tex);
                const tx = ((slot ?? 0) % PER_ROW) * TILE, ty = Math.floor((slot ?? 0) / PER_ROW) * TILE;
                const uvs = [0, 1, 2, 3].map((i) => [(tx + Math.min(15.98, Math.max(.02, quad.uv[i * 2]))) / ATLAS, (ty + Math.min(15.98, Math.max(.02, quad.uv[i * 2 + 1]))) / ATLAS]);
                if (quad.tex && typeof quad.tint === 'string' && biomeIndex !== undefined && !biome) missingTints = true;
                const tint = !quad.tex ? color : typeof quad.tint === 'string' ? biome?.[TINTS[quad.tint]] ?? 0xffffff : quad.tint || 0xffffff;
                const placed = points.map((point) => [point[0] + x, point[1] + y, point[2] + z]);
                pushQuad(quad.pass === 2 ? water : solid, placed, uvs, shades, tint, lights);
            }
        }
        return result();
    }

    // The view's block fragments (voxel-view.js) take a block's colour the way its mesh does: fallbackColor
    // in Simple view, TINTS for the biome colour of a tinted texture.
    globalThis.voxelGeometry = { STRIDE, UNKNOWN, ATLAS, TILE, PER_ROW, CUBE, SECTION, CELLS, TINTS, fallbackColor, pushQuad, sectionKey, validSection, meshSection };
})();
