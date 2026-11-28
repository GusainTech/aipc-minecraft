import { createHash } from "node:crypto";
const turns = ["north", "east", "south", "west"];
export function rotateOffset(point, rotation = "0") {
  const { x, y, z } = point;
  switch (String(rotation)) {
    case "0": return { x, y, z };
    case "90": return { x: -z, y, z: x };
    case "180": return { x: -x, y, z: -z };
    case "270": return { x: z, y, z: -x };
    default: throw new Error("Use a quarter-turn rotation.");
  }
}
export function rotateProperties(properties, rotation) {
  const quarter = Number(rotation) / 90;
  return (properties || []).map(({ name, value }) => {
    if (name === "facing" && turns.includes(value)) value = turns[(turns.indexOf(value) + quarter) % 4];
    else if (name === "axis" && quarter % 2 && ["x", "z"].includes(value)) value = value === "x" ? "z" : "x";
    else if (name === "rotation" && /^\d+$/.test(value)) value = String((Number(value) + quarter * 4) % 16);
    return { name, value };
  });
}
export function expandBlueprint({ origin, rotation = "0", cells = [], parts = [] }, maxCells = 1024) {
  const result = new Map(), single = new Set();
  const add = (offset, entry, fromPart = false) => {
    if (![offset.x, offset.y, offset.z].every(Number.isInteger)) throw new Error("Blueprint offsets must be whole block coordinates.");
    const p = rotateOffset(offset, rotation);
    const position = { x: origin.x + p.x, y: origin.y + p.y, z: origin.z + p.z };
    if (!Object.values(position).every(Number.isInteger)) throw new Error("The blueprint origin must use whole block coordinates.");
    const key = `${position.x},${position.y},${position.z}`;


    if (fromPart && single.has(key)) return;
    if (!fromPart) single.add(key);
    const face = turns.includes(entry.face) ? turns[(turns.indexOf(entry.face) + Number(rotation) / 90) % 4] : entry.face;

    result.set(key, { position, item: entry.item, face: face || null, properties: rotateProperties(entry.properties, rotation), ...(entry.adjust?.length ? { adjust: entry.adjust } : {}) });
    if (result.size > maxCells) throw new Error(`This blueprint exceeds the ${maxCells}-block work limit.`);
  };
  for (const entry of cells) add(entry.offset, entry);
  for (const part of parts) {
    if (![...Object.values(part.from), ...Object.values(part.to)].every(Number.isInteger)) throw new Error("Geometry endpoints must use whole block coordinates.");
    if (part.shape === "line") {
      const n = Math.max(Math.abs(part.to.x - part.from.x), Math.abs(part.to.y - part.from.y), Math.abs(part.to.z - part.from.z));
      if (n + 1 > maxCells) throw new Error("This line exceeds the block work limit.");
      for (let i = 0; i <= n; i++) add(Object.fromEntries(["x", "y", "z"].map(key => [key, Math.round(part.from[key] + (part.to[key] - part.from[key]) * (n ? i / n : 0))])), part, true);
    } else if (part.shape === "box") {
      const lo = Object.fromEntries(["x", "y", "z"].map(key => [key, Math.min(part.from[key], part.to[key])]));
      const hi = Object.fromEntries(["x", "y", "z"].map(key => [key, Math.max(part.from[key], part.to[key])]));
      const dims = ["x", "y", "z"].map(key => hi[key] - lo[key] + 1);



      const ring = part.hollow && dims[1] <= 2;
      const count = ring ? dims[1] * (dims[0] * dims[2] - Math.max(0, dims[0] - 2) * Math.max(0, dims[2] - 2))
        : dims.reduce((a, b) => a * b, 1) - (part.hollow ? dims.map(n => Math.max(0, n - 2)).reduce((a, b) => a * b, 1) : 0);
      if (count > maxCells) throw new Error("This box exceeds the block work limit.");

      if (dims.reduce((a, b) => a * b, 1) > maxCells * 32) throw new Error("This box is too large to inspect safely in one action.");
      for (let y = lo.y; y <= hi.y; y++) for (let x = lo.x; x <= hi.x; x++) for (let z = lo.z; z <= hi.z; z++) {
        if (!part.hollow || x === lo.x || x === hi.x || z === lo.z || z === hi.z || !ring && (y === lo.y || y === hi.y)) add({ x, y, z }, part, true);
      }
    } else throw new Error("This geometric part is not supported.");
  }
  pairTwoCellBlocks(result, single);
  if (result.size > maxCells) throw new Error(`This blueprint exceeds the ${maxCells}-block work limit.`);
  return [...result.values()];
}









