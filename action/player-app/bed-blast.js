import { Vec3 } from "vec3";
import { BED_BLAST_POLICY, MOVEMENT_POLICY } from "../gameplay-policy.js";
import { findPodium, perchBedCells } from "./bed-blast-perch.js";
import { breathClouds, inBreath, dragonHealth } from "../../observation/player-app/dimension-hazards.js";
import { entityTraits } from "../../observation/player-app/entity-traits.js";























const AIR = new Set(["air", "cave_air", "void_air"]);


const REPLACEABLE = new Set([...AIR, "short_grass", "grass", "tall_grass", "fern", "snow"]);
const HARMFUL = new Set([...MOVEMENT_POLICY.harmful_blocks, ...MOVEMENT_POLICY.conditional_harmful_blocks]);
const FACINGS = { north: { x: 0, z: -1 }, south: { x: 0, z: 1 }, west: { x: -1, z: 0 }, east: { x: 1, z: 0 } };
const key = c => `${c.x},${c.y},${c.z}`;
const cell = (x, y, z) => ({ x, y, z });
const add = (c, d) => cell(c.x + (d.x || 0), c.y + (d.y || 0), c.z + (d.z || 0));
const overworld = dimension => !dimension || /^(minecraft:)?overworld$/.test(dimension);



function solidAt(blockAt, point, { solid = new Set(), clear = new Set() } = {}) {
  const c = cell(Math.floor(point.x), Math.floor(point.y), Math.floor(point.z)), k = key(c);
  if (clear.has(k)) return false;
  if (solid.has(k)) return true;
  const block = blockAt(c);
  if (!block || block.boundingBox !== "block") return false;
  const shapes = block.shapes?.length ? block.shapes : [[0, 0, 0, 1, 1, 1]];
  const lx = point.x - c.x, ly = point.y - c.y, lz = point.z - c.z;
  return shapes.some(s => lx >= s[0] && lx <= s[3] && ly >= s[1] && ly <= s[4] && lz >= s[2] && lz <= s[5]);
}
function clearRay(blockAt, from, to, world) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, length = Math.hypot(dx, dy, dz);
  const steps = Math.max(1, Math.ceil(length / BED_BLAST_POLICY.ray_step_blocks));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (solidAt(blockAt, { x: from.x + dx * t, y: from.y + dy * t, z: from.z + dz * t }, world)) return false;
  }
  return true;
}

export function seenPercent(blockAt, center, feet, world) {
  const minX = feet.x - .3, maxX = feet.x + .3, minY = feet.y, maxY = feet.y + 1.8, minZ = feet.z - .3, maxZ = feet.z + .3;
  const sx = 1 / ((maxX - minX) * 2 + 1), sy = 1 / ((maxY - minY) * 2 + 1), sz = 1 / ((maxZ - minZ) * 2 + 1);
  const ox = (1 - Math.floor(1 / sx) * sx) / 2, oz = (1 - Math.floor(1 / sz) * sz) / 2;
  let seen = 0, total = 0;
  for (let x = 0; x <= 1; x += sx) for (let y = 0; y <= 1; y += sy) for (let z = 0; z <= 1; z += sz) {
    const point = { x: minX + (maxX - minX) * x + ox, y: minY + (maxY - minY) * y, z: minZ + (maxZ - minZ) * z + oz };
    if (clearRay(blockAt, point, center, world)) seen++;
    total++;
  }
  return total ? seen / total : 0;
}

export function blastDamage(blockAt, center, feet, world, power = BED_BLAST_POLICY.power) {
  const radius = power * 2, distance = Math.hypot(feet.x - center.x, feet.y - center.y, feet.z - center.z) / radius;
  if (distance > 1) return 0;
  const impact = (1 - distance) * seenPercent(blockAt, center, feet, world);
  return Math.floor((impact * impact + impact) / 2 * 7 * radius + 1);
}








const RESISTANCE = { netherrack: 0.4, end_stone: 9, obsidian: 1200, crying_obsidian: 1200, bedrock: 3600000, cobblestone: 6, stone: 6, dirt: 0.5, grass_block: 0.6, glass: 0.3 };
export const blastResistance = block => block?.resistance ?? RESISTANCE[block?.name] ?? 1;



