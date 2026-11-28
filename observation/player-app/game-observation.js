import { Vec3 } from "vec3";
import prismarineWorld from "prismarine-world";
import { relativePosition, DEFAULT_CAMERA, NEARBY_BLOCK_DISTANCE } from "./block-visibility.js";
import { dropsWithTool, itemEnchantments } from "../../minecraft/player-app/block-drops.js";
import { itemReference } from "../../action/player-app/item-reference.js";
import { potionKind } from "./potion-kind.js";

const { RaycastIterator } = prismarineWorld.iterators;
const VIEW_DISTANCE = NEARBY_BLOCK_DISTANCE;
const finite = value => Number.isFinite(value) ? value : null;
const xyz = position => ({ x: position.x, y: position.y, z: position.z });
const rounded = position => Object.fromEntries(Object.entries(xyz(position))
  .map(([key, value]) => [key, +value.toFixed(3)]));
const flag = value => typeof value === "boolean" ? value : null;

export function motionObservation(bot) {
  const entity = bot.entity;
  const velocity = entity?.velocity;
  const flagsKey = bot.registry?.entitiesByName?.player?.metadataKeys?.indexOf("shared_flags");
  const flags = flagsKey >= 0 ? entity?.metadata?.[flagsKey] : undefined;


  return {
    on_ground: flag(entity?.onGround),
    velocity: velocity && [velocity.x, velocity.y, velocity.z].every(Number.isFinite)
      ? Object.fromEntries(Object.entries(xyz(velocity)).map(([key, value]) => [key, +(value * 20).toFixed(3)])) : null,
    velocity_units: "blocks_per_second",
    in_water: flag(entity?.isInWater), in_lava: flag(entity?.isInLava),
    on_fire: Number.isInteger(flags) ? (flags & 1) !== 0 : null,
    collided_horizontally: flag(entity?.isCollidedHorizontally),
    collided_vertically: flag(entity?.isCollidedVertically),
  };
}

function oxygenPoints(bot) {
  const airKey = bot.registry?.entitiesByName?.player?.metadataKeys?.indexOf("air_supply");
  const air = airKey >= 0 ? bot.entity?.metadata?.[airKey] : undefined;


  if (Number.isFinite(air)) return Math.max(0, Math.min(20, Math.round(air / 15)));
  if (bot.supportFeature?.("mcDataHasEntityMetadata")) return null;

  const level = bot.oxygenLevel;
  return Number.isFinite(level) && level >= 0 && level <= 20 ? level : null;
}
function customNameText(value) {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && ["object", "string"].includes(typeof parsed) ? customNameText(parsed) : value;
    } catch { return value; }
  }
  if (Array.isArray(value)) return value.map(customNameText).join("");
  if (!value || typeof value !== "object") return "";

  if (["compound", "string", "list"].includes(value.type)) return customNameText(value.value);
  if (value.text !== undefined || value.extra !== undefined)
    return customNameText(value.text) + customNameText(value.extra);
  return "";
}

const itemSummary = (item, slot, registry, includeEmptyEnchantments = false) => {
  if (!item) return null;
  const enchantments = itemEnchantments(item, registry);
  let customName, used;
  try { customName = customNameText(item.customName ?? item.componentMap?.get("custom_name")?.data ??
    item.nbt?.value?.display?.value?.Name?.value); } catch { /* Unsupported item getters are unknown. */ }
  try { used = item.durabilityUsed ?? item.componentMap?.get("damage")?.data ?? item.nbt?.value?.Damage?.value; }
  catch { /* Older item protocols may not expose durability. */ }
  const max = item.componentMap?.get("max_damage")?.data ?? item.maxDurability ?? registry?.items?.[item.type]?.maxDurability;
  return { name: item.name, count: item.count, item_ref: itemReference(item), ...(slot === undefined ? {} : { slot }),
    ...(potionKind(item) ? { potion: potionKind(item) } : {}),
    ...(customName ? { custom_name: customName } : {}),
    ...(Number.isFinite(max) && max > 0 && Number.isFinite(used)
      ? { durability: { remaining: Math.max(0, max - used), max } } : {}),
    ...(includeEmptyEnchantments || enchantments === null || enchantments.length ? { enchantments } : {}) };
};

// Adapted from Mindcraft's inventory aggregation (MIT; THIRD_PARTY_NOTICES.md).

