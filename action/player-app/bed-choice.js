import { Vec3 } from "vec3";








export const SLEEP_POLICY = Object.freeze({
  search_radius_blocks: 16, search_vertical_blocks: 6, max_bed_distance_blocks: 32,


  wide_search_radius_blocks: 48, wide_search_vertical_blocks: 12,

  night_start_tick: 12541, night_end_tick: 23458,

  night_wait_max_ticks: 1200,

  own_bed_radius_blocks: 4, own_bed_spots_tried: 3,

  beds_named: 6,
});
const NEIGHBORS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const HEAD_OFFSETS = { north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0] };
const BED = 1, OPEN = 2, DOORWAY = 3;
const round = value => +value.toFixed(1);
const xyz = cell => ({ x: cell.x, y: cell.y, z: cell.z });
export const bedLabel = bed => `${bed.name.replace(/_/g, " ")} at (${bed.position.x}, ${bed.position.y}, ${bed.position.z})`;

const tableCache = new WeakMap();
function cellTable(registry) {
  if (tableCache.has(registry)) return tableCache.get(registry);
  const blocks = registry?.blocksArray || [];
  const size = Math.max(0, ...blocks.map(block => (block.maxStateId ?? -1) + 1));
  const table = new Uint8Array(size);
  for (const block of blocks) {
    if (!Number.isInteger(block.minStateId) || !Number.isInteger(block.maxStateId)) continue;
    const kind = /_bed$/.test(block.name) ? BED : /_door$|_fence_gate$/.test(block.name) ? DOORWAY : block.boundingBox === "empty" ? OPEN : 0;
    table.fill(kind, block.minStateId, block.maxStateId + 1);
  }
  tableCache.set(registry, table);
  return table;
}



export function sleepTimeCheck(bot, policy = SLEEP_POLICY) {
  const time = bot?.time?.timeOfDay;
  if (!Number.isFinite(time)) return { ok: true, known: false };
  const night = time >= policy.night_start_tick && time <= policy.night_end_tick;
  const thunderstorm = !!bot.isRaining && Number(bot.thunderState) > 0;
  const ticks_until_night = night || thunderstorm ? 0 : time < policy.night_start_tick ? policy.night_start_tick - time : 24000 - time + policy.night_start_tick;
  return { ok: night || thunderstorm, known: true, time_of_day: time, night, thunderstorm, thunder_level: Number.isFinite(bot.thunderState) ? round(bot.thunderState) : null, ticks_until_night };
}



export function bedAt(bot, cell) {
  const block = bot.blockAt?.(new Vec3(cell.x, cell.y, cell.z), false);
  if (!block || !/_bed$/.test(block.name)) return null;
  const properties = block.getProperties?.() || {};
  const offset = HEAD_OFFSETS[properties.facing] ?? [0, 0, 0];
  const head = properties.part === "foot" ? block.position.offset(...offset) : block.position.clone();
  const foot = properties.part === "foot" ? block.position.clone() : block.position.offset(-offset[0], -offset[1], -offset[2]);
  const headBlock = head.equals(block.position) ? block : bot.blockAt(head, false);
  const headProperties = /_bed$/.test(headBlock?.name || "") ? headBlock.getProperties?.() || {} : properties;
  const flagged = headProperties.occupied === "true" || headProperties.occupied === true || properties.occupied === "true" || properties.occupied === true;



  const inThisBed = entity => { const cell = sleepingCell(bot, entity); return !!cell && cell.x === head.x && cell.y === head.y && cell.z === head.z; };
  const onIt = entity => !!entity.position && Math.min(entity.position.distanceTo(head.offset(.5, 0, .5)), entity.position.distanceTo(foot.offset(.5, 0, .5))) < 1.6;
  const lying = kind => Object.values(bot.entities || {}).find(entity => entity && entity !== bot.entity && kind(entity) && (inThisBed(entity) || flagged && onIt(entity)));
  const sleeper = lying(entity => entity.type === "player");

  const villager = sleeper ? null : lying(entity => entity.name === "villager");
  return { name: block.name, position: xyz(head), foot: xyz(foot), occupied: flagged || !!sleeper || !!villager, occupant: sleeper?.username ?? null,
    occupant_kind: sleeper ? "player" : villager ? "villager" : null };
}

function sleepingCell(bot, entity) {
  const index = bot.registry?.entitiesByName?.[entity.name || entity.type]?.metadataKeys?.indexOf("sleeping_pos");
  const value = index >= 0 ? entity.metadata?.[index] : undefined;
  return value && Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z) ? value : null;
}






