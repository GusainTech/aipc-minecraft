import { createRequire } from "node:module";
import { Vec3 } from "vec3";
import { DoorAwareMovements } from "./door-movements.js";
import { isNaturalTerrain } from "./blueprint.js";
import { MOVEMENT_POLICY } from "../gameplay-policy.js";

const require = createRequire(import.meta.url);
const Move = require("mineflayer-pathfinder/lib/move.js");



















const KEEP = /(_ore|^obsidian|^crying_obsidian|^bedrock|^ancient_debris|ice|^magma_block|^spawner|^trial_spawner|^vault|^budding_amethyst|^reinforced_deepslate|^end_portal_frame)$/;
const NATURAL = /^(?!stripped_).+_(log|stem)$|^(mangrove_roots|muddy_mangrove_roots|mushroom_stem|brown_mushroom_block|red_mushroom_block|nether_wart_block|warped_wart_block|shroomlight|snow|moss_carpet|pale_moss_carpet|sculk|sculk_vein)$/;
const LEAVES = /_leaves$/;

export const FALLING = /^(sand|red_sand|suspicious_sand|gravel|suspicious_gravel|dragon_egg)$|_concrete_powder$|anvil$/;


const BASE = /(_bed|^chest|^trapped_chest|^barrel|^furnace|^blast_furnace|^smoker|^crafting_table|anvil|^enchanting_table|^brewing_stand|^lectern|^ender_chest|shulker_box|^cartography_table|^smithing_table|^loom|^stonecutter|^grindstone|^fletching_table|^composter|^jukebox)$/;



export const CLIMBABLE_BLOCKS = Object.freeze(["ladder", "vine"]);

const CUSHION = { slime_block: 0, hay_block: 0.2, honey_block: 0.2 };
const cushion = name => CUSHION[name] ?? (/_bed$/.test(name || "") ? 0.5 : 1);
const cellKey = p => `${p.x},${p.y},${p.z}`;

export function breakKind(block, { placedBy = () => null, ownBuild = () => false, mayBreak = new Set(), nearBase = () => false } = {}) {
  if (!block?.name || !block.position) return "keep";
  if (block.name === "bedrock") return "keep";
  if (mayBreak.has(cellKey(block.position))) return "natural";
  if (KEEP.test(block.name)) return "keep";
  const placer = placedBy(block.position);
  if (placer === "self") return ownBuild(block.position) ? "protected" : "natural";
  if (placer === "player") return "protected";
  if (LEAVES.test(block.name)) return block.getProperties?.().persistent === true ? "protected" : "natural";
  if (!isNaturalTerrain(block.name) && !NATURAL.test(block.name)) return "protected";
  return nearBase(block.position) ? "protected" : "natural";
}







const OWN_TOOL = /^(furnace|blast_furnace|smoker|crafting_table)$/;

export function baseGuard(bot, placedBy = () => null, ownBuild = () => false) {
  const ids = Object.values(bot.registry?.blocksByName || {}).filter(block => BASE.test(block.name)).map(block => block.id);
  let anchors = [];
  try { anchors = ids.length && typeof bot.findBlocks === "function" ? bot.findBlocks({ matching: ids, maxDistance: MOVEMENT_POLICY.base_search_blocks, count: 128 }) : []; }
  catch { anchors = []; }
  const built = anchor => {
    const r = MOVEMENT_POLICY.own_tool_built_blocks;
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      const block = bot.blockAt?.(new Vec3(anchor.x + dx, anchor.y + dy, anchor.z + dz));
      if (block?.boundingBox === "block" && !isNaturalTerrain(block.name) && !NATURAL.test(block.name) && !LEAVES.test(block.name)
        && !BASE.test(block.name) && (placedBy(block.position) !== "self" || ownBuild(block.position))) return true;
    }
    return false;
  };
  anchors = anchors.filter(anchor => !(placedBy(anchor) === "self" && OWN_TOOL.test(bot.blockAt?.(anchor)?.name || "") && !built(anchor)));
  const reach = MOVEMENT_POLICY.base_guard_blocks;
  const near = p => anchors.some(a => Math.abs(a.x - p.x) <= reach && Math.abs(a.y - p.y) <= reach && Math.abs(a.z - p.z) <= reach);
  return { anchors, near };
}