const TWO_TALL = /^(?:.+_door|sunflower|lilac|rose_bush|peony|tall_grass|large_fern|pitcher_plant|small_dripleaf)$/;
const BED_STEP = { north: { x: 0, z: -1 }, south: { x: 0, z: 1 }, west: { x: -1, z: 0 }, east: { x: 1, z: 0 } };
const bareName = item => typeof item === "string" ? item.replace(/^minecraft:/, "") : "";
export const isTwoTall = item => TWO_TALL.test(bareName(item));
function otherHalf(cell) {
  const name = bareName(cell.item), props = cell.properties || [];
  const without = key => props.filter(prop => prop.name !== key);
  if (TWO_TALL.test(name)) return { step: { x: 0, y: 1, z: 0 }, own: [...without("half"), { name: "half", value: "lower" }], other: [...without("half"), { name: "half", value: "upper" }], shapes: true };
  if (!/_bed$/.test(name)) return null;
  const step = BED_STEP[props.find(prop => prop.name === "facing")?.value];

  return step ? { step: { ...step, y: 0 }, own: [...without("part"), { name: "part", value: "foot" }], other: [...without("part"), { name: "part", value: "head" }], shapes: false } : null;
}
function pairTwoCellBlocks(result, single) {
  const pairs = [...result.values()].map(cell => ({ cell, half: otherHalf(cell) })).filter(pair => pair.half);

  const along = ({ cell, half }) => cell.position.x * half.step.x + cell.position.y * half.step.y + cell.position.z * half.step.z;
  pairs.sort((a, b) => along(a) - along(b));
  for (const { cell, half } of pairs) {

    if (result.get(`${cell.position.x},${cell.position.y},${cell.position.z}`) !== cell) continue;
    const position = { x: cell.position.x + half.step.x, y: cell.position.y + half.step.y, z: cell.position.z + half.step.z };
    const key = `${position.x},${position.y},${position.z}`, there = result.get(key);
    const takes = !there || (!there.half_of && !there.no_room && (there.item === "air" || bareName(there.item) === bareName(cell.item) || (half.shapes && !single.has(key))));
    if (!takes) { cell.no_room = { position, item: there.item }; continue; }
    cell.properties = half.own;
    result.set(key, { position, item: cell.item, face: null, properties: half.other, half_of: { ...cell.position } });
  }
}








const SOFT_OBSTACLE = /^(?:.+_leaves|.+_sapling|mangrove_propagule|(?:flowering_)?azalea|dandelion|poppy|blue_orchid|allium|azure_bluet|.+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|torchflower|wither_rose|sunflower|lilac|rose_bush|peony|pitcher_plant|pink_petals|wildflowers|(?:open|closed)_eyeblossom|brown_mushroom|red_mushroom|crimson_fungus|warped_fungus|sweet_berry_bush|sugar_cane|kelp|kelp_plant|seagrass|tall_seagrass|lily_pad|moss_carpet|pale_moss_carpet|(?:cave|weeping|twisting)_vines(?:_plant)?|glow_lichen|hanging_roots|pale_hanging_moss|(?:crimson|warped)_roots|nether_sprouts|firefly_bush|bush|short_dry_grass|tall_dry_grass|leaf_litter|cactus_flower|snow|short_grass|grass|tall_grass|fern|large_fern|dead_bush|vine)$/;