const BLAST_POINTS = [[.5, .5, .5], [.1, .9, .1], [.9, .9, .1], [.1, .9, .9], [.9, .9, .9], [.5, .9, .5], [.1, .5, .5], [.9, .5, .5], [.5, .5, .1], [.5, .5, .9]];
export function blastMayBreak(blockAt, center, target, { solid = new Set(), clear = new Set(), resistanceOf = blastResistance, intensity = 1.3 } = {}, power = BED_BLAST_POLICY.power) {
  const goal = key(target);
  return BLAST_POINTS.some(([ox, oy, oz]) => {
    const end = { x: target.x + ox, y: target.y + oy, z: target.z + oz }, dx = end.x - center.x, dy = end.y - center.y, dz = end.z - center.z;
    const length = Math.hypot(dx, dy, dz) || 1, steps = Math.ceil(length / 0.3) + 1;
    let strength = power * intensity;
    for (let i = 0; i <= steps && strength > 0; i++) {
      const t = Math.min(1, i * 0.3 / length), p = { x: center.x + dx * t, y: center.y + dy * t, z: center.z + dz * t };
      const c = cell(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), k = key(c);
      if (!clear.has(k)) {
        const block = solid.has(k) ? { name: "cobblestone" } : blockAt(c);
        if (block && !AIR.has(block.name || "air")) strength -= (resistanceOf(block) + 0.3) * 0.3;
      }
      if (k === goal) return strength > 0;
      strength -= 0.225;
    }
    return false;
  });
}
const passable = block => !!block && (block.boundingBox === "empty" || REPLACEABLE.has(block.name)) && !HARMFUL.has(block.name) && !/lava|portal|end_gateway/.test(block.name);
const support = block => !!block && block.boundingBox === "block" && !HARMFUL.has(block.name);



export function bedPlacements(blockAt, head) {
  const free = c => REPLACEABLE.has(blockAt(c)?.name ?? "air");
  if (!free(head) || !support(blockAt(add(head, { y: -1 })))) return [];
  return Object.entries(FACINGS).map(([facing, d]) => ({ facing, foot: add(head, { x: -d.x, z: -d.z }), head }))
    .filter(option => free(option.foot) && support(blockAt(add(option.foot, { y: -1 }))));
}


export function blastSpots(blockAt, placement, { from, health, coverItems = 0, resistanceOf = blastResistance } = {}) {
  const bedCells = new Set([key(placement.head), key(placement.foot)]), center = { x: placement.head.x + .5, y: placement.head.y + .5, z: placement.head.z + .5 };
  const tops = [placement.head, placement.foot].flatMap(c => [[.5, .5], [.2, .2], [.8, .8], [.2, .8], [.8, .2]].map(([u, v]) => ({ x: c.x + u, y: c.y + .5625, z: c.z + v })));
  const r = BED_BLAST_POLICY.spot_radius_blocks, plans = [];
  const consider = (feet, cover) => {
    const solid = new Set(cover ? [key(cover)] : []), eye = { x: feet.x, y: feet.y + 1.62, z: feet.z };
    if (Math.hypot(eye.x - center.x, eye.y - center.y, eye.z - center.z) > BED_BLAST_POLICY.reach_blocks) return;

    if (!tops.some(top => clearRay(blockAt, eye, top, { solid, clear: bedCells }))) return;






    if (blastMayBreak(blockAt, center, cell(Math.floor(feet.x), Math.floor(feet.y) - 1, Math.floor(feet.z)), { clear: bedCells, resistanceOf, intensity: BED_BLAST_POLICY.floor_intensity })) return;
    const damage = blastDamage(blockAt, center, feet, { solid, clear: bedCells });
    if (damage > BED_BLAST_POLICY.self_damage_max_hp || Number.isFinite(health) && health - damage < BED_BLAST_POLICY.health_reserve_hp) return;
    plans.push({ stand: cell(Math.floor(feet.x), feet.y, Math.floor(feet.z)), cover, predicted_damage_hp: damage,
      walk: from ? Math.hypot(feet.x - from.x, feet.z - from.z) : 0 });
  };
  for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -2; dy <= 2; dy++) {
    const stand = cell(placement.head.x + dx, placement.head.y + dy, placement.head.z + dz);
    if (bedCells.has(key(stand)) || bedCells.has(key(add(stand, { y: 1 })))) continue;
    if (!support(blockAt(add(stand, { y: -1 }))) || bedCells.has(key(add(stand, { y: -1 }))) || !passable(blockAt(stand)) || !passable(blockAt(add(stand, { y: 1 })))) continue;
    const feet = { x: stand.x + .5, y: stand.y, z: stand.z + .5 };
    consider(feet, null);
    if (!coverItems) continue;


    const steps = Math.ceil(Math.hypot(feet.x - center.x, feet.z - center.z) * 2);
    for (let i = 1; i < steps; i++) {
      const t = i / steps, c = cell(Math.floor(center.x + (feet.x - center.x) * t), placement.head.y, Math.floor(center.z + (feet.z - center.z) * t));
      if (bedCells.has(key(c)) || key(c) === key(stand) || !REPLACEABLE.has(blockAt(c)?.name ?? "air")) continue;
      if (![{ y: -1 }, { x: 1 }, { x: -1 }, { z: 1 }, { z: -1 }].some(d => support(blockAt(add(c, d))))) continue;
      consider(feet, c);
    }
  }
  return plans.sort((a, b) => a.predicted_damage_hp - b.predicted_damage_hp || (a.cover ? 1 : 0) - (b.cover ? 1 : 0) || a.walk - b.walk);
}
export function playersNear(bot, center, radius = BED_BLAST_POLICY.player_clear_blocks) {
  return Object.entries(bot.players || {}).filter(([name, player]) => name !== bot.username && player?.entity?.position
    && player.entity.position.distanceTo(new Vec3(center.x, center.y, center.z)) <= radius)
    .map(([name, player]) => ({ name, distance: +player.entity.position.distanceTo(new Vec3(center.x, center.y, center.z)).toFixed(1) }));
}









