import { Vec3 } from "vec3";
import pathfinderPackage from "mineflayer-pathfinder";
import { SURFACE_POLICY, MOVEMENT_POLICY } from "../gameplay-policy.js";
import { LIQUID, breakObstacle } from "./dig-rules.js";

const { goals } = pathfinderPackage;
const harmful = block => !!block && (MOVEMENT_POLICY.harmful_blocks.includes(block.name)
  || (MOVEMENT_POLICY.conditional_harmful_blocks.includes(block.name) && block.getProperties?.().lit !== false));
const fullFloor = block => block?.boundingBox === "block" && (!block.shapes || block.shapes.some(shape => shape.every((n, i) => n === (i < 3 ? 0 : 1))));































const NOT_GROUND = /(_leaves|_log|_wood|_stem|_hyphae|^vine|^cave_vines|^cave_vines_plant|^bamboo|^mangrove_roots|^cocoa|^bee_nest|^snow)$/;
export const isGround = block => !!block && (LIQUID.test(block.name) || (block.boundingBox === "block" && !NOT_GROUND.test(block.name)));




export function columnTops(blockAt, { minY, maxY }) {
  const tops = new Map();
  return (x, z) => {
    const key = `${x},${z}`;
    if (tops.has(key)) return tops.get(key);
    let top = null;
    for (let y = maxY; y >= minY; y--) {
      const block = blockAt(new Vec3(x, y, z));
      if (!block) { top = undefined; break; } // unloaded
      if (isGround(block)) { top = y; break; }
    }
    tops.set(key, top);
    return top;
  };
}



export function surfaceTarget(topOf, feet, policy = SURFACE_POLICY) {
  const own = topOf(feet.x, feet.z);
  if (own === undefined) return null;
  if (own != null && own >= feet.y) return { height: own + 1, kind: "cave" };
  let rim = -Infinity;
  for (let dx = -policy.ring_blocks; dx <= policy.ring_blocks; dx++) for (let dz = -policy.ring_blocks; dz <= policy.ring_blocks; dz++) {
    const top = topOf(feet.x + dx, feet.z + dz);
    if (top != null) rim = Math.max(rim, top + 1);
  }
  return rim - feet.y >= policy.pit_blocks ? { height: rim, kind: "pit" } : { height: feet.y, kind: "surface" };
}


export class GoalSurface extends goals.Goal {
  constructor(topOf, height, feet) {
    super();
    Object.assign(this, { topOf, height });

    this.x = feet.x + 0.5; this.y = height; this.z = feet.z + 0.5;
  }
  heuristic(node) { return Math.max(0, this.height - node.y); }
  isEnd(node) {
    if (node.y < this.height) return false;
    const top = this.topOf(node.x, node.z);
    return top === null || (top !== undefined && top < node.y);
  }
}



export const shaftCost = (a, b = a, half = (SURFACE_POLICY.shaft_blocks - 1) / 2) => {
  const [x0, x1, z0, z1] = [Math.min(a.x, b.x) - half, Math.max(a.x, b.x) + half, Math.min(a.z, b.z) - half, Math.max(a.z, b.z) + half];
  return block => block?.position && (block.position.x < x0 || block.position.x > x1 || block.position.z < z0 || block.position.z > z1) ? 100 : 0;
};




export function stepWall(blockAt, feet, radius = SURFACE_POLICY.wall_search_blocks) {
  const solid = (x, y, z) => { const block = blockAt(new Vec3(x, y, z)); return isGround(block) && !LIQUID.test(block.name); };
  const open = (x, y, z) => blockAt(new Vec3(x, y, z))?.boundingBox === "empty";

  const offsets = [];
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) if (dx * dx + dz * dz <= radius * radius) offsets.push([dx, dz]);
  offsets.sort((a, b) => a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2);
  for (const [dx, dz] of offsets) {
    const x = feet.x + dx, z = feet.z + dz;
    if (!open(x, feet.y, z) || !open(x, feet.y + 1, z) || !solid(x, feet.y - 1, z)) continue;
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([sx, sz]) => solid(x + sx, feet.y, z + sz) && solid(x + sx, feet.y + 1, z + sz))) return new Vec3(x, feet.y, z);
  }
  return null;
}








export function climbStep(blockAt, feet, rules) {
  const above = blockAt(new Vec3(feet.x, feet.y + 2, feet.z));
  if (!above) return { reason: "unloaded", y: feet.y + 2 };
  if (above.boundingBox === "empty" && !LIQUID.test(above.name)) return { jump: true };
  return breakObstacle(blockAt, above, rules) ?? { dig: above };
}