export function inventoryObservation(bot, ready) {
  const slots = bot.inventory?.slots;
  const known = ready && Array.isArray(slots);
  const selected = Number.isInteger(bot.quickBarSlot) && bot.quickBarSlot >= 0 && bot.quickBarSlot < 9
    ? 36 + bot.quickBarSlot : null;
  const equipment = known ? {
    main_hand_known: known && selected !== null,
    main_hand_slot: known ? selected : null,
    main_hand: known && selected !== null ? itemSummary(slots[selected], selected, bot.registry, true) : null,
    ...Object.fromEntries([["off_hand", 45], ["head", 5], ["chest", 6], ["legs", 7], ["feet", 8]]
      .map(([name, slot]) => [name, known ? itemSummary(slots[slot], slot, bot.registry) : null])),
  } : null;
  const window_open = bot.currentWindow === undefined ? null : bot.currentWindow !== null;
  if (!known) return { inventory: { counts: null, occupied_slots: null, cursor: null, window_open }, equipment };
  const counts = {}, occupied = [];
  const count = item => {
    if (item?.name && item.count > 0) counts[item.name] = (counts[item.name] || 0) + item.count;
  };
  for (let slot = 1; slot < Math.min(slots.length, 46); slot++) {
    const item = slots[slot];
    count(item);
    if (item) occupied.push(itemSummary(item, slot, bot.registry));
  }

  const cursor = (bot.currentWindow || bot.inventory).selectedItem;
  count(cursor);
  return { inventory: { counts, occupied_slots: occupied, cursor: itemSummary(cursor, undefined, bot.registry), window_open }, equipment };
}

function eyeState(bot) {
  const entity = bot.entity;
  const poseKey = bot.registry?.entitiesByName?.player?.metadataKeys?.indexOf("pose");
  const poseId = poseKey >= 0 ? entity?.metadata?.[poseKey] : undefined;
  const pose = ({ 0: "standing", 1: "fall_flying", 2: "sleeping", 3: "swimming",
    4: "spin_attack", 5: "crouching" })[poseId] || (poseId === undefined
    ? entity?.type === "player" && poseKey >= 0 ? "standing" : "unknown"
    : `unknown_pose_${poseId}`);


  const supported = poseId === undefined || poseId === 0 || poseId === 5;
  const eyeHeight = supported ? finite(entity?.eyeHeight) : null;
  return { pose, eye_height: eyeHeight,
    yaw: finite(entity?.yaw), pitch: finite(entity?.pitch) };
}

function miningReach(bot) {
  const attribute = bot.entity?.attributes?.["minecraft:block_interaction_range"];
  if (!Number.isFinite(attribute?.value)) {
    const mode = bot.game?.gameMode;
    return { distance: mode === "creative" ? 5 : ["survival", "adventure", "spectator"].includes(mode) ? 4.5 : null,
      source: mode ? "vanilla_game_mode" : "unknown" };
  }
  let value = attribute.value;
  const modifiers = attribute.modifiers || [];
  for (const modifier of modifiers) if (modifier.operation === 0) value += modifier.amount;
  const base = value;
  for (const modifier of modifiers) if (modifier.operation === 1) value += base * modifier.amount;
  for (const modifier of modifiers) if (modifier.operation === 2) value *= 1 + modifier.amount;
  return { distance: Math.max(0, value), source: "server_attribute" };
}

function loadedColumn(bot, position, chunks) {
  if (!position || !bot.world?.getColumnAt ||
      !chunks.has(`${Math.floor(position.x / 16)},${Math.floor(position.z / 16)}`)) return null;
  const column = bot.world.getColumnAt(position);
  if (!column) return null;
  if (Number.isFinite(column.minY) && Number.isFinite(column.worldHeight) &&
      (position.y < column.minY || position.y >= column.minY + column.worldHeight)) return null;
  return column;
}

function knownBlock(bot, position, chunks) {
  if (!loadedColumn(bot, position, chunks)) return null;
  return bot.blockAt?.(position, false) ?? null;
}

export function biomeObservation(bot, chunks) {
  const position = bot.entity?.position;
  if (!loadedColumn(bot, position, chunks))
    return { id: null, name: null };
  const id = bot.world.getBiome?.(position);
  const biome = Number.isInteger(id) ? bot.registry?.biomes?.[id] : null;
  return biome?.name ? { id, name: biome.name } : { id: finite(id), name: null };
}