export function dragonHead(dragon, { sitting = false } = {}) {
  const yaw = dragon.yaw ?? 0;
  return { x: dragon.position.x + Math.sin(yaw) * BED_BLAST_POLICY.head_offset_blocks, y: dragon.position.y + (sitting ? -1 : 0) + 0.5,
    z: dragon.position.z + Math.cos(yaw) * BED_BLAST_POLICY.head_offset_blocks };
}




export function sittingDragonHead(dragon) {
  return dragonHead({ position: dragon.position, yaw: (dragon.pitch ?? 0) - Math.PI }, { sitting: true });
}




export function occupied(bot, cells) {
  return Object.values(bot.entities || {}).some(entity => entity !== bot.entity && entity.position && entity.name !== "ender_dragon"
    && ["mob", "hostile", "passive", "animal", "ambient", "water_creature", "living", "player"].includes(entity.type) && cells.some(c => {
      const half = (entity.width ?? 0.6) / 2, { x, y, z } = entity.position;
      return x + half > c.x && x - half < c.x + 1 && z + half > c.z && z - half < c.z + 1 && y < c.y + 1 && y + (entity.height ?? 1.8) > c.y;
    }));
}

export function createBedBlast({ goto, goals, placeOne, ActionProblem, result }) {
  const blockAtOf = bot => c => bot.blockAt?.(new Vec3(c.x, c.y, c.z));
  return async function bedBlast(ctx, args) {
    const bot = ctx.bot, blockAt = blockAtOf(bot);
    const resistanceOf = block => bot.registry?.blocksByName?.[block?.name]?.resistance ?? blastResistance(block);
    if (overworld(bot.game?.dimension))
      throw new ActionProblem("In the Overworld a bed is for sleeping; it only explodes in the Nether or the End.", { reason: "overworld" });
    const bedItem = bot.inventory?.items?.().find(item => /_bed$/.test(item.name))?.name;
    if (!bedItem) throw new ActionProblem("I don't carry a bed.", { reason: "no_bed" });
    const dragon = args.target?.entity_id != null ? bot.entities?.[args.target.entity_id] : null;
    if (args.target?.entity_id != null && dragon?.name !== "ender_dragon")
      throw new ActionProblem("I can only aim a bed blast at the ender dragon, or at a position.", { reason: "target_not_dragon" });


    const podium = dragon && !args.position ? findPodium(blockAt) : null;
    const asked = args.position ?? args.target?.position ?? (dragon ? dragonHead(dragon) : null);
    if (!asked && !podium) throw new ActionProblem("I need where to put the bed, or the dragon to aim at.", { reason: "no_position" });
    const heads = podium ? perchBedCells(podium, bot.entity.position) : [];
    if (!heads.length) {
      const first = cell(Math.floor(asked.x), Math.floor(asked.y), Math.floor(asked.z));
      for (let dy = 0; dy <= BED_BLAST_POLICY.search_down_blocks; dy++) heads.push(add(first, { y: -dy }));
    }
    const centerOf = at => ({ x: at.x + .5, y: at.y + .5, z: at.z + .5 });
    const room = heads.map(at => ({ at, placements: bedPlacements(blockAt, at) })).filter(option => option.placements.length);
    if (!room.length) throw new ActionProblem(`There's no room for a bed with solid ground under it at (${heads[0].x}, ${heads[0].y}, ${heads[0].z})${podium ? " or around the exit portal" : ""}.`, { reason: "no_room", cell: heads[0] });
    const clearOfPlayers = room.filter(({ at }) => !playersNear(bot, centerOf(at)).length);
    if (!clearOfPlayers.length) {
      const near = playersNear(bot, centerOf(room[0].at));
      throw new ActionProblem(`${near.map(p => `${p.name} is ${Math.round(p.distance)} blocks`).join(" and ")} from there; a bed blast hurts anyone within ${BED_BLAST_POLICY.damage_radius_blocks}.`, { reason: "player_near", players: near });
    }
    const cover = bot.inventory.items().find(item => BED_BLAST_POLICY.cover_items.includes(item.name));
    let chosen = null;
    for (const { placements } of clearOfPlayers) {
      for (const placement of placements) {
        if (occupied(bot, [placement.head, placement.foot])) continue;
        const plan = blastSpots(blockAt, placement, { from: bot.entity.position, health: bot.health, coverItems: cover ? 1 : 0, resistanceOf })[0];
        if (plan && (!chosen || plan.predicted_damage_hp < chosen.plan.predicted_damage_hp) && !(plan.cover && occupied(bot, [plan.cover]))) chosen = { placement, plan };
      }

      if (chosen && podium) break;
    }
    const head = chosen?.placement.head ?? clearOfPlayers[0].at, center = centerOf(head);
    if (!chosen) throw new ActionProblem(`I found no spot within reach of that bed where the blast would hurt me ${BED_BLAST_POLICY.self_damage_max_hp} HP or less${cover ? ", even behind a block" : ", and I carry no block to hide behind"}.`,
      { reason: "no_safe_spot", cell: head, health: bot.health, note: "Spots on ground the blast would break, such as netherrack within about 6 blocks of the bed, are left out." });
    const { placement, plan } = chosen;
    ctx.emit({ kind: "bed_blast_plan", head: placement.head, foot: placement.foot, facing: placement.facing, stand: plan.stand, cover: plan.cover, predicted_damage_hp: plan.predicted_damage_hp });
    if (plan.cover) await placeOne(ctx, { position: plan.cover, item: cover.name, properties: null, face: null, replace: false, timeout_ms: null });
    const placed = await placeOne(ctx, { position: placement.foot, item: bedItem, properties: [{ name: "facing", value: placement.facing }], face: null, replace: false, timeout_ms: null });

    for (let waited = 0; !/_bed$/.test(blockAt(placement.head)?.name || "") && waited < BED_BLAST_POLICY.head_wait_ms; waited += 100) await ctx.sleep(100);
    if (!/_bed$/.test(blockAt(placement.head)?.name || "")) throw new ActionProblem("The bed didn't end up where I wanted it.", { reason: "bed_not_placed", placement: placed });
    await goto(ctx, new goals.GoalBlock(plan.stand.x, plan.stand.y, plan.stand.z));


    let standCenter = { x: plan.stand.x + .5, y: plan.stand.y, z: plan.stand.z + .5 };
    const dragonBefore = dragon ? dragonHealth(bot, dragon) : null;
    if (dragon) {
      const deadline = Date.now() + BED_BLAST_POLICY.dragon_wait_ms;
      let last = null;
      for (;;) {
        const now = bot.entities?.[dragon.id];
        if (!now || now.isValid === false) throw new ActionProblem("The dragon is gone; I left the bed where it is.", { reason: "dragon_gone", bed: placement.head });
        const traits = entityTraits(now, bot), perched = traits?.perched === true;
        const headAt = /^perched_/.test(traits?.phase || "") ? sittingDragonHead(now) : dragonHead(now);
        const close = Math.hypot(headAt.x - center.x, headAt.y - center.y, headAt.z - center.z) <= BED_BLAST_POLICY.head_reach_blocks;
        let holding = inBreath(breathClouds(bot, standCenter), standCenter) ? "breath_on_spot" : playersNear(bot, center).length ? "player_near" : null;


        if (holding === "breath_on_spot") {
          const clouds = breathClouds(bot, standCenter);
          const spare = bot.inventory.items().find(item => BED_BLAST_POLICY.cover_items.includes(item.name));
          const other = blastSpots(blockAt, placement, { from: bot.entity.position, health: bot.health, coverItems: spare ? 1 : 0, resistanceOf })
            .find(option => !inBreath(clouds, { x: option.stand.x + .5, y: option.stand.y, z: option.stand.z + .5 }, 2));
          if (other) {
            try {
              if (other.cover) await placeOne(ctx, { position: other.cover, item: spare.name, properties: null, face: null, replace: false, timeout_ms: null });
              await goto(ctx, new goals.GoalBlock(other.stand.x, other.stand.y, other.stand.z));
              plan.stand = other.stand; standCenter = { x: other.stand.x + .5, y: other.stand.y, z: other.stand.z + .5 };
              ctx.emit({ kind: "bed_blast_moved", stand: other.stand, reason: "breath_on_spot", predicted_damage_hp: other.predicted_damage_hp });
              holding = null;
            } catch (error) { if (!(error instanceof ActionProblem)) throw error; }
          }
        }
        last = { phase: traits?.phase ?? null, head_distance: +Math.hypot(headAt.x - center.x, headAt.y - center.y, headAt.z - center.z).toFixed(1) };
        if (perched && close && !holding) break;
        if (Date.now() >= deadline) {
          const why = holding === "breath_on_spot" ? "the dragon's breath covered the spot I'd set it off from" : holding === "player_near" ? "a player was too close to the bed"
            : perched ? "the dragon perched but its head never came over the bed" : "the dragon didn't perch";
          throw new ActionProblem(`I held the bed blast because ${why}; the bed is still there.`, { reason: holding ?? (perched ? "dragon_not_close" : "dragon_not_perched"), bed: placement.head, stand: plan.stand, dragon: last }, "partial");
        }
        await ctx.sleep(100);
      }
    }

    const feet = bot.entity.position, eyeStand = cell(Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z));
    const now = playersNear(bot, center);
    if (now.length) throw new ActionProblem(`${now.map(p => p.name).join(" and ")} came too close, so I didn't set the bed off.`, { reason: "player_near", players: now, bed: placement.head }, "partial");
    const damage = blastDamage(blockAt, center, feet, { clear: new Set([key(placement.head), key(placement.foot)]) });
    if (damage > BED_BLAST_POLICY.self_damage_max_hp || bot.health - damage < BED_BLAST_POLICY.health_reserve_hp)
      throw new ActionProblem(`From where I stand the blast would hurt me about ${damage} HP, so I didn't set it off.`, { reason: "unsafe_here", predicted_damage_hp: damage, stand: eyeStand, bed: placement.head }, "partial");
    const healthBefore = bot.health, bed = blockAt(placement.head);

    ctx.endMovementWatch?.();
    await ctx.call(() => bot.activateBlock(bed));
    await ctx.sleep(BED_BLAST_POLICY.settle_ms);
    const exploded = !/_bed$/.test(blockAt(placement.head)?.name || "");

    const dragonAfter = dragon ? dragonHealth(bot, bot.entities?.[dragon.id] ?? dragon) : null;
    const dragonDamage = Number.isFinite(dragonBefore) && Number.isFinite(dragonAfter) ? +(dragonBefore - dragonAfter).toFixed(1) : null;
    const details = { head: placement.head, foot: placement.foot, stand: plan.stand, cover: plan.cover, predicted_damage_hp: damage,
      health_before: healthBefore, health_after: bot.health, bed_exploded: exploded,
      ...(dragon ? { dragon_health_before: dragonBefore, dragon_health_after: dragonAfter, dragon_damaged: dragonDamage === null ? null : dragonDamage > 0, dragon_damage_points: dragonDamage } : {}) };
    if (!exploded) throw new ActionProblem("I clicked the bed, but it didn't explode.", details, "partial");
    const hurt = `it hurt me ${Math.max(0, Math.round(healthBefore - bot.health))} HP`;
    return result("completed", dragon ? (dragonDamage > 0 ? `I set off the bed under the dragon's head; it took ${dragonDamage} damage and ${hurt}.` : `I set off the bed, but I can't confirm it hurt the dragon; ${hurt}.`)
      : `I set off the bed; ${hurt}.`, details);
  };
}