export class RouteMovements extends DoorAwareMovements {
  constructor(bot, { dig = "none", placedBy = () => null, ownBuild = () => false, mayBreak = [], nearBase = () => false } = {}) {
    super(bot);
    this.dig = dig;
    this.canDig = dig !== "none";
    this.rules = { placedBy, ownBuild, mayBreak: new Set(mayBreak.map(cellKey)), nearBase };
    this.kinds = new Map();
    for (const name of CLIMBABLE_BLOCKS) if (bot.registry?.blocksByName?.[name]) this.climbables.add(bot.registry.blocksByName[name].id);


    if (bot.registry?.blocksByName?.bubble_column) this.liquids.add(bot.registry.blocksByName.bubble_column.id);

    for (const block of Object.values(bot.registry?.blocksByName || {})) if (FALLING.test(block.name)) this.gravityBlocks.add(block.id);
  }
  breakKind(block) {
    if (!block?.position) return "keep";
    const key = `${cellKey(block.position)}:${block.type}`;
    let kind = this.kinds.get(key);
    if (!kind) { kind = breakKind(block, this.rules); this.kinds.set(key, kind); }
    return kind;
  }
  ownBuilt(block) {
    return !!block?.position && this.rules.placedBy(block.position) === "self" && this.rules.ownBuild(block.position) === true;
  }
  safeToBreak(block) {
    if (this.dig === "none") return false;
    const kind = this.breakKind(block);
    if (kind !== "natural" && !(kind === "protected" && (this.dig === "probe" || this.ownBuilt(block)))) return false;
    return super.safeToBreak(block);
  }
  safeOrBreak(block, toBreak) {
    const cost = super.safeOrBreak(block, toBreak);
    if (cost >= 100 || block.safe) return cost;

    if (this.ownBuilt(block)) return cost + MOVEMENT_POLICY.own_build_break_cost;


    return this.dig === "probe" && this.breakKind(block) === "protected" ? cost + 20 : cost;
  }



  fallBlocks(x, z, fromY, landY) {
    for (let y = landY; y < fromY; y++) if (this.getBlock({ x, y, z }, 0, 0, 0).climbable) return y - landY;
    return fromY - landY;
  }
  fallDamage(blocks, support) {
    return Math.max(0, Math.ceil((blocks - MOVEMENT_POLICY.safe_fall_blocks) * cushion(support?.name)));
  }

  landing(node, dir) {
    const x = node.x + dir.x, z = node.z + dir.z;
    let block = this.getBlock(node, dir.x, -2, dir.z);
    while (block.position && block.position.y > this.bot.game.minY) {
      if (block.liquid && block.safe) {

        const blocks = node.y - block.position.y;
        if (!this.infiniteLiquidDropdownDistance && blocks > this.maxDropDown) return null;
        return { x, y: block.position.y, z, blocks, damage: 0, water: true };
      }
      if (!block.climbable && block.physical) {
        const y = block.position.y + 1, blocks = this.fallBlocks(x, z, node.y, y);
        if (blocks > this.maxDropDown) return null;
        return { x, y, z, blocks, damage: this.fallDamage(blocks, block), water: false };
      }
      if (!block.safe) return null;
      block = this.getBlock(block.position, 0, -1, 0);
    }
    return null;
  }

  getLandingBlock(node, dir) {
    const land = this.landing(node, dir);
    return land ? this.getBlock({ x: land.x, y: land.y, z: land.z }, 0, 0, 0) : null;
  }
  fallMove(land, node, cost, toBreak) {
    cost += land.damage * MOVEMENT_POLICY.fall_cost_per_hp + this.getNumEntitiesAt(land, 0, 0, 0) * this.entityCost;
    const move = new Move(land.x, land.y, land.z, node.remainingBlocks, cost, toBreak, []);
    if (node.y - land.y > 1) move.fall = { blocks: land.blocks, drop: node.y - land.y, damage: land.damage, into_water: land.water };
    return move;
  }
  getMoveDropDown(node, dir, neighbors) {
    const land = this.landing(node, dir);
    if (!land) return;
    const toBreak = [];
    let cost = 1;
    for (const dy of [1, 0, -1]) {
      cost += this.safeOrBreak(this.getBlock(node, dir.x, dy, dir.z), toBreak);
      if (cost > 100) return;
    }
    if (this.getBlock(node, dir.x, 0, dir.z).liquid) return; // never step down under water
    neighbors.push(this.fallMove(land, node, cost, toBreak));
  }
  getMoveDown(node, neighbors) {
    const land = this.landing(node, { x: 0, z: 0 });
    if (!land) return;
    const toBreak = [];
    const cost = 1 + this.safeOrBreak(this.getBlock(node, 0, -1, 0), toBreak);
    if (cost > 100) return;
    if (this.getBlock(node, 0, 0, 0).liquid) return; // water has its own moves
    neighbors.push(this.fallMove(land, node, cost, toBreak));
  }


