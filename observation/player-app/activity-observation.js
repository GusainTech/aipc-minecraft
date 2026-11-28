import { Vec3 } from "vec3";
import { InferredActivities } from "./inferred-activities.js";
const WINDOW = 60000;
const NEAR = 8;
const importantEvent = event => ["damage", "player_death", "teleport"].includes(event.value.type);
const xyz = p => ({ x: p.x, y: p.y, z: p.z });
const distance = (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
const cellKey = p => `${p.x},${p.y},${p.z}`;
const text = value => typeof value === "string" ? value : value == null ? "" :
  value.toString !== Object.prototype.toString ? value.toString() : value.text || (value.extra || []).map(text).join("");
const metadata = (bot, entity, name) => {
  const index = bot.registry?.entitiesByName?.[entity.name || entity.type]?.metadataKeys?.indexOf(name);
  return index >= 0 ? entity.metadata?.[index] : undefined;
};

function advancementKey(component) {
  const node = component?.json || component;
  if (!node || typeof node !== "object") return null;
  const match = typeof node.translate === "string" && /^advancements\.(.+)\.title$/.exec(node.translate);
  if (match) return match[1].replace(".", "/");
  for (const child of [...(node.with || []), ...(node.extra || [])]) { const id = advancementKey(child); if (id) return id; }
  return null;
}
const targetEntity = entity => entity ? { kind: "entity", entity_id: entity.id,
  type: entity.name || entity.type, ...(entity.username ? { name: entity.username } : {}) } : null;

export class ActivityObservations {
  constructor(now = Date.now) {
    this.now = now; this.sequence = 0; this.damageTypes = new Map(); this.inferred = new InferredActivities(now);
    this.clear();
  }
  clear({ registry = true } = {}) {
    this.resetSight();
    this.history = new Map(); this.events = []; this.sleepNotice = null; this.sleepStatus = null;
    this.inferred.clear();
    if (registry) this.damageTypes.clear();
  }
  resetSight() {
    this.mining = new Map(); this.fishing = new Map(); this.combat = new Map();
    this.equipment = new Map(); this.previous = new Map(); this.sampleAt = null;
    this.inferred.resetSight();
  }
  forget(id) {
    for (const [key, value] of this.mining) if (value.actorId === id) this.mining.delete(key);
    this.combat.delete(id); this.equipment.delete(id); this.fishing.delete(id);
    for (const [key, value] of this.previous) if (value.actorId === id) this.previous.delete(key);
  }
  registry(packet) {
    if (packet.id === "minecraft:damage_type") {
      this.damageTypes.clear();
      packet.entries.forEach((entry, id) => this.damageTypes.set(id, entry.key.replace(/^minecraft:/, "")));
    }
  }
  breakProgress(bot, packet) {
    const now = this.now(), p = packet.location, key = `${packet.entityId}:${cellKey(p)}`;
    const previous = this.mining.get(key);
    if (packet.destroyStage < 0 || packet.destroyStage > 9) {
      if (previous) { previous.endedAt = now; previous.last = now; }
      return;
    }
    const block = bot.blockAt?.(new Vec3(p.x, p.y, p.z));
    if (!block || ["air", "cave_air", "void_air"].includes(block.name)) return;

    for (const value of this.mining.values())
      if (value.actorId === packet.entityId && !value.endedAt) value.endedAt = now;
    this.mining.set(key, { actorId: packet.entityId, position: xyz(p), name: block.name,
      last: now, endedAt: null, lastVisible: previous?.lastVisible ?? null });
    while (this.mining.size > 256) this.mining.delete(this.mining.keys().next().value);
  }
  spawn(bot, packet) {
    const type = bot.registry?.entitiesByName?.fishing_bobber?.id;
    if (packet.type === type) this.fishing.set(packet.entityId, { actorId: packet.objectData });
  }
  damage(bot, packet) {
    const victim = bot.entities?.[packet.entityId] || (bot.entity?.id === packet.entityId ? bot.entity : null);
    const sourceId = packet.sourceCauseId > 0 ? packet.sourceCauseId-1 : null;
    const source = sourceId == null ? null : bot.entities?.[sourceId];
    const direct = packet.sourceDirectId > 0 ? bot.entities?.[packet.sourceDirectId-1] : null;
    const damage_type = this.damageTypes.get(packet.sourceTypeId) || "unknown";
    const attacker = sourceId != null ? targetEntity(source) || "unidentified" :
      ["mob_attack", "mob_attack_no_aggro", "player_attack", "arrow", "mob_projectile", "trident", "thorns", "sonic_boom"].includes(damage_type)
        ? "unidentified" : null;
    if (packet.entityId === bot.entity?.id) this.addEvent({
      type: "damage", target: bot.username, damage_type, attacker,
    });

    if (victim && source) {
      this.combat.set(source.id, { until: this.now()+1250, target: targetEntity(victim) });
      this.combat.set(victim.id, { until: this.now()+1250, target: targetEntity(source) });
    } else if (victim && direct && direct.type !== "player") {

      this.combat.set(victim.id, { until: this.now()+1250, target: targetEntity(direct) });
    }
  }
  playerName(bot, component) {
    const json = component?.json || component;
    const hover = json?.hoverEvent || json?.hover_event;
    const contents = hover?.contents || hover?.value || hover?.entity;
    if (hover?.action === "show_entity" && contents?.type && contents.type !== "minecraft:player") return null;
    const name = text(component);
    return Object.hasOwn(bot.players || {}, name) ? name : null;
  }
  message(bot, message, position) {
    if (position !== "system" && position !== "game_info") return;
    const walk = component => {
      if (!component || typeof component !== "object") return;
      const node = component.json || component;
      const key = node.translate || component.translate;
      const args = component.with || node.with || [];
      if (key?.startsWith("death.")) {
        const player = this.playerName(bot, args[0]);
        if (player && player !== bot.username) {
          const raw = key.startsWith("death.fell.") ? "fall" : key.split(".")[2] || "unknown";
          const cause = ({ player: "player_attack", mob: "mob_attack", generic: "unknown",
            genericKill: "generic_kill", hotFloor: "hot_floor", inFire: "in_fire", onFire: "on_fire",
            inWall: "in_wall", flyIntoWall: "fly_into_wall" })[raw] || raw;
          this.addEvent({ type: "player_death", player, cause, notice: text(component) });
        }
        return; // One translation represents one notice; do not parse it twice.
      }
      if (key?.startsWith("chat.type.advancement.")) {
        const player = this.playerName(bot, args[0]);

        const id = advancementKey(args[1]);
        if (player) this.addEvent({ type: "advancement", player, advancement: text(args[1]), ...(id ? { advancement_id: id } : {}) });
        return;
      }
      if (["sleep.players_sleeping", "sleep.skipping_night"].includes(key)) {
        const signature = JSON.stringify([key, args.map(text)]);

        this.sleepStatus = key === "sleep.skipping_night" ? { skipping: true, sleeping: null, required: null, at: this.now() }
          : { skipping: false, sleeping: Number(text(args[0])), required: Number(text(args[1])), at: this.now() };
        if (signature !== this.sleepNotice) {
          this.sleepNotice = signature;
          this.addEvent(key === "sleep.skipping_night" ? { type: "night_skipping" } :
            { type: "sleep_status", sleeping_players: Number(text(args[0])), required_players: Number(text(args[1])) });
        }
        return;
      }
      for (const child of node.extra || component.extra || []) walk(child);
    };
    walk(message);
  }
  addEvent(value) {
    this.events.push({ id: ++this.sequence, at: this.now(), read: false, value });
    try { this.onEvent?.(value); } catch { /* A listener cannot change what was observed. */ }
    this.prune();
    while (this.events.length > 32) {
      const expendable = this.events.findIndex(event => event.read || !importantEvent(event));
      this.events.splice(expendable < 0 ? 0 : expendable, 1);
    }
  }
  prune() {
    const cutoff = this.now()-WINDOW;
    this.events = this.events.filter(event => event.at > cutoff || (!event.read && importantEvent(event)));
    for (const [key, value] of this.history) {
      value.segments = value.segments.filter(segment => segment.end > cutoff);
      value.impulses = value.impulses.filter(impulse => impulse.at > cutoff);
      if (!value.segments.length && !value.impulses.length) this.history.delete(key);
    }
    for (const [key, value] of this.mining)
      if (this.now()-value.last > 5000) this.mining.delete(key);
    for (const [key, value] of this.combat) if (value.until < this.now()) this.combat.delete(key);
  }
  activityKey(actor, action) { return `${actor.entity_id}:${action}`; }
  historyFor(actor, action) {
    const key = this.activityKey(actor, action);
    if (!this.history.has(key)) this.history.set(key, { actor: actor.name || actor.type,
      action, segments: [], impulses: [] });
    while (this.history.size > 256) this.history.delete(this.history.keys().next().value);
    return this.history.get(key);
  }
  impulse(actor, action, target) {
    const history = this.historyFor(actor, action);
    history.impulses.push({ at: this.now(), target });
    if (history.impulses.length > 256) history.impulses.shift();
  }
  collect(bot, details) {
    const now = this.now();
    this.prune();
    const actors = (details.visible_entities || []).filter(entity => entity.kind === "player");
    const current = new Map();
    const activate = (actor, action, targets = []) => {
      const key = this.activityKey(actor, action);
      const entry = current.get(key) || { actor, actorId: actor.entity_id, action, targets: [] };
      entry.targets.push(...targets); current.set(key, entry);
    };
    const visibleCells = new Set((details.visible_blocks || []).flatMap(group => group.nearby || []).map(hit => cellKey(hit.position)));
    for (const actor of actors) {
      const entity = bot.entities?.[actor.entity_id];
      if (!entity) continue;
      for (const mining of this.mining.values()) {
        if (mining.actorId !== actor.entity_id || actor.distance > NEAR) continue;
        const p = mining.position;
        const eye = details.block_view?.eye_position;
        if (!eye || distance(eye, { x: p.x+.5, y: p.y+.5, z: p.z+.5 }) > NEAR) continue;
        if (visibleCells.has(cellKey(p))) mining.lastVisible = now;
        const inProgress = mining.endedAt === null && now-mining.last <= 5000;
        const shortTransition = mining.endedAt !== null && now-mining.endedAt <= 750;
        if ((inProgress && visibleCells.has(cellKey(p))) ||
          (shortTransition && mining.lastVisible !== null && now-mining.lastVisible <= 1250))
          activate(actor, "mining", [{ kind: "block", type: mining.name }]);
      }
      if (actor.movement === "moving") {
        activate(actor, "moving");
        if (entity.vehicle) activate(actor, "riding", [targetEntity(entity.vehicle)].filter(Boolean));
      }
      const combat = this.combat.get(entity.id);
      if (combat?.until >= now) activate(actor, "combat", [combat.target]);
      const flags = metadata(bot, entity, "living_entity_flags");
      if (flags & 1) {
        const held = entity.equipment?.[flags & 2 ? 1 : 0] || (!(flags & 2) ? entity.heldItem : null);
        if (held?.name) {
          const name = held.name;
          const action = ["potion", "milk_bucket", "honey_bottle", "ominous_bottle"].includes(name) ? "drinking" :
            bot.registry?.foodsByName?.[name] ? "eating" : ["bow", "crossbow"].includes(name) ? "using_bow" :
              name === "shield" ? "blocking" : "using_item";
          activate(actor, action, [{ kind: "item", type: name }]);
        }
      }
      if (actor.pose === "sleeping") activate(actor, "sleeping");
      for (const [id, hook] of this.fishing) {
        if (!bot.entities?.[id]) { this.fishing.delete(id); continue; }
        if (hook.actorId === entity.id) activate(actor, "fishing", [{ kind: "item", type: "fishing_rod" }]);
      }
      const slots = (entity.equipment || []).map(item => item?.name || null);
      const equipped = JSON.stringify(slots);
      const previousEquipment = this.equipment.get(entity.id);
      if (previousEquipment !== undefined && equipped !== previousEquipment) {
        const previousSlots = JSON.parse(previousEquipment);
        const changed = Array.from({ length: Math.max(slots.length, previousSlots.length) }, (_, index) =>
          slots[index] !== previousSlots[index] ? slots[index] || previousSlots[index] : null)
          .filter(Boolean).map(type => ({ kind: "item", type }));
        for (const target of changed) this.impulse(actor, "equipment_change", target);
      }
      this.equipment.set(entity.id, equipped);
      if (actor.movement === "stationary" && ![...current.values()].some(entry => entry.actorId === entity.id))
        activate(actor, "idle");
    }
    if (this.sampleAt !== null && now > this.sampleAt && now-this.sampleAt <= 1500) {
      for (const [key, active] of current) {
        const previous = this.previous.get(key);
        if (!previous) continue;
        const targets = [...new Map([...previous.targets, ...active.targets].filter(Boolean).map(target => [JSON.stringify(target), target])).values()];
        const history = this.historyFor(active.actor, active.action);
        const last = history.segments.at(-1);
        if (last?.end === this.sampleAt && JSON.stringify(last.targets) === JSON.stringify(targets)) last.end = now;
        else history.segments.push({ start: this.sampleAt, end: now, targets });
        if (history.segments.length > 256) history.segments.shift();
      }
    }
    this.previous = current; this.sampleAt = now;
    const cutoff = now-WINDOW;
    const activities = [...this.history.values()].map(history => {
      const seconds = history.segments.reduce((sum, segment) => sum+Math.max(0, segment.end-Math.max(cutoff, segment.start)), 0)/1000;
      const targets = [...new Map([...history.segments.flatMap(segment => segment.targets),
        ...history.impulses.map(impulse => impulse.target)].filter(Boolean).map(target => [JSON.stringify(target), target])).values()];
      return { actor: history.actor, action: history.action, observed_seconds_last_60: +Math.min(60, seconds).toFixed(1), targets };
    }).filter(activity => activity.observed_seconds_last_60 > 0 || activity.targets.length)
      .sort((a,b) => a.actor.localeCompare(b.actor) || a.action.localeCompare(b.action));
    return {
      recent_activities: [...activities, ...this.inferred.collect(bot,details)],
      recent_events: this.events.map(event => ({ ...structuredClone(event.value), seconds_ago: +((now-event.at)/1000).toFixed(1) })),
      event_receipts: this.events.map(event => ({ id: event.id, read: event.read })),
    };
  }
  consume(collector, model) {
    const included = new Set((model?.recent_events || []).map(event => JSON.stringify(event)));
    (collector?.recent_events || []).forEach((event, index) => {
      if (!included.has(JSON.stringify(event))) return;
      const id = collector.event_receipts?.[index]?.id;
      const entry = this.events.find(entry => entry.id === id);
      if (entry) entry.read = true;
    });
    this.prune();
  }
}