export function bedsAround(bot, policy = SLEEP_POLICY, { wide = false } = {}) {
  const feet = bot?.entity?.position, world = bot?.world;
  if (!feet || typeof world?.getBlockStateId !== "function") return null;
  const table = cellTable(bot.registry), origin = feet.floored();
  const R = wide ? policy.wide_search_radius_blocks : policy.search_radius_blocks;
  const V = wide ? policy.wide_search_vertical_blocks : policy.search_vertical_blocks;
  const kindAt = cell => table[world.getBlockStateId(cell)] ?? 0;
  const inBox = cell => Math.abs(cell.x - origin.x) <= R && Math.abs(cell.z - origin.z) <= R && Math.abs(cell.y - origin.y) <= V;
  const beds = new Map(), cell = new Vec3(0, 0, 0);
  for (let dx = -R; dx <= R; dx++) for (let dy = -V; dy <= V; dy++) for (let dz = -R; dz <= R; dz++) {
    cell.set(origin.x + dx, origin.y + dy, origin.z + dz);
    if (kindAt(cell) !== BED) continue;
    const bed = bedAt(bot, cell);
    if (!bed) continue;
    const id = `${bed.position.x},${bed.position.y},${bed.position.z}`;
    if (!beds.has(id)) beds.set(id, { ...bed, distance: round(new Vec3(bed.position.x + .5, bed.position.y, bed.position.z + .5).distanceTo(feet)), path_blocks: null, route: "unknown", same_space: false });
  }
  if (!beds.size) return [];
  if (wide) return [...beds.values()].sort(bedOrder);
  const bedOf = position => {
    for (const bed of beds.values()) if ([bed.position, bed.foot].some(part => part.x === position.x && part.y === position.y && part.z === position.z)) return bed;
    return null;
  };
  const flood = throughDoors => {
    const reached = new Map(), key = c => `${c.x},${c.y},${c.z}`, seen = new Set([key(origin)]);
    let frontier = [origin];
    for (let steps = 0; frontier.length; steps++) {
      const next = [];
      for (const here of frontier) for (const [dx, dy, dz] of NEIGHBORS) {
        const to = here.offset(dx, dy, dz), id = key(to);
        if (seen.has(id) || !inBox(to)) continue;
        seen.add(id);
        const kind = kindAt(to);
        if (kind === BED) { const bed = bedOf(to); if (bed && !reached.has(bed)) reached.set(bed, steps + 1); continue; }
        if (kind === OPEN || (throughDoors && kind === DOORWAY)) next.push(to);
      }
      frontier = next;
    }
    return reached;
  };
  for (const [bed, steps] of flood(false)) Object.assign(bed, { path_blocks: steps, route: "walk", same_space: true });
  for (const [bed, steps] of flood(true)) if (!bed.same_space) Object.assign(bed, { path_blocks: steps, route: "walk" });
  return [...beds.values()].sort(bedOrder);
}

function bedOrder(a, b) {
  if (a.same_space !== b.same_space) return a.same_space ? -1 : 1;
  if ((a.route === "walk") !== (b.route === "walk")) return a.route === "walk" ? -1 : 1;
  return (a.path_blocks ?? a.distance) - (b.path_blocks ?? b.distance) || a.distance - b.distance;
}





export function chooseBed({ requested = null, requestedBed = null, requestedName = null, beds = [] }) {
  const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z;
  if (requested && requestedBed && !requestedBed.occupied) return { bed: requestedBed, why: "requested" };
  const free = (beds || []).filter(bed => !bed.occupied && !(requestedBed && same(bed.position, requestedBed.position)));
  const why = !requested ? "nearest" : requestedBed ? "requested_occupied" : "requested_missing";
  if (free.length) return { bed: free[0], why, requested: requestedBed ?? (requested ? { position: requested, name: requestedName } : null) };
  return { bed: null, why: (beds || []).length ? "all_taken" : "no_beds", requested: requestedBed ?? (requested ? { position: requested, name: requestedName } : null), beds: beds || [] };
}

const takenBy = bed => bed.occupant ? `was taken by ${bed.occupant}` : "was already taken";
const list = parts => parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
const at = position => `(${position.x}, ${position.y}, ${position.z})`;



const OPEN_FOR_BED = new Set(["air", "cave_air", "short_grass", "grass", "fern", "dead_bush"]);


const NOT_UNDER_BED = /farmland|ice$|_leaves$|_bed$|chest|barrel|shulker_box|furnace|smoker|crafting_table|anvil|hopper|magma_block|slime_block|honey_block|tnt|spawner/;





