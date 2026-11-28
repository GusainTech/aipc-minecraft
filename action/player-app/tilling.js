







export const TILLABLE = Object.freeze({
  grass_block: Object.freeze({ becomes: "farmland", needs_air_above: true }),
  dirt: Object.freeze({ becomes: "farmland", needs_air_above: true }),
  dirt_path: Object.freeze({ becomes: "farmland", needs_air_above: true }),
  coarse_dirt: Object.freeze({ becomes: "dirt", needs_air_above: true }),
  rooted_dirt: Object.freeze({ becomes: "dirt", needs_air_above: false, drops: "hanging_roots" }),
});

const AIR = new Set(["air", "cave_air", "void_air"]);








const CLEARABLE_PLANTS = new Set([
  "short_grass", "grass", "tall_grass", "fern", "large_fern", "short_dry_grass", "tall_dry_grass",
  "dead_bush", "bush", "firefly_bush", "red_shrub", "leaf_litter", "pink_petals", "wildflowers", "snow",
  "dandelion", "golden_dandelion", "poppy", "blue_orchid", "allium", "azure_bluet", "red_tulip", "orange_tulip",
  "white_tulip", "pink_tulip", "oxeye_daisy", "cornflower", "lily_of_the_valley", "open_eyeblossom", "closed_eyeblossom",
  "sunflower", "lilac", "rose_bush", "peony",
]);
export const isClearablePlant = name => CLEARABLE_PLANTS.has(name);
export const isHoe = name => typeof name === "string" && /_hoe$/.test(name);




export const isTillable = name => Object.hasOwn(TILLABLE, name);

const label = name => String(name || "block").replace(/_/g, " ");



export function hoeIdleSentence(hoe, target) {
  return target === "farmland" ? `The ${label(hoe)} in my hand had nothing to do: that block is already farmland.`
    : `The ${label(hoe)} in my hand doesn't till ${label(target)}; a hoe only tills grass blocks, dirt, coarse dirt, rooted dirt and dirt paths.`;
}






export function planTilling({ target, above, face = "up" }) {
  const rule = target && TILLABLE[target.name];
  if (!rule) {
    const message = target?.name === "farmland" ? "That block is already farmland, so the hoe has nothing to do there."
      : `A hoe can't till ${label(target?.name)}. It only works on grass blocks, dirt, coarse dirt, rooted dirt and dirt paths.`;
    return { action: "refuse", reason: target?.name === "farmland" ? "already_farmland" : "not_tillable", message };
  }
  if (!rule.needs_air_above) return { action: "till", becomes: rule.becomes, drops: rule.drops };
  if (face === "down") return { action: "refuse", reason: "bottom_face", message: `A hoe doesn't till ${label(target.name)} from underneath. I need to click its top or a side.` };
  if (!above) return { action: "refuse", reason: "above_unloaded", message: `I can't see the block above that ${label(target.name)} yet, so I didn't try to till it.` };
  if (AIR.has(above.name)) return { action: "till", becomes: rule.becomes };
  if (isClearablePlant(above.name)) return { action: "clear_then_till", clear: above, becomes: rule.becomes };
  return { action: "refuse", reason: "blocked_above", blocking: above,
    message: `The block on top of that ${label(target.name)} is ${label(above.name)}, not open air. A hoe only tills with open air above, and ${label(above.name)} isn't a wild plant I clear on my own; break or move it first.` };
}



const WATER_FILLED = new Set(["water", "bubble_column", "kelp", "kelp_plant", "seagrass", "tall_seagrass"]);
export function holdsWater(block) {
  if (!block) return false;
  if (WATER_FILLED.has(block.name)) return true;
  const waterlogged = (block.getProperties?.() || block.properties || {}).waterlogged;
  return waterlogged === true || waterlogged === "true";
}





export function farmlandHydration(blockAt, position) {
  let nearest = null, best = Infinity, unloaded = 0;
  for (let dy = 0; dy <= 1; dy++) for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
    const cell = { x: position.x + dx, y: position.y + dy, z: position.z + dz };
    const block = blockAt(cell.x, cell.y, cell.z);
    if (!block) { unloaded++; continue; }
    if (!holdsWater(block)) continue;
    const d = Math.hypot(dx, dy, dz);
    if (d < best) { best = d; nearest = cell; }
  }
  const at = p => `(${p.x}, ${p.y}, ${p.z})`;
  if (nearest) return { water_in_range: true, nearest_water: nearest, summary: `water within reach at ${at(nearest)}, so this farmland will turn wet` };
  return { water_in_range: unloaded ? null : false, nearest_water: null, ...(unloaded ? { unloaded_cells: unloaded } : {}),
    summary: `no water within 4 blocks at this height or one above${unloaded ? ` among the loaded cells (${unloaded} not loaded)` : ""}, so this farmland stays dry` };
}