function direction(yaw, pitch) {
  return new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
}

function firstSurface(bot, origin, dir, chunks, maxDistance, renderChunks) {
  const iterator = new RaycastIterator(origin, dir, maxDistance);
  let cell = iterator.block;

  for (let step = 0; cell && step < maxDistance * 3 + 3; step++, cell = iterator.next()) {
    if (Math.abs(Math.floor(cell.x / 16) - Math.floor(origin.x / 16)) > renderChunks ||
        Math.abs(Math.floor(cell.z / 16) - Math.floor(origin.z / 16)) > renderChunks) return { status: "clear" };
    const block = knownBlock(bot, new Vec3(cell.x, cell.y, cell.z), chunks);
    if (!block || !Array.isArray(block.shapes)) return { status: "unknown" };
    const hit = iterator.intersect(block.shapes, block.position);
    if (!hit) continue;
    const offset = hit.pos.minus(origin), distance = offset.dot(dir);
    if (distance < -1e-6) return { status: "unknown" }; // Eye inside a solid surface.
    if (distance <= maxDistance + 1e-6)
      return { status: "hit", block, distance: Math.max(0, distance) };
  }
  return { status: "clear" };
}

export function blockReadiness(bot, block, distance, inventoryReady, reach, { ignoreState = false, dropRules = dropsWithTool } = {}) {
  const diggable = typeof block.diggable === "boolean" ? block.diggable : null;
  const selected = Number.isInteger(bot.quickBarSlot) && bot.quickBarSlot >= 0 && bot.quickBarSlot < 9
    ? 36 + bot.quickBarSlot : null;
  const knownInventory = inventoryReady && Array.isArray(bot.inventory?.slots);
  const handKnown = knownInventory && selected !== null;
  const hand = handKnown ? bot.inventory.slots[selected] : null;
  const requiresTool = block.harvestTools != null;
  const owned = knownInventory ? bot.inventory.slots.slice(1, 46).map((item, index) => ({ item, slot: index + 1 })) : null;
  const cursor = (bot.currentWindow || bot.inventory)?.selectedItem;
  if (owned && cursor) owned.push({ item: cursor, slot: "cursor" });
  const tools = owned?.filter(({ item }) => item && (/_(pickaxe|axe|shovel|hoe|sword)$/.test(item.name) || item.name === "shears" ||
    itemEnchantments(item, bot.registry)?.some(enchantment => enchantment.name === "silk_touch" && enchantment.level > 0))) || null;
  const candidates = tools?.map(({ item, slot }) => ({ slot, drops: dropRules(bot, block, item, { ignoreState }) }));
  const dropSlots = candidates?.filter(candidate => candidate.drops === "possible").map(candidate => candidate.slot);
  const unconfirmedSlots = candidates?.filter(candidate => candidate.drops === "unknown").map(candidate => candidate.slot);
  return {
    breakable: diggable,
    within_mining_range: reach === null ? null : distance <= reach,
    requires_tool_type_for_drops: requiresTool,
    drops_with_current_tool: diggable === false ? "none" : handKnown ? dropRules(bot, block, hand, { ignoreState }) : "unknown",
    owned_tools_for_drops: dropSlots ?? null,
    ...(unconfirmedSlots?.length ? { owned_tools_drops_unconfirmed: unconfirmedSlots } : {}),
    faster_tools_owned: owned ? [...new Set(owned.filter(({ item }) => item &&
      (bot.registry?.materials?.[block.material]?.[item.type] || 0) > 1).map(({ item }) => item.name))] : null,
  };
}