export function ledgeBeside(blockAt, feet, { own = () => false, occupied = () => false } = {}) {
  const at = (x, y, z) => blockAt(new Vec3(x, y, z));
  const stand = (x, y, z) => {
    const floor = at(x, y - 1, z), body = at(x, y, z), head = at(x, y + 1, z);
    return fullFloor(floor) && !!body && !!head && !harmful(floor) && !own(floor.position) && !occupied(new Vec3(x, y, z))
      && body.boundingBox === "empty" && head.boundingBox === "empty" && !harmful(body) && !harmful(head) && !LIQUID.test(body.name) && !LIQUID.test(head.name);
  };
  let best = null;
  for (const dy of [0, 1]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const x = feet.x + dx, y = feet.y + dy, z = feet.z + dz;

    if (!stand(x, y, z) || (dy && at(feet.x, feet.y + 2, feet.z)?.boundingBox !== "empty")) continue;
    let ground = 0;
    for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) if (stand(x + ox, y, z + oz)) ground++;
    if (!best || dy < best.dy || dy === best.dy && ground > best.ground) best = { position: new Vec3(x, y, z), ground, dy };
  }
  return best?.position ?? null;
}



export const STACK_DROP = Object.freeze({ grass_block: "dirt", dirt: "dirt", coarse_dirt: "coarse_dirt", podzol: "dirt", mycelium: "dirt",
  rooted_dirt: "rooted_dirt", moss_block: "moss_block", stone: "cobblestone", cobblestone: "cobblestone", deepslate: "cobbled_deepslate",
  cobbled_deepslate: "cobbled_deepslate", andesite: "andesite", diorite: "diorite", granite: "granite", tuff: "tuff", calcite: "calcite",
  netherrack: "netherrack", blackstone: "blackstone", end_stone: "end_stone", sandstone: "sandstone", red_sandstone: "red_sandstone",
  terracotta: "terracotta", soul_soil: "soul_soil" });
const wet = block => !!block && LIQUID.test(block.name);


export function dryAround(blockAt, cell) {
  for (let dy = -1; dy <= 1; dy++) for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]])
    { const block = blockAt(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz)); if (!block || wet(block) || harmful(block)) return false; }
  return true;
}












export function gatherCells(blockAt, climb, level, { radius, rules, harvest = () => true, keep = [] }) {
  const at = (x, y, z) => blockAt(new Vec3(x, y, z)), kept = new Set(keep.map(p => `${p.x},${p.z}`)), found = [];
  const open = block => !!block && block.boundingBox === "empty" && !LIQUID.test(block.name);
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) {
    const x = climb.x + dx, z = climb.z + dz;
    if ((!dx && !dz) || dx * dx + dz * dz > radius * radius || kept.has(`${x},${z}`)) continue;
    for (let y = level + 1; y >= level - 1; y--) {
      const block = at(x, y, z), drop = block && STACK_DROP[block.name];
      if (!drop || block.boundingBox !== "block" || rules.canFall(block) || !harvest(block)) continue;
      const above = at(x, y + 1, z), below = at(x, y - 1, z);
      if (!fullFloor(below) || wet(below) || harmful(below) || rules.canFall(below)) continue;

      const floor = y === level - 1;
      if (floor ? !open(above) : ![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([sx, sz]) => open(at(x + sx, y, z + sz)))) continue;
      if (rules.breakKind(block) !== "natural" || breakObstacle(blockAt, block, rules) || wet(below) || !dryAround(blockAt, block.position)) continue;
      found.push({ position: new Vec3(x, y, z), name: block.name, drop, floor, distance: Math.hypot(dx, dz) });
    }
  }
  return found.sort((a, b) => a.distance - b.distance || b.position.y - a.position.y);
}





export function gatherStands(blockAt, cell, from, { avoid = () => false } = {}) {
  const at = (x, y, z) => blockAt(new Vec3(x, y, z));
  const open = block => !!block && block.boundingBox === "empty" && !LIQUID.test(block.name);
  const found = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [-1, 0, 1, 2]) {
    const x = cell.x + dx, y = cell.y + dy, z = cell.z + dz, floor = at(x, y - 1, z);
    if (!fullFloor(floor) || wet(floor) || harmful(floor) || avoid(floor.position) || !open(at(x, y, z)) || !open(at(x, y + 1, z))) continue;
    if (!dryAround(blockAt, new Vec3(x, y, z))) continue;
    const distance = Math.hypot(x - from.x, y - from.y, z - from.z);
    found.push({ position: new Vec3(x, y, z), distance });
  }
  return found.sort((a, b) => a.distance - b.distance).map(candidate => candidate.position);
}
export const gatherStand = (...args) => gatherStands(...args)[0] ?? null;




export function shaftObstacle(blockAt, feet, height, rules) {
  for (let y = feet.y + 2; y < height + 2; y++) {
    const block = blockAt(new Vec3(feet.x, y, feet.z));
    if (!block) return { reason: "unloaded", y };
    if (block.boundingBox === "empty" && !LIQUID.test(block.name)) continue;
    const obstacle = breakObstacle(blockAt, block, rules);
    if (obstacle) return obstacle;
  }
  return null;
}
