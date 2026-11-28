export const THREAT_MONITOR_POLICY = Object.freeze({
  input_source: "Mineflayer bot.entities: server-reported current entity identities, positions and metadata",
  camera_required: false, hearing_required: false, awareness_requires_clear_line: false,
  observation_limit: 32, sample_interval_ms: 100, attacker_memory_ms: 5000,
  active_game_modes: Object.freeze(["survival", "adventure"]),
  hostile_species: Object.freeze(["zombie", "zombie_villager", "husk", "drowned", "skeleton", "stray", "bogged",
  "wither_skeleton", "creeper", "slime", "magma_cube", "silverfish", "endermite", "blaze",
  "pillager", "vindicator", "evoker", "ravager", "vex", "witch", "hoglin", "zoglin", "piglin_brute", "breeze", "ghast", "shulker"]),
  aggression_species: Object.freeze(["spider", "cave_spider", "zombified_piglin"]), aggression_metadata_key: "mob_flags", aggression_mask: 4,


  screaming_species: Object.freeze(["enderman"]), screaming_metadata_key: "creepy",
  gold_tolerant_species: Object.freeze(["piglin"]),
  ranged_species: Object.freeze(["skeleton", "stray", "bogged", "pillager", "witch", "ghast", "blaze", "breeze", "wither", "player", "shulker"]),
  direction_tolerance: -1e-6,
  sight: Object.freeze({ sample_step_blocks: 0.15, body_height_fractions: Object.freeze([0.65, 0.95, 0.35]),
    default_eye_height: 1.62, default_body_height: 1.8, minimum_target_height: 0.2 }),
});
export const THREAT_AWARENESS_SOURCE = "Nearby hostile species tracked by the game client, including obscured entities. clear_sight only checks physical obstructions; null means unchecked.";






export const GAME_MODE_THREAT_NOTE = Object.freeze({
  creative: "You are in creative mode: hostile mobs do not target you, cannot hurt you and a creeper does not ignite for you, so none of these is a danger to you and immediate stays false. A creeper still explodes beside a player in survival or adventure mode, breaking blocks around it and hurting that player.",
  spectator: "You are in spectator mode: mobs cannot see, target or hurt you, and you cannot touch anything, so immediate stays false.",
});
export const exposedToMobs = bot => !Object.hasOwn(GAME_MODE_THREAT_NOTE, bot?.game?.gameMode);

const hostile = new Set(THREAT_MONITOR_POLICY.hostile_species);


export function entityAggression(bot, entity) {
  const keys = bot.registry?.entitiesByName?.[entity?.name]?.metadataKeys;
  const index = keys?.indexOf(THREAT_MONITOR_POLICY.aggression_metadata_key);
  const flags = index >= 0 ? entity.metadata?.[index] : undefined;
  return Number.isInteger(flags) ? Boolean(flags & THREAT_MONITOR_POLICY.aggression_mask) : null;
}

export const wearsGold = bot => [5, 6, 7, 8].some(slot => /^golden_(helmet|chestplate|leggings|boots)$/.test(bot.inventory?.slots?.[slot]?.name || ""));
function hostileEvidence(bot, entity) {
  if (hostile.has(entity.name)) return "hostile_species";
  if (THREAT_MONITOR_POLICY.aggression_species.includes(entity.name) && entityAggression(bot, entity) === true)
    return "observed_aggressive_state";
  if (THREAT_MONITOR_POLICY.screaming_species.includes(entity.name)) {
    const index = bot.registry?.entitiesByName?.[entity.name]?.metadataKeys?.indexOf(THREAT_MONITOR_POLICY.screaming_metadata_key);
    if (index >= 0 && entity.metadata?.[index] === true) return "observed_aggressive_state";
  }
  if (THREAT_MONITOR_POLICY.gold_tolerant_species.includes(entity.name) && !wearsGold(bot)) return "hostile_without_gold";
  return null;
}
const ranged = new Set(THREAT_MONITOR_POLICY.ranged_species);


const observedDead = new WeakMap();




const holdsTrident = entity => (entity?.heldItem?.name || entity?.equipment?.[0]?.name || "").replace(/^minecraft:/, "") === "trident";
export const combatThreatKind = value => {
  const name = typeof value === "string" ? value : value?.name;
  return name === "creeper" ? "creeper" : ranged.has(name) || name === "drowned" && typeof value === "object" && holdsTrident(value) ? "ranged" : "melee";
};
export const combatSeparation = value => THREAT_SENSING_POLICY.separation[combatThreatKind(value)];
export const entityTarget = entity => ({ entity_id: entity.id, position: null,
  expected_name: entity.name || null, uuid: entity.uuid || null });