export function collectGameDetails(bot, { inventoryReady = false, chunks = new Set(), vision = null, dropRules, entities, reuseCandidates = false } = {}) {
  const inventory = inventoryObservation(bot, inventoryReady);
  const eye = eyeState(bot), position = bot.entity?.position;
  const validPosition = position && [position.x, position.y, position.z].every(Number.isFinite);
  const base = validPosition ? new Vec3(position.x, position.y, position.z) : null;
  const origin = base && eye.eye_height !== null ? base.offset(0, eye.eye_height, 0) : null;
  const reach = miningReach(bot);
  const canView = origin && eye.yaw !== null && eye.pitch !== null;
  const candidates = entities?.candidates(bot, reuseCandidates) || [];
  const sampled = canView ? vision?.sample(origin, eye, candidates,
    { position: base && xyz(base), dimension: bot.game?.dimension ?? null }) : null;
  const scene = sampled?.blocks_pending ? null : sampled;
  const past = !scene ? vision?.lastConfirmedView?.() : null;
  const camera = vision?.camera || DEFAULT_CAMERA;
  const maxDistance = scene?.camera.max_distance_blocks || camera.far_clip_blocks || camera.render_distance_chunks * 64;
  const ray = canView ? firstSurface(bot, origin, direction(eye.yaw, eye.pitch), chunks, maxDistance, camera.render_distance_chunks) : { status: "unknown" };
  const target = ray.block ? { name: ray.block.name, state_id: ray.block.stateId, properties: ray.block.getProperties?.() || {}, position: xyz(ray.block.position),
    relative: relativePosition(ray.block.position, origin, eye.yaw), distance: +ray.distance.toFixed(2),
    ...blockReadiness(bot, ray.block, ray.distance, inventoryReady, reach.distance, { dropRules }) } : null;
  const groups = (scene?.groups || []).map(({ sample_position, nearby, ...group }) => {
    const block = knownBlock(bot, new Vec3(sample_position.x, sample_position.y, sample_position.z), chunks);
    const { within_mining_range, ...tools } = block ? blockReadiness(bot, block, 0, inventoryReady, reach.distance, { ignoreState: true, dropRules }) : {};
    return { ...group, ...tools, nearby: nearby.map(hit => ({ ...hit,
      within_mining_range: reach.distance === null ? null : hit.distance <= reach.distance })) };
  });
  const bodyBlock = pos => {
    const block = pos ? knownBlock(bot, pos, chunks) : null;
    return block ? { name: block.name, position: xyz(block.position) } : null;
  };
  const effects = bot.entity?.effects;
  return {
    ...(entities?.collect(bot, candidates, sampled?.entity_results, canView ? origin : null, eye.yaw) || {}),
    self: {
      game_mode: bot.game?.gameMode ?? null,
      oxygen_bar: { filled: oxygenPoints(bot), capacity: 20 },
      status_effects: effects ? Object.values(effects).map(effect => ({
        id: effect.id, name: bot.registry?.effects?.[effect.id]?.name ?? null,
        level: Number.isFinite(effect.amplifier) ? effect.amplifier + 1 : null,


        ...(Number.isFinite(effect.duration) && bot.companionEffectStarts?.has(effect.id)
          ? { seconds_left: Math.max(0, Math.round(effect.duration / 20 - (Date.now() - bot.companionEffectStarts.get(effect.id)) / 1000)) } : {}),
      })) : null,
      ...inventory,
      motion: motionObservation(bot),
      view: eye,
    },
    world: {
      biome: biomeObservation(bot, chunks),
      body_blocks: { below_feet_block: bodyBlock(base?.offset(0, -0.01, 0)),
        feet_point_block: bodyBlock(base), eyes_point_block: bodyBlock(origin) },
    },
    block_view: {
      eye_position: origin ? rounded(origin) : null,
      direction: canView ? rounded(direction(eye.yaw, eye.pitch)) : null,
      camera: scene?.camera || null, nearby_distance_blocks: VIEW_DISTANCE,
      visibility_accuracy: "Screen sampling covers the whole camera FOV. Counts are sampled visible block cells. Small or thin distant surfaces may be missed.",
      relative_axes: "forward, right, up; block units from eyes; forward/right use horizontal facing",
      mining_reach: reach.distance, target,
      ...(ray.status === "unknown" ? { target_unavailable: "Target block cannot currently be confirmed." } : {}),
      ...(!scene ? { unavailable: "Visible blocks cannot currently be confirmed." }
        : scene.unconfirmed ? { unavailable: "Parts of the view cannot currently be confirmed." } : {}),
    },
    visible_blocks: scene ? groups : null,
    ...(past ? { last_confirmed_view: {
      kind: "past_block_view", captured_at: past.captured_at, age_seconds: past.age_seconds,
      dimension: past.dimension, position: past.position, eye_position: past.eye_position, heading: past.heading,
      world_changed_since_capture: past.world_changed_since_capture,
      partial: past.scene.unconfirmed === true,


      visible_blocks: past.scene.groups.map(({ sample_position, ...group }) => group),
    } } : {}),
  };
}