const NATURAL_TERRAIN = /^(?:grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|mud|clay|sand|red_sand|gravel|stone|deepslate|granite|diorite|andesite|tuff|calcite|dripstone_block|sandstone|red_sandstone|terracotta|(?:white|orange|yellow|brown|red|light_gray)_terracotta|netherrack|soul_sand|soul_soil|basalt|smooth_basalt|blackstone|end_stone|snow_block|ice|packed_ice|blue_ice|moss_block|pale_moss_block|dirt_path|magma_block|obsidian|bedrock|.+_ore|ancient_debris|sulfur|potent_sulfur|cinnabar)$/;
export const isSoftObstacle = name => typeof name === "string" && SOFT_OBSTACLE.test(name);
export const isNaturalTerrain = name => typeof name === "string" && NATURAL_TERRAIN.test(name);





export function settledGround(item, actual, { covered = false } = {}) {
  const want = bareName(item);
  if (want === "dirt") return actual === "grass_block" || actual === "mycelium";
  if (want === "grass_block") return actual === "dirt" && covered;
  return false;
}



export function buildPlanId(cells) {
  const text = JSON.stringify(cells.map(cell => [cell.position.x, cell.position.y, cell.position.z, cell.item, cell.properties || []]));
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}








const WIRING = /^(?:redstone|repeater|comparator)$/;
const SOURCE = /^(?:redstone_torch|redstone_block|lever|\w+_button|\w*pressure_plate|daylight_detector|tripwire_hook|target|sculk_sensor|calibrated_sculk_sensor|lightning_rod)$/;
export const redstonePhase = item => { const name = bareName(item); return SOURCE.test(name) ? 2 : WIRING.test(name) ? 1 : 0; };





export function buildRank(cell, { door = false, fullCube = true } = {}) {
  if (/^(?:minecraft:)?(?:(?:water|lava)_bucket|kelp|seagrass|sea_pickle)$/.test(cell.item)) return cell.position.y + 0.9;
  return cell.position.y + (door ? 2 : fullCube ? 0 : 0.5);
}







export function outsideRegion(box, describe, { solid = new Set(), limit = 12000 } = {}) {
  const { min, max } = box;
  const volume = (max.x - min.x + 1) * (max.y - min.y + 1) * (max.z - min.z + 1);
  if (!(volume > 0) || volume > limit) return null;
  const cache = new Map(), key = (x, y, z) => `${x},${y},${z}`;
  const kind = (x, y, z) => {
    if (x < min.x || x > max.x || z < min.z || z > max.z || y < min.y - 4 || y > max.y + 2) return null;
    const k = key(x, y, z);
    if (solid.has(k)) return "solid";
    if (!cache.has(k)) cache.set(k, describe(x, y, z) ?? "solid");
    return cache.get(k);
  };
  const open = (x, y, z) => ["open", "water"].includes(kind(x, y, z));
  const standable = (x, y, z) => y >= min.y && y <= max.y && open(x, y, z) && open(x, y + 1, z) && (kind(x, y - 1, z) === "solid" || kind(x, y, z) === "water");
  const reached = new Set(), queue = [];
  const visit = (x, y, z) => { const k = key(x, y, z); if (!reached.has(k) && standable(x, y, z)) { reached.add(k); queue.push([x, y, z]); } };
  for (let y = min.y; y <= max.y; y++) for (let x = min.x; x <= max.x; x++) for (let z = min.z; z <= max.z; z++)
    if (x === min.x || x === max.x || z === min.z || z === max.z) visit(x, y, z);
  while (queue.length) {
    const [x, y, z] = queue.pop();
    if (kind(x, y, z) === "water") visit(x, y + 1, z);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, nz = z + dz;
      if (open(x, y + 2, z) || kind(x, y, z) === "water") visit(nx, y + 1, nz);
      for (let dy = 0; dy >= -3; dy--) {
        if (!open(nx, y + dy + 1, nz) || !open(nx, y + 1, nz)) break;
        if (standable(nx, y + dy, nz)) { visit(nx, y + dy, nz); break; }
        if (!open(nx, y + dy, nz)) break;
      }
    }
  }
  return reached;
}