  getNeighbors(node) {
    const neighbors = super.getNeighbors(node);
    const feet = this.getBlock(node, 0, 0, 0);
    if (feet.name !== "vine" || ["north", "south", "east", "west"].some(side => feet.getProperties?.()[side] === true)) return neighbors;
    return neighbors.filter(next => !(next.x === node.x && next.z === node.z && next.y > node.y && !next.toPlace?.length));
  }


  getWaterMoves(node, neighbors) {
    const start = neighbors.length;
    super.getWaterMoves(node, neighbors);
    const drag = cell => { const block = this.getBlock(cell, 0, 0, 0); return block.name === "bubble_column" ? block.getProperties?.().drag === true : null; };
    const here = drag(node);
    for (let i = neighbors.length - 1; i >= start; i--) {
      const next = neighbors[i];
      if (next.x !== node.x || next.z !== node.z) continue;
      const there = drag(next);
      if (next.y > node.y && (here === true || there === true)) neighbors.splice(i, 1);
      else if (next.y < node.y && (here === false || there === false)) neighbors.splice(i, 1);
    }
  }
}


export function protectionReason(block, { placedBy = () => null, ownBuild = () => false, nearBase = () => false } = {}) {
  if (placedBy(block.position) === "player") return "placed_by_player";
  if (placedBy(block.position) === "self" && ownBuild(block.position)) return "built_by_me";
  if (LEAVES.test(block.name || "")) return "placed_leaves";
  if (!isNaturalTerrain(block.name) && !NATURAL.test(block.name || "")) return "made_block";
  return nearBase(block.position) ? "near_base" : "placed_by_player";
}







export async function probeRoute(bot, goal, makeMovements, { canPlace, canProbeBreak, maxDrop, thinkMs = MOVEMENT_POLICY.probe_think_ms,
  totalMs = MOVEMENT_POLICY.probe_total_ms, yieldTurn = () => new Promise(resolve => setImmediate(resolve)) } = {}) {
  const deadline = Date.now() + totalMs, unlimited = 4096;
  const relaxations = [
    ...(maxDrop < unlimited ? [{ name: "max_drop", apply: m => { m.maxDropDown = unlimited; m.infiniteLiquidDropdownDistance = true; } }] : []),
    ...(canPlace ? [{ name: "allow_place", apply: m => { m.allow1by1towers = true; m.scafoldingBlocks = [...m.defaultScaffolding]; } }] : []),
    ...(canProbeBreak ? [{ name: "may_break", apply: m => { m.dig = "probe"; m.canDig = true; } }] : []),
  ];
  const search = async (apply, limit) => {
    const movements = makeMovements();
    apply?.(movements);
    const started = Date.now();
    let result = null;
    for (const step of bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { optimizePath: false, timeout: limit, tickTimeout: 40 })) {
      result = step.result;
      if (result.status !== "partial" || Date.now() - started > limit) break;
      await yieldTurn();
    }
    return { result, movements };
  };
  const summarize = (name, { result, movements }) => {
    if (!result || result.status === "partial" || result.status === "timeout") return { relaxation: name, found: null };
    if (result.status !== "success") return { relaxation: name, found: false };
    const falls = result.path.filter(node => node.fall), breaks = result.path.flatMap(node => node.toBreak || []);
    const protectedBlocks = breaks.map(p => bot.blockAt(p)).filter(block => block && movements.breakKind(block) === "protected")
      .map(block => ({ block, reason: protectionReason(block, movements.rules) }));
    const longest = falls.reduce((best, node) => !best || node.fall.blocks > best.blocks ? node.fall : best, null);
    return { relaxation: name, found: true, blocks: result.path.length,
      ...(longest ? { longest_fall: longest, fall_damage: falls.reduce((sum, node) => sum + node.fall.damage, 0) } : {}),
      placed: result.path.reduce((sum, node) => sum + (node.toPlace?.length || 0), 0),
      ...(protectedBlocks.length ? { protected: protectedBlocks } : {}) };
  };
  const probes = [];
  for (const relaxation of relaxations) {
    const left = deadline - Date.now();
    if (left < 100) { probes.push({ relaxation: relaxation.name, found: null }); continue; }
    probes.push(summarize(relaxation.name, await search(relaxation.apply, Math.min(thinkMs, left))));
  }
  if (relaxations.length > 1 && probes.every(probe => probe.found === false) && deadline - Date.now() >= 100)
    probes.push(summarize("all", await search(m => relaxations.forEach(r => r.apply(m)), Math.min(thinkMs, deadline - Date.now()))));
  let nearest = null;
  if (deadline - Date.now() >= 100) {
    const { result } = await search(null, Math.min(thinkMs, deadline - Date.now()));
    const end = result?.path?.at(-1);
    if (end) nearest = { position: { x: end.x, y: end.y, z: end.z }, goal_cost: Number.isFinite(goal.heuristic?.(end)) ? +goal.heuristic(end).toFixed(1) : null };
  }
  return { probes, nearest };
}







