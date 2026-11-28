import { relativePoint } from "./block-visibility.js";
import { droppedItemInfo } from "./dropped-item.js";
import { locatePlayer, playerLocationView } from "./player-locator.js";
import { entityTraits, isVehicle, passengersOf, ridingInfo } from "./entity-traits.js";

const xyz = p => ({ x: p.x, y: p.y, z: p.z });
const round = p => Object.fromEntries(Object.entries(p).map(([key, value]) => [key, +value.toFixed(3)]));
const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const POSES = { 0: "standing", 1: "fall_flying", 2: "sleeping", 3: "swimming", 4: "spin_attack", 5: "crouching" };

const PLAYER_GAME_MODES = ["survival", "creative", "adventure", "spectator"];
const MOB_TYPES = new Set(["animal", "hostile", "passive", "mob", "water_creature", "ambient"]);


export function entityBabyState(entity, registry) {
  const keys = registry?.entitiesByName?.[entity?.name || entity?.type]?.metadataKeys;
  const key = keys?.indexOf("baby") ?? -1;
  const value = key >= 0 ? entity?.metadata?.[key] : null;
  return typeof value === "boolean" ? value : null;
}
export function compassDirection(dx, dz) {
  if (Math.hypot(dx, dz) < .001) return null;
  return ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"][
    (Math.round(Math.atan2(dx, -dz)/(Math.PI/4))+8)%8];
}

export class EntityObservations {
  constructor(now = Date.now) { this.now = now; this.motion = new Map(); this.sampledCandidates = null; }
  clear() { this.motion.clear(); this.sampledCandidates = null; }
  forget(id) { this.motion.delete(id); }

  candidates(bot, reuse = false) {
    if (reuse && this.sampledCandidates) return this.sampledCandidates;
    return this.sampledCandidates = Object.values(bot.entities || {}).filter(entity => entity !== bot.entity && entity.id !== bot.entity?.id &&
      entity.isValid !== false && (entity.type === "player" || MOB_TYPES.has(entity.type) || entity.name === "item" || isVehicle(entity.name))).map(entity => {
      const keys = bot.registry?.entitiesByName?.[entity.name || entity.type]?.metadataKeys || [];
      const metadata = name => { const key = keys.indexOf(name); return key < 0 ? undefined : entity.metadata?.[key]; };
      const poseId = metadata("pose"), pose = POSES[poseId ?? 0] || "unknown";
      let width = entity.width, height = entity.height;
      const baby = entityBabyState(entity, bot.registry);
      if (baby === true) { width *= .5; height *= .5; }
      if (entity.type === "player" && pose === "crouching") height = 1.5;
      if (entity.type === "player" && ["swimming", "fall_flying"].includes(pose)) height = .6;
      if (entity.type === "player" && pose === "sleeping") { width = .2; height = .2; }
      const position = entity.position && xyz(entity.position);
      const invalid = !position || !Object.values(position).every(Number.isFinite) || !(width > 0) || !(height > 0);
      const unavailable = invalid ? "unknown_body_geometry" : metadata("shared_flags") & 0x20 ? "invisible_body_not_resolved"
        : entity.type === "player" && !["standing", "crouching", "swimming", "fall_flying", "sleeping"].includes(pose) ? "unsupported_body_pose" : null;
      const username = entity.username || Object.entries(bot.players || {}).find(([, player]) => player.entity?.id === entity.id)?.[0];


      const traits = entityTraits(entity, bot), riding = ridingInfo(entity, bot), passengers = passengersOf(entity, bot);
      return { entity_id: entity.id, uuid: entity.uuid ?? null, kind: entity.name === "item" ? "item" : entity.type === "player" ? "player"
        : isVehicle(entity.name) ? "vehicle" : entity.type === "animal" ? "animal" : "mob",
        type: entity.name || entity.type, name: entity.type === "player" ? username || null : entity.name || entity.type,
        ...(entity.name === "item" ? { dropped_item: droppedItemInfo(entity) } : {}),
        ...(traits ? { traits } : {}), ...(riding ? { riding } : {}), ...(passengers ? { passengers } : {}),
        position, width, height, pose, baby, ...(unavailable ? { unavailable } : {}) };
    });
  }