export function ownBedSpots(bot, policy = SLEEP_POLICY) {
  const feet = bot?.entity?.position;
  if (!feet || typeof bot.blockAt !== "function") return [];
  const origin = feet.floored(), R = policy.own_bed_radius_blocks, spots = [];
  const block = cell => bot.blockAt(cell, false);
  const fits = cell => {
    const below = block(cell.offset(0, -1, 0));
    return OPEN_FOR_BED.has(block(cell)?.name) && below?.boundingBox === "block" && !NOT_UNDER_BED.test(below.name)
      && block(cell.offset(0, 1, 0))?.boundingBox === "empty";
  };

  const body = cell => cell.x < feet.x + .3 && cell.x + 1 > feet.x - .3 && cell.z < feet.z + .3 && cell.z + 1 > feet.z - .3
    && cell.y < feet.y + 1.8 && cell.y + 1 > feet.y;
  for (let dx = -R; dx <= R; dx++) for (const dy of [0, -1, 1]) for (let dz = -R; dz <= R; dz++) {
    const foot = origin.offset(dx, dy, dz);
    if (body(foot) || !fits(foot)) continue;
    for (const [facing, [hx, , hz]] of Object.entries(HEAD_OFFSETS)) {
      const head = foot.offset(hx, 0, hz);
      if (body(head) || !fits(head)) continue;
      const distance = new Vec3((foot.x + head.x) / 2 + .5, foot.y, (foot.z + head.z) / 2 + .5).distanceTo(feet);
      spots.push({ foot: xyz(foot), head: xyz(head), facing, distance: round(distance), level: dy === 0 });
    }
  }
  return spots.sort((a, b) => (b.level - a.level) || a.distance - b.distance);
}



export function choiceSentence(choice, beds = [], { lay = true } = {}, policy = SLEEP_POLICY) {
  const { bed, why, requested } = choice;
  if (why === "requested") return null;
  if (why === "own_bed") return `${choice.own_because === "all_taken" ? `Every bed within ${policy.wide_search_radius_blocks} blocks was taken`
    : `I found no bed within ${policy.wide_search_radius_blocks} blocks`}, so I put down my ${bedLabel(bed)} and ${lay ? "lay down in it; I'll pick it up again when I get up" : "went for it"}.`;
  if (why === "villager_bed") return `Every bed within ${policy.wide_search_radius_blocks} blocks was taken and I carry no bed, so I woke the villager in the ${bedLabel(bed)} and ${lay ? "lay down there" : "went for it"}.`;
  const verb = lay ? "lay down in" : "went for";
  const others = (beds || []).filter(other => !requested?.position || at(other.position) !== at(requested.position));
  const which = others.length === 1 ? `the other bed, the ${bedLabel(bed)}` : `the nearest free bed, the ${bedLabel(bed)}`;
  if (why === "requested_occupied") return `The bed you picked, the ${bedLabel(requested)}, ${takenBy(requested)}, so I ${verb} ${which}.`;
  if (why === "requested_missing") return `There's no bed at ${at(requested.position)} anymore${requested.name ? ` (I see ${requested.name.replace(/_/g, " ")} there)` : ""}, so I ${verb} ${which}.`;
  return `I ${verb} the nearest free bed, the ${bedLabel(bed)}, ${bed.distance} blocks away.`;
}




export function noBedSentence(choice, policy = SLEEP_POLICY, { radius = policy.search_radius_blocks, carried = null } = {}) {
  const { why, requested, beds } = choice;
  const asked = requested?.position && !beds.some(bed => bed.position.x === requested.position.x && bed.position.y === requested.position.y && bed.position.z === requested.position.z)
    ? (requested.occupied ? `The bed you picked, the ${bedLabel(requested)}, ${takenBy(requested)}. ` : `There's no bed at ${at(requested.position)} anymore. `) : "";
  const tail = carried === false ? ", and I carry no bed to put down" : carried === "no_spot" ? ", and I found no open spot beside me to put my bed down" : "";
  if (why === "no_beds") return `${asked}I can't sleep: I don't see any bed within ${radius} blocks of me${tail}.`;
  const named = beds.slice(0, policy.beds_named), more = beds.length - named.length;
  const who = bed => bed.occupant ? `${bed.occupant} is in it` : bed.occupant_kind === "villager" ? "a villager is in it" : "occupied";
  return `${asked}I can't sleep: every bed I can see within ${radius} blocks is taken: ${list([...named.map(bed => `the ${bedLabel(bed)} (${who(bed)})`), ...(more ? [`${more} more`] : [])])}${tail}.`;
}
