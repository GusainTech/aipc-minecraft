import { Vec3 } from "vec3";
import { compassDirection } from "./entity-observation.js";
import { doorwayAxis } from "../../action/player-app/passage.js";





export const NEARBY_OBJECTS_POLICY = Object.freeze({
  radius_blocks: 15, limit: 24, rescan_after_moving_blocks: 2,
  shelter_horizontal_blocks: 12, shelter_below_blocks: 3, shelter_above_blocks: 8, shelter_max_cells: 3000,
});
export const STATION_NAMES = Object.freeze(["crafting_table", "furnace", "blast_furnace", "smoker", "chest", "trapped_chest", "ender_chest",
  "barrel", "anvil", "chipped_anvil", "damaged_anvil", "enchanting_table", "brewing_stand"]);
const STATIONS = new Set(STATION_NAMES);
const DOOR = 1, GATE = 2, BED = 3, STATION = 4, WATER = 5;
const KIND_NAMES = { [DOOR]: "door", [GATE]: "fence_gate", [BED]: "bed", [STATION]: "station" };
const SIDES = ["ahead", "ahead_right", "right", "behind_right", "behind", "behind_left", "left", "ahead_left"];
const AXES = { north: "z", south: "z", east: "x", west: "x" };
const NEIGHBORS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const round = value => +value.toFixed(1);

function kindOfName(name) {
  if (/_door$/.test(name)) return DOOR;
  if (/_fence_gate$/.test(name)) return GATE;
  if (/_bed$/.test(name)) return BED;
  if (STATIONS.has(name) || /(?:^|_)shulker_box$/.test(name)) return STATION;
  return name === "water" ? WATER : 0;
}


function tables(registry) {
  const blocks = registry?.blocksArray || [];
  const size = Math.max(0, ...blocks.map(block => (block.maxStateId ?? -1) + 1));
  const kinds = new Uint8Array(size), open = new Uint8Array(size);
  for (const block of blocks) {
    if (!Number.isInteger(block.minStateId) || !Number.isInteger(block.maxStateId)) continue;
    const kind = kindOfName(block.name), empty = block.boundingBox === "empty" || block.name === "water" ? 1 : 0;
    kinds.fill(kind, block.minStateId, block.maxStateId + 1);
    open.fill(empty, block.minStateId, block.maxStateId + 1);
  }
  return { kinds, open };
}


export function sideOf(dx, dz, yaw) {
  const forward = -Math.sin(yaw) * dx - Math.cos(yaw) * dz, right = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
  const turn = (Math.atan2(right, forward) * 180 / Math.PI + 360 + 22.5) % 360;
  return SIDES[Math.floor(turn / 45)];
}

export class NearbyObjects {
  constructor(policy = NEARBY_OBJECTS_POLICY) {
    this.policy = policy;
    this.registry = null;
    this.reset();
  }
  reset() {
    this.cells = null; this.center = null; this.shelterCell = null; this.shelter = null;
  }