const EDGE_OVERLAP = 0.25;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export function waterEdgePoint(bot, from, to) {
  if (from.x !== to.x || from.z !== to.z || from.y === to.y || to.toBreak?.length || to.toPlace?.length) return null;
  const at = (dx, dy, dz) => bot.blockAt(new Vec3(to.x + dx, to.y + dy, to.z + dz));
  if (!/^(water|bubble_column)$/.test(at(0, 0, 0)?.name || "") || !/^(water|bubble_column)$/.test(at(0, 1, 0)?.name || "")) return null;
  const half = (bot.entity?.width || 0.6) / 2;
  for (const [dx, dz] of SIDES) {
    const feet = at(dx, 0, dz), eyes = at(dx, 1, dz);
    if (!feet || !eyes || feet.boundingBox !== "empty" || eyes.boundingBox !== "empty" || /water|lava|bubble/.test(feet.name + eyes.name)) continue;
    const offset = 0.5 + half - EDGE_OVERLAP;
    return { x: to.x + 0.5 + dx * offset, z: to.z + 0.5 + dz * offset };
  }
  return null;
}
export function installWaterEdgeCorrection(bot) {
  if (typeof bot.prependListener !== "function") return () => {};
  const correct = result => {
    const path = result?.path || [];
    let from = bot.entity?.position && { x: Math.floor(bot.entity.position.x), y: Math.floor(bot.entity.position.y), z: Math.floor(bot.entity.position.z) };
    for (const point of path) {
      const cell = { x: Math.floor(point.x), y: Math.floor(point.y), z: Math.floor(point.z), toBreak: point.toBreak, toPlace: point.toPlace };
      const edge = from && waterEdgePoint(bot, from, cell);
      if (edge) { point.x = edge.x; point.z = edge.z; }
      from = cell;
    }
  };
  bot.prependListener("path_update", correct);
  return () => bot.removeListener("path_update", correct);
}
















const EDGE_RUN_SPEED = 0.05;




export function dropsAway(bot, column, level, side) {
  const at = y => bot.blockAt(new Vec3(column.x + side[0], y, column.z + side[1]));
  const open = block => !!block && block.boundingBox === "empty" && !/water|ladder|vine|bubble/.test(block.name);
  if (!open(at(level)) || !open(at(level + 1))) return false;
  for (let y = level - 1; y >= level - 1 - MOVEMENT_POLICY.safe_fall_blocks; y--) if (!open(at(y))) return false;
  return true;
}



function landingLevel(bot, column, from) {
  const cell = y => bot.blockAt(new Vec3(column.x, y, column.z));
  for (let level = Math.floor(from + 0.01); level >= Math.floor(from) - 2 - MOVEMENT_POLICY.safe_fall_blocks; level--) {
    const feet = cell(level), below = cell(level - 1);
    if (!feet || !below || /ladder|vine|water|bubble|lava/.test(`${feet.name}|${below.name}`)) return null;
    if (below.boundingBox !== "empty") return level;
  }
  return null;
}