export const THREAT_SENSING_POLICY = Object.freeze({
  awareness: Object.freeze({ front_or_side: 32, behind: 24 }),
  immediate: Object.freeze({
    creeper: Object.freeze({ front_or_side: 14, behind: 10 }),
    melee: Object.freeze({ front_or_side: 10, behind: 8 }),
    ranged: Object.freeze({ front_or_side: 24, behind: 20 }),
    occluded_creeper: 3.5,
  }),
  separation: Object.freeze({ creeper: 18, melee: 14, ranged: 28 }),
});



export function clearCombatSight(bot, entity) {
  if (!bot.entity?.position || !entity?.position || typeof bot.blockAt !== "function") return false;
  const policy = THREAT_MONITOR_POLICY.sight;
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || policy.default_eye_height, 0);


  return policy.body_height_fractions.some(fraction => clearLine(bot, eye,
    entity.position.offset(0, Math.max(policy.minimum_target_height, (entity.height || policy.default_body_height) * fraction), 0)));
}
function clearLine(bot, eye, end) {
  const delta = end.minus(eye), steps = Math.ceil(delta.norm() / THREAT_MONITOR_POLICY.sight.sample_step_blocks);
  for (let i = 1; i < steps; i++) {
    const p = eye.plus(delta.scaled(i / steps)), block = bot.blockAt(p.floored());
    if (!block) return false;
    if (block.shapes?.some(s => p.x >= block.position.x + s[0] && p.x <= block.position.x + s[3]
      && p.y >= block.position.y + s[1] && p.y <= block.position.y + s[4]
      && p.z >= block.position.z + s[2] && p.z <= block.position.z + s[5])) return false;
  }
  return true;
}





export function threatAwareness(bot, { dead = observedDead.get(bot) } = {}) {
  if (!bot.entity?.position) return [];
  const policy = THREAT_SENSING_POLICY, exposed = exposedToMobs(bot);
  return Object.values(bot.entities || {}).flatMap(entity => {
    if (entity === bot.entity || entity.isValid === false || dead?.has(entity) || !hostileEvidence(bot, entity) || !entity.position) return [];
    const delta = entity.position.minus(bot.entity.position), distance = delta.norm();
    const forward = -Math.sin(bot.entity.yaw || 0) * delta.x - Math.cos(bot.entity.yaw || 0) * delta.z;
    const direction = forward >= THREAT_MONITOR_POLICY.direction_tolerance ? "front_or_side" : "behind";
    if (distance > policy.awareness[direction]) return [];
    const explosive = entity.name === "creeper", within = exposed && distance <= policy.immediate[combatThreatKind(entity)][direction];
    const clear = within ? clearCombatSight(bot, entity) : null;
    const tooClose = exposed && explosive && distance <= policy.immediate.occluded_creeper;
    const immediate = tooClose || within && clear;
    return [{ entity_id: entity.id, uuid: entity.uuid || null, name: entity.name,
      position: { x: entity.position.x, y: entity.position.y, z: entity.position.z }, distance: +distance.toFixed(2),
      relative_direction: direction, danger_evidence: hostileEvidence(bot, entity), aggression_target_known: false, awareness_source: "nearby_entity_tracking", clear_sight: clear,
      immediate, immediate_reason: tooClose ? "explosive_too_close" : immediate ? hostileEvidence(bot, entity) === "observed_aggressive_state" ? "aggressive_mob_in_sight" : "close_hostile_in_sight" : null }];
  }).sort((a, b) => a.distance - b.distance);
}

export function nearbyHostiles(bot, radius = 5, { dead = observedDead.get(bot) } = {}) {
  if (!bot.entity?.position) return [];
  return Object.values(bot.entities || {}).filter(entity => entity !== bot.entity && entity.isValid !== false && !dead?.has(entity)
    && hostileEvidence(bot, entity) && entity.position?.distanceTo(bot.entity.position) <= radius
    && clearCombatSight(bot, entity));
}



