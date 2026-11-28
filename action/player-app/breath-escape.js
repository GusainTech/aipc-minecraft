








import prismarineBlock from "prismarine-block";
import { MOVEMENT_POLICY, SELF_PRESERVATION_POLICY } from "../gameplay-policy.js";

export const EYE_HEIGHT = 1.62;
const BODY_HEIGHT = 1.8;

const EYE_FLUID_OFFSET = 0.11111111;
const WATERY = new Set(["water", "flowing_water", "bubble_column", "kelp", "kelp_plant", "seagrass", "tall_seagrass"]);


const FALLING = /^(sand|red_sand|suspicious_sand|gravel|suspicious_gravel|dragon_egg|pointed_dripstone|scaffolding)$|_concrete_powder$|anvil$/;
const HARMFUL = new Set([...MOVEMENT_POLICY.harmful_blocks, ...MOVEMENT_POLICY.conditional_harmful_blocks]);
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];



const NOT_FOR_POCKET = /ice$|sponge$|^soul_sand$|^magma_block$|^infested_|^tnt$|shulker_box$|_ore$|^ancient_debris$|^spawner$|^bedrock$/;


const PLACE_SECONDS = 0.25, SCOOP_SECONDS = 0.25;

const props = block => block?.getProperties?.() ?? block?.properties ?? {};
const cellOf = p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const at = (c, dx, dy, dz) => ({ x: c.x + dx, y: c.y + dy, z: c.z + dz });
const key = c => `${c.x},${c.y},${c.z}`;
export const isWater = block => !!block && (WATERY.has(block.name) || props(block).waterlogged === true);

export const passable = block => !!block && block.boundingBox === "empty" && !HARMFUL.has(block.name) && !/lava/.test(block.name);
export const breathable = block => passable(block) && !isWater(block);

function fluidHeight(blockAt, cell, block) {
  if (isWater(blockAt(at(cell, 0, 1, 0)))) return 1;
  if (block.name !== "water") return 8 / 9; // waterlogged blocks and sea plants hold a source
  const level = Number(props(block).level ?? 0);
  return level === 0 || level >= 8 ? 8 / 9 : (8 - level) / 9;
}

export function eyesSubmerged(blockAt, feet, eyeHeight = EYE_HEIGHT) {
  const y = feet.y + eyeHeight - EYE_FLUID_OFFSET, cell = cellOf({ x: feet.x, y, z: feet.z }), block = blockAt(cell);
  return isWater(block) && y < cell.y + fluidHeight(blockAt, cell, block);
}

function cached(blockAt) {
  const cells = new Map();
  return c => { const k = key(c); if (!cells.has(k)) cells.set(k, blockAt(c) ?? null); return cells.get(k); };
}