  movement(id, p, now, observer) {
    const previous = this.motion.get(id);
    if (!previous || now-previous.lastSeen > 2500) {
      this.motion.set(id, { position: xyz(p), at: now, lastSeen: now, movement: "unknown", motion: null });
      return "unknown";
    }
    previous.lastSeen = now;




    if (now-previous.at >= 200) {
      const shift = distance(p, previous.position);
      const elapsed = (now-previous.at)/1000;
      const movement = shift > Math.max(2, elapsed*16) ? "unknown" : shift > .04 ? "moving" : "stationary";
      const velocity = { x: (p.x-previous.position.x)/elapsed, y: (p.y-previous.position.y)/elapsed, z: (p.z-previous.position.z)/elapsed };

      const delta = observer ? distance(observer, p)-distance(observer, previous.position) : null;
      const motion = movement === "unknown" ? null : {
        world_velocity: round(velocity),
        heading: movement === "moving" ? compassDirection(velocity.x, velocity.z) : null,
        relative_to_you: delta === null ? "unknown" : movement === "stationary" ? "steady" :
          delta < -.04 ? "approaching" : delta > .04 ? "moving_away" : "passing",
      };
      this.motion.set(id, { position: xyz(p), at: now, lastSeen: now, movement, motion });
      return movement;
    }
    return previous.movement;
  }

  collect(bot, candidates, results, origin, yaw) {
    const now = this.now(), byId = new Map((results || []).map(result => [result.entity_id, result]));
    const active = new Set(candidates.map(entity => entity.entity_id));
    for (const id of this.motion.keys()) if (!active.has(id)) this.motion.delete(id);
    const visible = [], diagnostics = candidates.map(candidate => {
      const result = byId.get(candidate.entity_id) || { visibility: "unknown", reason: "visibility_calculation_pending", samples: [] };
      if (result.visibility === "visible" && origin) {
        const world_position = { x: candidate.position.x, y: candidate.position.y+candidate.height/2, z: candidate.position.z };
        const entity = { entity_id: candidate.entity_id, uuid: candidate.uuid, kind: candidate.kind, type: candidate.type, name: candidate.name,
          ...(candidate.kind === "item" ? { dropped_item: candidate.dropped_item } : {}),
          ...(candidate.traits ? { traits: candidate.traits } : {}), ...(candidate.riding ? { riding: candidate.riding } : {}),
          ...(candidate.passengers ? { passengers: candidate.passengers } : {}),
          world_position: round(world_position), relative: relativePoint(world_position, origin, yaw),
          distance: +distance(origin, world_position).toFixed(2), pose: candidate.pose, baby: candidate.baby };
        entity.movement = this.movement(entity.entity_id, candidate.position, now, origin);
        entity.feet_position = round(candidate.position);
        entity.motion = this.motion.get(entity.entity_id)?.motion || null;
        entity.direction_from_you = compassDirection(world_position.x-origin.x, world_position.z-origin.z);
        visible.push(entity);
      } else if (result.reason !== "visibility_calculation_pending") this.motion.delete(candidate.entity_id);
      return { ...candidate, ...result };
    });
    visible.sort((a,b) => a.distance-b.distance || a.entity_id-b.entity_id);
    const enemies = visible.filter(entity => bot.registry?.entitiesByName?.[entity.type]?.type === "hostile");
    for (const player of visible.filter(entity => entity.kind === "player")) {
      player.nearby_enemies = enemies.map(enemy => ({
        entity_id: enemy.entity_id, type: enemy.type, world_position: enemy.world_position,
        distance: +distance(player.world_position, enemy.world_position).toFixed(2),
        direction_from_player: compassDirection(enemy.world_position.x-player.world_position.x, enemy.world_position.z-player.world_position.z),
      })).filter(enemy => enemy.distance <= 8).sort((a,b) => a.distance-b.distance);
    }
    const players = diagnostics.filter(entity => entity.kind === "player");
    const unconfirmed_counts = {};
    for (const entity of diagnostics) if (entity.visibility === "unknown")
      unconfirmed_counts[entity.kind] = (unconfirmed_counts[entity.kind] || 0)+1;
    const confirmed = origin && results && (!candidates.length || results.length > 0);
    return {
      entity_view: {
        units: "blocks", position_anchor: "body_center; world_position, relative and distance use the same point; relative is from companion eyes with horizontal forward/right and world up",
        visibility_accuracy: "Representative body points within the current camera FOV, tested against block models and alpha. Small partial exposure can be missed; entity skins, mutual entity occlusion and nameplates are not rendered. Movement compares recently observed world positions.",
        ...(Object.keys(unconfirmed_counts).length ? { unconfirmed_counts } : {}),
        ...(!confirmed ? { unavailable: !origin ? "Current eye position or facing cannot be confirmed."
          : "Checking current entity sight." } : {}),
      },
      visible_entities: confirmed ? visible : null,



      player_visibility: Object.keys(bot.players || {}).filter(name => name !== bot.username).map(name => ({
        name, visibility: players.find(entity => entity.name === name)?.visibility || "unknown",


        ...(PLAYER_GAME_MODES[bot.players[name]?.gamemode] ? { game_mode: PLAYER_GAME_MODES[bot.players[name].gamemode] } : {}),
        location: playerLocationView(locatePlayer(bot, name), bot.entity?.position),

        ...(bot.companionPortals?.view(name) ? { last_portal: bot.companionPortals.view(name) } : {}),
      })),
      entity_candidates: diagnostics,
    };
  }
}
