









import { OWN_ITEM_POLICY } from "../../action/gameplay-policy.js";
import { observePersonalBlocks } from "./personal-changes.js";

const STORAGE = /^(chest|trapped_chest|barrel|ender_chest)$|(?:^|_)shulker_box$/;
const BED = /(?:^|_)bed$/;
const STATIONS = /^(crafting_table|furnace|blast_furnace|smoker|anvil|chipped_anvil|damaged_anvil|enchanting_table|brewing_stand|smithing_table|stonecutter|grindstone|loom|cartography_table|fletching_table|lectern|composter)$/;
const TEMPORARY = new Set(OWN_ITEM_POLICY.temporary_names);
const BUILD_ACTIONS = new Set(["build", "build_schematic"]);
const keyOf = value => `${value.dimension}:${value.position.x},${value.position.y},${value.position.z}`;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const checked = new WeakMap();

export const isOwnItemName = name => typeof name === "string" && (STORAGE.test(name) || BED.test(name) || STATIONS.test(name));



function staysBecause(item, places, holdsItems) {
  if (BED.test(item.name)) return "bed";
  if (STORAGE.test(item.name)) return "storage";
  if (!TEMPORARY.has(item.name)) return "workstation";
  if (BUILD_ACTIONS.has(item.placed_by_action)) return "part of a build";
  if (item.name !== "crafting_table" && holdsItems(item)) return "may hold items";
  const place = places.filter(value => value.dimension === item.dimension && distance(value.position, item.position) <= OWN_ITEM_POLICY.keep_blocks)
    .sort((a, b) => distance(a.position, item.position) - distance(b.position, item.position))[0];
  return place ? `near ${place.name}` : null;
}




export function ownItems(world, { holdsItems = () => true } = {}) {
  const items = [];
  for (const entry of world?.personal_changes || []) {
    const latest = entry.changes?.at(-1);
    if (!latest || !isOwnItemName(latest.after?.name)) continue;
    const seen = entry.last_observed;
    const gone = seen && seen.at >= latest.at && seen.block?.name !== latest.after.name;
    const item = { name: latest.after.name, position: { ...entry.position }, dimension: entry.dimension,
      placed_at: latest.at, placed_by_action: latest.action, purpose: latest.intention?.intent ?? null,
      state: gone ? "gone" : "standing", ...(gone ? { now: seen.block.name, checked_at: seen.at } : {}) };

    if (BED.test(item.name) && items.some(other => other.name === item.name && other.dimension === item.dimension && distance(other.position, item.position) <= 1)) continue;
    items.push(item);
  }
  const places = Array.isArray(world?.places) ? world.places : [];
  for (const item of items) {
    const reason = staysBecause(item, places, holdsItems);
    item.temporary = reason === null;
    if (reason) item.stays_because = reason;
  }
  return items;
}




export function checkOwnItems(world, { dimension, blockName, at }) {
  if (!blockName || !dimension || !Number.isFinite(Date.parse(at))) return false;
  const last = checked.get(world);
  if (last !== undefined && Date.parse(at) - last < OWN_ITEM_POLICY.check_ms) return false;
  checked.set(world, Date.parse(at));
  const blocks = [];
  for (const entry of world.personal_changes || []) {
    const latest = entry.changes?.at(-1);
    if (entry.dimension !== dimension || !latest || !isOwnItemName(latest.after?.name)) continue;
    const name = blockName(entry.position);
    if (name == null || name === entry.last_observed?.block?.name) continue;
    blocks.push({ name, position: { ...entry.position } });
  }
  return blocks.length > 0 && observePersonalBlocks(world, { dimension, blocks, at, source: "loaded_chunk" });
}




export function ownItemsView(world, observation, options) {
  const dimension = observation?.world?.dimension, here = observation?.self?.position;
  const at = here && [here.x, here.y, here.z].every(Number.isFinite) ? here : null;
  const standing = ownItems(world, options).filter(item => item.state === "standing");
  const local = standing.filter(item => !dimension || item.dimension === dimension)
    .map(item => ({ ...item, distance: at ? Math.round(distance(at, { x: item.position.x + 0.5, y: item.position.y, z: item.position.z + 0.5 })) : null }))
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0) || keyOf(a).localeCompare(keyOf(b)));
  const limit = Math.ceil(OWN_ITEM_POLICY.listed_items / 2);
  const shown = [...local.filter(item => item.temporary).slice(0, limit), ...local.filter(item => !item.temporary).slice(0, limit)]
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0) || keyOf(a).localeCompare(keyOf(b)));
  return { items: shown.map(item => ({ name: item.name, position: item.position, distance: item.distance,
    temporary: item.temporary, ...(item.stays_because ? { stays_because: item.stays_because } : {}),
    placed_at: item.placed_at, purpose: item.purpose })),
    ...(local.length > shown.length ? { omitted_count: local.length - shown.length } : {}),
    ...(standing.length > local.length ? { in_other_dimensions: standing.length - local.length } : {}) };
}



export function pickUpRequest(item) {
  return { name: "collect", args: { names: [item.name], center: { ...item.position }, radius: 1, max_blocks: 1, timeout_ms: null } };
}
