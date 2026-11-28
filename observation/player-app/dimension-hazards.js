import { Vec3 } from "vec3";
import { entityTraits } from "./entity-traits.js";









export const DIMENSION_HAZARD_POLICY = Object.freeze({
  crystal_listed: 10,
  breath_radius_blocks: 32,

  breath_margin_blocks: 1,
  fireball_radius_blocks: 64,

  fireball_hit_blocks: 2.5,
  fireball_sample_ms: 1500,
  cage_blocks: 2,
});
const FIREBALLS = new Set(["fireball", "small_fireball", "dragon_fireball"]);
const round = (value, digits = 1) => Number.isFinite(value) ? +value.toFixed(digits) : null;
const xyz = p => ({ x: round(p.x), y: round(p.y), z: round(p.z) });
const dimensionName = bot => (bot?.game?.dimension || "").replace(/^minecraft:/, "");


export class FireballWatch {
  constructor(now = Date.now) { this.now = now; this.tracks = new Map(); }
  sample(bot) {
    const now = this.now(), seen = new Set();
    for (const entity of Object.values(bot?.entities || {})) {
      if (!FIREBALLS.has(entity?.name) || !entity.position) continue;
      seen.add(entity.id);
      const track = this.tracks.get(entity.id) || [];
      track.push({ at: now, x: entity.position.x, y: entity.position.y, z: entity.position.z });
      while (track.length > 2 && now - track[0].at > DIMENSION_HAZARD_POLICY.fireball_sample_ms) track.shift();
      this.tracks.set(entity.id, track);
    }
    for (const id of this.tracks.keys()) if (!seen.has(id)) this.tracks.delete(id);
  }

  velocity(id) {
    const track = this.tracks.get(id);
    if (!track || track.length < 2) return null;
    const a = track[0], b = track.at(-1), seconds = (b.at - a.at) / 1000;
    return seconds > 0 ? { x: (b.x - a.x) / seconds, y: (b.y - a.y) / seconds, z: (b.z - a.z) / seconds } : null;
  }
}

export function fireballApproach(position, velocity, body) {
  const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
  if (!(speed > 0.5)) return null;
  const rx = body.x - position.x, ry = body.y - position.y, rz = body.z - position.z;
  const t = (rx * velocity.x + ry * velocity.y + rz * velocity.z) / (speed * speed);
  if (t < 0) return { closest_blocks: Math.hypot(rx, ry, rz), seconds: null, moving_away: true };
  const cx = position.x + velocity.x * t - body.x, cy = position.y + velocity.y * t - body.y, cz = position.z + velocity.z * t - body.z;
  return { closest_blocks: Math.hypot(cx, cy, cz), seconds: t, moving_away: false };
}

export function crystalCaged(blockAt, position) {
  const r = DIMENSION_HAZARD_POLICY.cage_blocks, x = Math.floor(position.x), y = Math.floor(position.y), z = Math.floor(position.z);
  for (let dx = -r; dx <= r; dx++) for (let dy = -1; dy <= r + 1; dy++) for (let dz = -r; dz <= r; dz++)
    if (blockAt(new Vec3(x + dx, y + dy, z + dz))?.name === "iron_bars") return true;
  return false;
}

export function dragonHealth(bot, entity) {
  const index = bot?.registry?.entitiesByName?.[entity?.name]?.metadataKeys?.indexOf("health");
  const value = index >= 0 ? entity.metadata?.[index] : entity?.health;
  return Number.isFinite(value) ? value : null;
}

export function breathClouds(bot, feet, radius = DIMENSION_HAZARD_POLICY.breath_radius_blocks) {
  return Object.values(bot?.entities || {}).filter(entity => entity?.name === "area_effect_cloud" && entity.position && entity.isValid !== false
    && entityTraits(entity, bot)?.dragon_breath === true && entity.position.distanceTo(new Vec3(feet.x, feet.y, feet.z)) <= radius)
    .map(entity => ({ entity, radius: entityTraits(entity, bot)?.radius ?? 3 }))
    .sort((a, b) => a.entity.position.distanceTo(new Vec3(feet.x, feet.y, feet.z)) - b.entity.position.distanceTo(new Vec3(feet.x, feet.y, feet.z)));
}

export const inBreath = (clouds, feet, margin = DIMENSION_HAZARD_POLICY.breath_margin_blocks) => clouds.some(({ entity, radius }) =>
  Math.hypot(entity.position.x - feet.x, entity.position.z - feet.z) <= radius + margin && Math.abs(entity.position.y - feet.y) <= 2);
export function dimensionHazards(bot, fireballs = null) {
  const dimension = dimensionName(bot), self = bot?.entity?.position;
  if (!self || !["the_end", "the_nether"].includes(dimension)) return null;
  const entities = Object.values(bot.entities || {}).filter(entity => entity?.position && entity.isValid !== false && entity !== bot.entity);
  const distance = p => round(p.distanceTo(self));
  const body = { x: self.x, y: self.y + 0.9, z: self.z };
  const result = {};
  if (dimension === "the_end") {

    const dragon = entities.filter(entity => entity.name === "ender_dragon").sort((a, b) => a.position.distanceTo(self) - b.position.distanceTo(self))[0];
    if (dragon) {
      const traits = entityTraits(dragon, bot) || {};
      const health = dragonHealth(bot, dragon);
      result.dragon = { entity_id: dragon.id, position: xyz(dragon.position), distance: distance(dragon.position),
        phase: traits.phase ?? null, perched: traits.perched === true, ...(health != null ? { health_points: round(health) } : {}) };
    } else result.dragon = null;
    const blockAt = position => bot.blockAt?.(position);
    const crystals = entities.filter(entity => entity.name === "end_crystal").map(entity => ({ entity_id: entity.id, position: xyz(entity.position),
      distance: distance(entity.position), caged: crystalCaged(blockAt, entity.position) })).sort((a, b) => a.distance - b.distance);
    result.end_crystals = { tracked_now: crystals.length, nearest: crystals.slice(0, DIMENSION_HAZARD_POLICY.crystal_listed) };
    result.dragon_breath = breathClouds(bot, self).map(({ entity, radius }) => ({ entity_id: entity.id, position: xyz(entity.position), radius,
      distance: distance(entity.position), under_you: inBreath([{ entity, radius }], self) }));
  }
  result.fireballs_coming = entities.filter(entity => FIREBALLS.has(entity.name) && entity.position.distanceTo(self) <= DIMENSION_HAZARD_POLICY.fireball_radius_blocks)
    .map(entity => {
      const velocity = fireballs?.velocity(entity.id), approach = velocity ? fireballApproach(entity.position, velocity, body) : null;
      return { entity_id: entity.id, kind: entity.name, position: xyz(entity.position), distance: distance(entity.position), approach };
    }).filter(item => item.approach && !item.approach.moving_away && item.approach.closest_blocks <= DIMENSION_HAZARD_POLICY.fireball_hit_blocks)
    .map(({ approach, ...item }) => ({ ...item, seconds_to_reach: round(approach.seconds), passes_within_blocks: round(approach.closest_blocks) }));
  return result;
}