  invalidate(position = null) {
    if (!position || !this.center || new Vec3(position.x, position.y, position.z).distanceTo(this.center)
      <= this.policy.radius_blocks + this.policy.rescan_after_moving_blocks + this.policy.shelter_horizontal_blocks) this.reset();
  }
  collect(bot) {
    const feet = bot?.entity?.position, world = bot?.world;
    if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite) || typeof world?.getBlockStateId !== "function" || typeof bot.blockAt !== "function") return null;
    if (this.registry !== bot.registry) { this.registry = bot.registry; this.tables = tables(bot.registry); this.reset(); }
    const cell = feet.floored();
    if (!this.center || this.center.distanceTo(cell) >= this.policy.rescan_after_moving_blocks) this.scan(world, cell);
    if (!this.shelterCell || !this.shelterCell.equals(cell)) { this.shelter = this.enclosure(bot, cell); this.shelterCell = cell; }
    const yaw = Number.isFinite(bot.entity.yaw) ? bot.entity.yaw : 0, objects = [];
    let water = null, stale = false;
    for (const position of this.cells) {
      const block = bot.blockAt(position, false), kind = block ? this.tables.kinds[block.stateId] : 0;
      if (kind !== position.kind) { stale = true; continue; }
      const center = position.offset(.5, 0, .5), distance = center.distanceTo(feet);
      if (distance > this.policy.radius_blocks) continue;
      const where = { position: { x: position.x, y: position.y, z: position.z }, distance: round(distance),
        direction_from_you: compassDirection(center.x - feet.x, center.z - feet.z), side: sideOf(center.x - feet.x, center.z - feet.z, yaw) };
      if (kind === WATER) { if (!water || distance < water.distance) water = where; continue; }
      const properties = block.getProperties?.() || {};
      if (kind === BED && properties.part === "foot" || kind === DOOR && properties.half === "upper") continue;
      objects.push({ name: block.name, kind: KIND_NAMES[kind], ...where, ...details(bot, kind, properties, position, feet) });
    }
    if (stale) this.center = null;
    objects.sort((a, b) => a.distance - b.distance);
    return { radius_blocks: this.policy.radius_blocks, objects: objects.slice(0, this.policy.limit),
      omitted: Math.max(0, objects.length - this.policy.limit), nearest_water: water, shelter: this.shelter };
  }
  scan(world, origin) {
    const radius = this.policy.radius_blocks + this.policy.rescan_after_moving_blocks, cells = [], cell = origin.clone();
    let water = null;
    for (let dx = -radius; dx <= radius; dx++) for (let dy = -radius; dy <= radius; dy++) for (let dz = -radius; dz <= radius; dz++) {
      const squared = dx * dx + dy * dy + dz * dz;
      if (squared > radius * radius) continue;
      cell.set(origin.x + dx, origin.y + dy, origin.z + dz);
      const kind = this.tables.kinds[world.getBlockStateId(cell)];
      if (!kind) continue;

      if (kind === WATER) { if (!water || squared < water.squared) water = { squared, position: cell.clone() }; continue; }
      cells.push(Object.assign(cell.clone(), { kind }));
    }
    if (water) cells.push(Object.assign(water.position, { kind: WATER }));
    this.cells = cells; this.center = origin;
  }



  enclosure(bot, origin) {
    const { world } = bot, { open, kinds } = this.tables, policy = this.policy;
    const startKind = kinds[world.getBlockStateId(origin)];
    if (startKind === DOOR || startKind === GATE) return { inside: false, in_doorway: true, exits: [] };
    const seen = new Set(), queue = [origin], exits = new Map();
    const key = cell => `${cell.x},${cell.y},${cell.z}`;
    let escaped = false;
    seen.add(key(origin));
    while (queue.length) {
      const cell = queue.pop();
      for (const [dx, dy, dz] of NEIGHBORS) {
        const next = cell.offset(dx, dy, dz), id = key(next);
        if (seen.has(id)) continue;
        seen.add(id);
        const state = world.getBlockStateId(next), kind = kinds[state];
        if (kind === DOOR || kind === GATE) {
          const lower = kind === DOOR && bot.blockAt(next, false)?.getProperties?.().half === "upper" ? next.offset(0, -1, 0) : next;
          exits.set(key(lower), lower);
          continue;
        }
        if (state == null || !open[state]) continue;
        if (Math.max(Math.abs(next.x - origin.x), Math.abs(next.z - origin.z)) > policy.shelter_horizontal_blocks
          || next.y < origin.y - policy.shelter_below_blocks || next.y > origin.y + policy.shelter_above_blocks || seen.size > policy.shelter_max_cells) {
          escaped = true; queue.length = 0; break;
        }
        queue.push(next);
      }
    }
    return { inside: !escaped, exits: escaped ? [] : [...exits.values()].map(cell => ({ x: cell.x, y: cell.y, z: cell.z })) };
  }
}

function details(bot, kind, properties, position, feet) {
  if (kind === DOOR || kind === GATE) {


    const facingAxis = AXES[properties.facing] ?? null, wallAxis = doorwayAxis(cell => bot.blockAt(cell, false), position, kind === DOOR ? 2 : 1);
    const axis = wallAxis ?? facingAxis, center = axis === "x" ? position.x + .5 : position.z + .5, mine = axis === "x" ? feet.x : feet.z;



    const flag = properties.open === "true" || properties.open === true, sideways = kind === DOOR && !!wallAxis && !!facingAxis && wallAxis !== facingAxis;
    return { way_clear: sideways ? !flag : flag, facing: properties.facing ?? null,
      walk_through: axis === "x" ? "east_west" : axis === "z" ? "north_south" : null,
      ...(sideways ? { sideways: true } : {}),
      your_side: !axis ? null : Math.abs(mine - center) < .3 ? "in_doorway" : axis === "x" ? (mine > center ? "east" : "west") : (mine > center ? "south" : "north") };
  }
  if (kind === BED) {
    const occupied = properties.occupied === "true" || properties.occupied === true;
    const sleeper = occupied ? Object.values(bot.entities || {}).find(entity => entity?.type === "player" && entity.position
      && entity.position.distanceTo(position.offset(.5, 0, .5)) < 1.6) : null;
    return { occupied, occupant: occupied ? sleeper?.username ?? null : null };
  }
  return {};
}