export function airRoute(blockAt, feet, policy = SELF_PRESERVATION_POLICY) {
  const read = cached(blockAt), start = cellOf(feet);
  const open = c => passable(read(c)) && passable(read(at(c, 0, 1, 0)));
  const goal = c => passable(read(c)) && breathable(read(at(c, 0, 1, 0)));
  const cost = { side: 1 / policy.swim_blocks_per_second, up: 1 / policy.rise_blocks_per_second, down: 1 / policy.sink_blocks_per_second };
  let straight = null;
  for (let top = start, i = 0; i <= policy.breath_column_blocks && passable(read(top)); i++, top = at(top, 0, 1, 0)) {
    if (goal(top)) {
      const route = Array.from({ length: top.y - start.y + 1 }, (_, dy) => at(start, 0, dy, 0));
      straight = { route, goal: top, seconds: +((top.y - start.y) * cost.up).toFixed(3), horizontal_steps: 0 };
      break;
    }
    if (!passable(read(at(top, 0, 2, 0)))) break;
  }
  const best = new Map([[key(start), 0]]), previous = new Map(), heap = [[0, start]];
  const push = item => { heap.push(item); for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  let expanded = 0;
  while (heap.length && expanded < policy.breath_search_nodes) {
    const [seconds, cell] = pop();
    if (straight && seconds >= straight.seconds) return straight;
    if (seconds > best.get(key(cell))) continue;
    expanded++;
    if (goal(cell)) {
      const route = [cell];
      for (let k = key(cell); previous.has(k); k = key(route[0])) route.unshift(previous.get(k));
      return { route, goal: cell, seconds: +seconds.toFixed(3), horizontal_steps: route.slice(1).filter((c, i) => c.y === route[i].y).length };
    }
    for (const [dx, dy, dz, step] of [[1, 0, 0, cost.side], [-1, 0, 0, cost.side], [0, 0, 1, cost.side], [0, 0, -1, cost.side], [0, 1, 0, cost.up], [0, -1, 0, cost.down]]) {
      const next = at(cell, dx, dy, dz);
      if (Math.max(Math.abs(next.x - start.x), Math.abs(next.z - start.z), Math.abs(next.y - start.y)) > policy.breath_search_blocks) continue;
      if (!open(next)) continue;
      const total = seconds + step;
      if (total >= (best.get(key(next)) ?? Infinity) || straight && total >= straight.seconds) continue;
      best.set(key(next), total); previous.set(key(next), cell); push([total, next]);
    }
  }
  return straight;
}






export function digOption(blockAt, feet, { onGround = false, digSeconds, policy = SELF_PRESERVATION_POLICY } = {}) {
  if (typeof digSeconds !== "function") return null;
  const read = cached(blockAt), start = cellOf(feet);
  let head = at(start, 0, 1, 0);
  if (!passable(read(start)) || !passable(read(head))) return null;
  for (let i = 0; i < policy.breath_search_blocks && passable(read(at(head, 0, 1, 0))); i++) {
    if (breathable(read(at(head, 0, 1, 0)))) return null; // the column is open: swimming up reaches air
    head = at(head, 0, 1, 0);
  }
  const ceiling = at(head, 0, 1, 0), block = read(ceiling);
  if (!block || passable(block) || block.diggable === false || !Number.isFinite(block.hardness) || block.hardness < 0 || HARMFUL.has(block.name)) return null;
  const above = read(at(ceiling, 0, 1, 0));
  if (!above || isWater(above) || FALLING.test(above.name) || /lava/.test(above.name)) return null;
  if (SIDES.some(([dx, dz]) => { const side = read(at(ceiling, dx, 0, dz)); return !side || isWater(side) || /lava/.test(side.name); })) return null;
  const center = { x: ceiling.x + 0.5, y: ceiling.y + 0.5, z: ceiling.z + 0.5 };
  const reach = eyeY => Math.hypot(center.x - feet.x, center.y - eyeY, center.z - feet.z) <= policy.dig_reach_blocks;

  const rise = fromY => Math.max(0, head.y + 1 - EYE_HEIGHT - fromY) / policy.rise_blocks_per_second;
  const options = [];
  if (reach(feet.y + EYE_HEIGHT)) {
    const time = digSeconds(block, { onGround });
    if (Number.isFinite(time?.seconds)) options.push({ posture: onGround ? "standing" : "floating", seconds: time.seconds + rise(feet.y), dig_seconds: time.seconds, tool: time.tool ?? null, stand_y: null });
  }
  if (!onGround) {
    let floor = at(start, 0, -1, 0);
    for (let i = 0; i < policy.breath_search_blocks && passable(read(floor)); i++) floor = at(floor, 0, -1, 0);
    const support = read(floor);
    if (support?.boundingBox === "block" && !HARMFUL.has(support.name)) {
      const standY = floor.y + 1, time = digSeconds(block, { onGround: true });
      if (reach(standY + EYE_HEIGHT) && Number.isFinite(time?.seconds))
        options.push({ posture: "standing", seconds: Math.max(0, feet.y - standY) / policy.sink_blocks_per_second + time.seconds + rise(standY),
          dig_seconds: time.seconds, tool: time.tool ?? null, stand_y: standY });
    }
  }
  options.sort((a, b) => a.seconds - b.seconds);
  return options[0] ? { position: ceiling, name: block.name, goal: head, ...options[0], seconds: +options[0].seconds.toFixed(3), dig_seconds: +options[0].dig_seconds.toFixed(3) } : null;
}












export function pocketOption(blockAt, feet, { onGround = false, bucket = false, materials = [], policy = SELF_PRESERVATION_POLICY } = {}) {
  if (!bucket && !materials.length) return null;
  const read = cached(blockAt), start = cellOf(feet);
  let top = at(start, 0, 1, 0);
  if (!passable(read(start)) || !passable(read(top))) return null;
  for (let i = 0; i < policy.breath_search_blocks && passable(read(at(top, 0, 1, 0))); i++) {
    if (breathable(read(at(top, 0, 1, 0)))) return null; // the column is open: swimming up reaches air
    top = at(top, 0, 1, 0);
  }
  const water = read(top), cap = read(at(top, 0, 1, 0));
  if (water?.name !== "water" || !cap || isWater(cap) || FALLING.test(cap.name) || /lava/.test(cap.name)) return null;
  if (SIDES.some(([dx, dz]) => { const side = read(at(top, dx, 0, dz)); return !side || isWater(side) || /lava/.test(side.name); })) return null;


  const clear = top.y - EYE_HEIGHT + EYE_FLUID_OFFSET, rise = fromY => Math.max(0, clear - fromY) / policy.rise_blocks_per_second;
  const options = [];
  if (bucket && Number(props(water).level ?? 0) === 0)
    options.push({ method: "bucket", seconds: rise(feet.y) + SCOOP_SECONDS, dig_seconds: 0, material: null, tool: null, stand_y: null });
  if (materials.length) {
    let floor = at(start, 0, -1, 0);
    for (let i = 0; i < policy.breath_search_blocks && passable(read(floor)); i++) floor = at(floor, 0, -1, 0);
    const support = read(floor), standY = floor.y + 1;
    const face = { x: top.x + 0.5, y: top.y + 1, z: top.z + 0.5 }, eyeY = standY + EYE_HEIGHT;
    if (support?.boundingBox === "block" && !HARMFUL.has(support.name) && standY + BODY_HEIGHT <= top.y
      && Math.hypot(face.x - feet.x, face.y - eyeY, face.z - feet.z) <= policy.dig_reach_blocks) {
      const [material] = materials, sink = Math.max(0, feet.y - standY) / policy.sink_blocks_per_second;
      options.push({ method: "place", seconds: sink + PLACE_SECONDS + material.seconds + rise(standY),
        dig_seconds: material.seconds, material: material.name, tool: material.tool ?? null, stand_y: standY });
    }
  }
  options.sort((a, b) => a.seconds - b.seconds);
  return options[0] ? { position: top, goal: at(top, 0, -1, 0), ...options[0], seconds: +options[0].seconds.toFixed(3), dig_seconds: +options[0].dig_seconds.toFixed(3) } : null;
}




export function breathPlan(blockAt, feet, { onGround = false, digSeconds = null, pocket = null, exclude = [], policy = SELF_PRESERVATION_POLICY } = {}) {
  const route = airRoute(blockAt, feet, policy), dig = digOption(blockAt, feet, { onGround, digSeconds, policy });
  const air = pocket ? pocketOption(blockAt, feet, { onGround, ...pocket, policy }) : null;
  const options = [];
  if (route) options.push({ tactic: route.horizontal_steps ? "swim_to_air" : "swim_up", seconds: route.seconds, route });
  if (dig) options.push({ tactic: "dig_up", seconds: dig.seconds, dig });
  if (air) options.push({ tactic: "make_air_pocket", seconds: air.seconds, pocket: air });
  const usable = options.filter(option => !exclude.includes(option.tactic)).sort((a, b) => a.seconds - b.seconds);
  return { submerged: eyesSubmerged(blockAt, feet), chosen: usable[0] ?? null,
    options: options.map(option => ({ tactic: option.tactic, seconds: option.seconds })) };
}



export function carriedDigSeconds(bot) {
  const items = bot?.inventory?.items?.() ?? [];
  const helmet = bot?.inventory?.slots?.[bot.getEquipmentDestSlot?.("head")];
  const extra = helmet?.enchants ?? [], effects = bot?.entity?.effects ?? {};
  return (block, { onGround }) => {
    let best = null;
    for (const item of [null, ...items]) {
      const ms = block?.digTime?.(item?.type ?? null, false, true, !onGround, [...(item?.enchants ?? []), ...extra], effects);
      if (Number.isFinite(ms) && (!best || ms < best.ms)) best = { ms, item };
    }
    return best ? { seconds: best.ms / 1000, tool: best.item ? { name: best.item.name, slot: best.item.slot } : null } : null;
  };
}

const blockTypes = new WeakMap();



export function pocketMaterial(registry, name) {
  const block = registry?.blocksByName?.[name];
  if (!block || block.boundingBox !== "block" || FALLING.test(name) || NOT_FOR_POCKET.test(name)) return false;
  if ((block.states ?? []).some(state => state.name === "waterlogged")) return false;
  const ids = registry.blockCollisionShapes?.blocks?.[name], shapes = registry.blockCollisionShapes?.shapes;
  return ids !== undefined && !!shapes && (Array.isArray(ids) ? ids : [ids])
    .every(id => (shapes[id] ?? []).some(s => s[0] <= 0 && s[1] <= 0 && s[2] <= 0 && s[3] >= 1 && s[4] >= 1 && s[5] >= 1));
}



export function carriedPocket(bot) {
  const items = bot?.inventory?.items?.() ?? [], registry = bot?.registry;
  const bucket = items.some(item => item.name === "bucket"), materials = [];
  if (registry?.blocksByName) {
    if (!blockTypes.has(registry)) blockTypes.set(registry, prismarineBlock(registry));
    const Block = blockTypes.get(registry), digSeconds = carriedDigSeconds(bot);
    for (const name of new Set(items.map(item => item.name))) {
      if (!pocketMaterial(registry, name)) continue;
      const time = digSeconds(Block.fromStateId(registry.blocksByName[name].defaultState, 0), { onGround: true });
      if (Number.isFinite(time?.seconds)) materials.push({ name, seconds: +time.seconds.toFixed(3), tool: time.tool });
    }
  }
  return { bucket, materials: materials.sort((a, b) => a.seconds - b.seconds) };
}