export class ThreatMonitor {
  constructor({ onThreat = () => {}, now = Date.now } = {}) {
    this.onThreat = onThreat; this.now = now; this.bot = null; this.attacker = null; this.current = null;
    this.damageRevision = 0;
    this.immediateSince = new Map();
  }
  attach(bot) {
    this.detach(); this.bot = bot; let last = -Infinity; let dead = new WeakSet();
    const tick = () => { if (this.now() - last >= THREAT_MONITOR_POLICY.sample_interval_ms) { last = this.now(); this.sample(); } };
    const damage = packet => {
      if (packet.entityId !== bot.entity?.id || !(packet.sourceCauseId > 0)) return;
      const entity = bot.entities?.[packet.sourceCauseId - 1];
      if (!entity || entity === bot.entity || !entity.position) return;
      const at = this.now();
      this.attacker = { entity, until: at + THREAT_MONITOR_POLICY.attacker_memory_ms, damage_revision: ++this.damageRevision, last_damage_at: at }; this.sample();
    };
    this.dead = dead;
    observedDead.set(bot, dead);
    const died = entity => { dead.add(entity); this.sample(); };
    const reset = () => { this.dead = dead = new WeakSet(); observedDead.set(bot, dead); this.attacker = null; this.immediateSince.clear(); this.publish(null); };
    const end = () => this.detach();
    bot.on("physicsTick", tick); bot.on("death", reset); bot.on("spawn", reset);
    bot.on("entityDead", died);
    bot.on("end", end); bot._client?.on("damage_event", damage);
    this.unbind = () => {
      bot.off("physicsTick", tick); bot.off("death", reset); bot.off("spawn", reset);
      bot.off("entityDead", died);
      bot.off("end", end); bot._client?.off("damage_event", damage);
    };
  }
  sample() {
    const bot = this.bot;
    if (!bot?.entity?.position || !(bot.health > 0) || !THREAT_MONITOR_POLICY.active_game_modes.includes(bot.game?.gameMode)) {
      this.immediateSince.clear(); return this.publish(null);
    }
    const hit = this.attacker;
    const attacker = hit && hit.until > this.now() && bot.entities?.[hit.entity.id] === hit.entity
      && !this.dead?.has(hit.entity) && hit.entity.isValid !== false
      && hit.entity.position.distanceTo(bot.entity.position) < combatSeparation(hit.entity) ? hit.entity : null;
    const immediate = threatAwareness(bot, { dead: this.dead }).filter(value => value.immediate), sensedAt = this.now();
    this.immediateSince = new Map(immediate.map(value => {
      const entity = bot.entities[value.entity_id]; return [entity, this.immediateSince.get(entity) ?? sensedAt];
    }));

    const explosive = immediate.find(value => value.name === "creeper");
    const entity = explosive ? bot.entities[explosive.entity_id] : bot.entities[immediate[0]?.entity_id] || attacker;
    const current = immediate.find(value => value.entity_id === entity?.id), hitByTarget = entity && entity === attacker;
    this.publish(entity ? { target: entityTarget(entity),
      reason: hitByTarget ? "confirmed_attacker" : current?.immediate_reason === "explosive_too_close" ? "explosive_in_close_proximity" : current?.immediate_reason === "aggressive_mob_in_sight" ? "aggressive_mob_in_sight" : "hostile_in_close_sight",
      player: entity.type === "player" || entity.name === "player", distance: +entity.position.distanceTo(bot.entity.position).toFixed(1),
      separation: combatSeparation(entity),
      immediate: Boolean(current), danger_evidence: current?.danger_evidence || null, aggression_target_known: hitByTarget, urgency: current ? entity.name === "creeper" ? "explosive_nearby" : "close_hostile" : "recent_attacker",
      damage_revision: hitByTarget ? hit.damage_revision : null, last_damage_at: hitByTarget ? hit.last_damage_at : null,
      sensed_at: sensedAt, detected_at: current ? this.immediateSince.get(entity) : null,
      immediate_explosives: immediate.filter(value => value.name === "creeper").map(value => ({ entity_id: value.entity_id, uuid: value.uuid })) } : null);
  }
  publish(value) {
    this.current = value;



    this.onThreat(value);
  }
  detach() { this.unbind?.(); this.unbind = null; if (this.bot) observedDead.delete(this.bot); this.bot = null; this.attacker = null; this.immediateSince.clear(); this.publish(null); }
}