function edgeSides(bot) {
  const p = bot.entity.position, column = { x: Math.floor(p.x), z: Math.floor(p.z) }, level = landingLevel(bot, column, p.y);
  if (level === null) return null;
  const sides = SIDES.filter(side => dropsAway(bot, column, level, side));
  return sides.length ? { column, level, sides } : null;
}






export function edgeStep(bot, next) {
  const entity = bot.entity, p = entity?.position;
  if (!p || !next || entity.isInWater || entity.isInLava || typeof bot.blockAt !== "function") return null;
  if (!entity.onGround) {
    const edge = edgeSides(bot), velocity = entity.velocity || { x: 0, z: 0 };
    return edge?.sides.some(([dx, dz]) => velocity.x * dx + velocity.z * dz > EDGE_RUN_SPEED) ? "stop" : null;
  }
  const here = { x: Math.floor(p.x), z: Math.floor(p.z) }, column = { x: Math.floor(next.x), z: Math.floor(next.z) };
  if (!(next.y < p.y - 0.5) || (column.x === here.x && column.z === here.z)) return null;
  const level = landingLevel(bot, column, p.y);
  if (level === null) return null;
  const ahead = SIDES.filter(([dx, dz]) => (dx && Math.sign(column.x - here.x) === dx) || (dz && Math.sign(column.z - here.z) === dz));
  return ahead.some(side => dropsAway(bot, column, level, side)) ? "walk" : null;
}
export function installEdgeBrake(bot, { onBrake = () => {} } = {}) {
  if (!bot.pathfinder || typeof bot.on !== "function") return () => {};
  const logged = new Set(), log = (kind, condition) => { if (!logged.has(kind)) { logged.add(kind); onBrake({ kind, ...condition }); } };
  const position = () => { const p = bot.entity.position; return { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) }; };
  const hook = next => {
    const step = edgeStep(bot, next);
    if (step) log(step, { position: position(), next: { x: next.x, y: next.y, z: next.z } });
    return step;
  };
  const tick = () => {
    const entity = bot.entity;
    if (!entity?.position || !entity.velocity || entity.onGround || entity.isInWater || entity.isInLava || typeof bot.blockAt !== "function") return;
    const edge = edgeSides(bot);
    if (!edge) return;
    const velocity = entity.velocity, before = { x: velocity.x, z: velocity.z };
    for (const [dx, dz] of edge.sides) {
      if (dx && velocity.x * dx > 0) velocity.x = 0;
      if (dz && velocity.z * dz > 0) velocity.z = 0;
    }
    if (velocity.x !== before.x || velocity.z !== before.z) log("held", { position: position(), column: edge.column, level: edge.level, sides: edge.sides,
      velocity_before: { x: +before.x.toFixed(3), z: +before.z.toFixed(3) } });
  };
  const previous = bot.pathfinder.kindredEdge;
  bot.pathfinder.kindredEdge = hook;
  bot.on("physicsTick", tick);
  return () => {
    bot.removeListener("physicsTick", tick);
    if (bot.pathfinder.kindredEdge === hook) bot.pathfinder.kindredEdge = previous;
  };
}






export function footingNear(bot, point, range = 0) {
  const r = Math.min(3, Math.ceil(range)), x0 = Math.floor(point.x), y0 = Math.floor(point.y), z0 = Math.floor(point.z);
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
  const open = block => !!block && (block.boundingBox === "empty" || /water/.test(block.name));
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    const x = x0 + dx, y = y0 + dy, z = z0 + dz, feet = at(x, y, z), below = at(x, y - 1, z);
    if (open(feet) && open(at(x, y + 1, z)) && below && (below.boundingBox === "block" || /water/.test(below.name + feet.name))) return true;
  }
  return false;
}
export function groundBelow(bot, point, depth = 64) {
  for (let y = Math.floor(point.y) - 1; y >= Math.floor(point.y) - depth && y >= (bot.game?.minY ?? -64); y--) {
    const block = bot.blockAt(new Vec3(Math.floor(point.x), y, Math.floor(point.z)));
    if (!block) return null;
    if (block.boundingBox === "block" || /water|lava/.test(block.name)) return { x: Math.floor(point.x), y: y + 1, z: Math.floor(point.z), name: block.name };
  }
  return null;
}
