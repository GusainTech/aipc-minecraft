




const keyOf = p => `${p.x},${p.y},${p.z}`;
const validPosition = p => p && [p.x, p.y, p.z].every(Number.isInteger);
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const copy = value => structuredClone(value);
const PLACERS = new Set(["player", "self"]);
const OWN_PLACEMENT = new Set(["block_change_after_placement", "block_change_after_navigation_place"]);

export class BlockKnowledge {
  constructor({ worldId = null, restored, now = Date.now, onChange = () => {}, maxBlocks = 20000, maxWorlds = 4, maxPlacements = 20000 } = {}) {
    this.worldId = worldId; this.now = now; this.onChange = onChange;
    this.maxBlocks = maxBlocks; this.maxWorlds = maxWorlds; this.maxPlacements = maxPlacements;
    this.worlds = new Map(); this.placements = new Map(); this.current = new Set(); this.dimension = null; this.observedAt = null;
    for (const world of (restored?.version === 1 && Array.isArray(restored.worlds) ? restored.worlds : []).slice(-maxWorlds)) {
      if (typeof world.world_id !== "string" || !world.world_id) continue;
      const blocks = new Map();
      for (const block of (Array.isArray(world.blocks) ? world.blocks : []).slice(-maxBlocks)) {
        if (!validPosition(block?.position) || typeof block.dimension !== "string" || !block.dimension ||
            typeof block.name !== "string" || !["direct_view", "self_interaction"].includes(block.source) || !validTime(block.last_seen_at)) continue;
        blocks.set(`${block.dimension}:${keyOf(block.position)}`, copy(block));
      }
      this.worlds.set(world.world_id, blocks);
      const placed = new Map();
      for (const record of (Array.isArray(world.placements) ? world.placements : []).slice(-maxPlacements)) {
        if (!validPosition(record?.position) || typeof record.dimension !== "string" || !record.dimension ||
            typeof record.name !== "string" || !PLACERS.has(record.by) || !validTime(record.at)) continue;
        placed.set(`${record.dimension}:${keyOf(record.position)}`, copy(record));
      }
      if (placed.size) this.placements.set(world.world_id, placed);
    }
  }



  recordPlacement({ dimension, position, name, by, built = false } = {}) {
    if (!this.worldId || !dimension || !validPosition(position)) return;
    const key = `${dimension}:${keyOf(position)}`;
    let placed = this.placements.get(this.worldId);
    if (name == null) {
      if (!placed?.delete(key)) return;
    } else {
      if (typeof name !== "string" || !PLACERS.has(by)) return;
      if (!placed) { placed = new Map(); this.placements.set(this.worldId, placed); }
      const previous = placed.get(key);

      const ownBuilt = by === "self" && (built === true || previous?.built === true && previous.name === name && previous.by === "self");
      if (previous?.name === name && previous.by === by && !!previous.built === ownBuilt) return;
      placed.delete(key);
      placed.set(key, { dimension, position: copy(position), name, by, ...(ownBuilt ? { built: true } : {}), at: new Date(this.now()).toISOString() });
      while (placed.size > this.maxPlacements) placed.delete(placed.keys().next().value);
    }
    this.onChange();
  }
  placedBy({ dimension, position } = {}) {
    if (!this.worldId || !dimension || !validPosition(position)) return null;
    return this.placements.get(this.worldId)?.get(`${dimension}:${keyOf(position)}`)?.by ?? null;
  }
  ownBuild({ dimension, position } = {}) {
    if (!this.worldId || !dimension || !validPosition(position)) return false;
    return this.placements.get(this.worldId)?.get(`${dimension}:${keyOf(position)}`)?.built === true;
  }
  recordInteraction({ dimension, block, basis, built = false } = {}) {
    if (!this.worldId || !dimension || !validPosition(block?.position) || typeof block.name !== "string") return;
    let records = this.worlds.get(this.worldId);
    if (!records) { records = new Map(); this.worlds.set(this.worldId, records); }
    const key = `${dimension}:${keyOf(block.position)}`;
    const fact = { dimension, position: copy(block.position), name: block.name,
      ...(Number.isInteger(block.state_id) ? { state_id: block.state_id } : {}),
      ...(block.properties && typeof block.properties === "object" ? { properties: copy(block.properties) } : {}),
      last_seen_at: new Date(this.now()).toISOString(), source: "self_interaction", basis };
    records.delete(key); records.set(key, fact); this.current.delete(key);
    while (records.size > this.maxBlocks) records.delete(records.keys().next().value);
    this.worlds.delete(this.worldId); this.worlds.set(this.worldId, records);
    while (this.worlds.size > this.maxWorlds) this.worlds.delete(this.worlds.keys().next().value);




    if (OWN_PLACEMENT.has(basis)) this.recordPlacement({ dimension, position: block.position, name: block.name, by: "self", built: built && basis === "block_change_after_placement" });
    this.onChange();
  }
  ingest({ dimension, blocks = [], observedAt } = {}) {
    this.current.clear(); this.dimension = dimension || null;
    this.observedAt = validTime(observedAt) ? observedAt : new Date(this.now()).toISOString();
    if (!this.worldId || !this.dimension) return;
    let records = this.worlds.get(this.worldId);
    if (!records) { records = new Map(); this.worlds.set(this.worldId, records); }
    let changed = false;
    for (const block of blocks) {
      if (!validPosition(block?.position) || typeof block.name !== "string") continue;
      const key = `${dimension}:${keyOf(block.position)}`;
      const fact = { dimension, position: copy(block.position), name: block.name,
        ...(Number.isInteger(block.state_id) ? { state_id: block.state_id } : {}),
        ...(block.properties && typeof block.properties === "object" ? { properties: copy(block.properties) } : {}),
        last_seen_at: this.observedAt, source: "direct_view" };
      records.delete(key); records.set(key, fact); this.current.add(key); changed = true;
    }
    while (records.size > this.maxBlocks) records.delete(records.keys().next().value);

    this.worlds.delete(this.worldId); this.worlds.set(this.worldId, records);
    while (this.worlds.size > this.maxWorlds) this.worlds.delete(this.worlds.keys().next().value);
    if (changed) this.onChange();
  }
  snapshot(dimension = this.dimension) {
    return { world_id: this.worldId, dimension: dimension || null, observed_at: this.observedAt,
      blocks: [...(this.worlds.get(this.worldId)?.values() || [])].filter(block => block.dimension === dimension)
        .map(block => ({ ...copy(block), currently_visible: dimension === this.dimension && this.current.has(`${dimension}:${keyOf(block.position)}`) })) };
  }
  export() {
    const ids = [...new Set([...this.worlds.keys(), ...this.placements.keys()])].slice(-this.maxWorlds);
    return { version: 1, worlds: ids.map(world_id => ({ world_id, blocks: [...(this.worlds.get(world_id)?.values() || [])].map(copy),
      ...(this.placements.get(world_id)?.size ? { placements: [...this.placements.get(world_id).values()].map(copy) } : {}) })) };
  }
}







const EMPTY = /^(air|cave_air|void_air|water|lava|short_grass|grass|tall_grass|fern|large_fern|snow|dead_bush|vine|seagrass|tall_seagrass)$/;
const FORMED = /^(ice|frosted_ice|obsidian|cobblestone|stone|basalt)$/;
const GROWN = /(_leaves|^fire|^soul_fire|^wheat|^carrots|^potatoes|^beetroots|^nether_wart|^cocoa|_stem|^sweet_berry_bush|^bamboo|^sugar_cane|^cactus|^kelp|^kelp_plant)$/;
export const PLACEMENT_REACH_BLOCKS = 6;
export function placementSeen(bot, previous, block) {
  if (!previous?.name || !block?.name || !block.position || previous.stateId === block.stateId) return null;
  if (/^(air|cave_air|void_air|water|lava)$/.test(block.name)) return { name: null };
  if (!EMPTY.test(previous.name) || GROWN.test(block.name)) return null;
  if (/^(water|lava)$/.test(previous.name) && FORMED.test(block.name)) return null;
  const center = block.position.offset(0.5, 0.5, 0.5);
  const player = Object.values(bot.entities || {}).some(entity => entity !== bot.entity && entity?.type === "player"
    && entity.position && entity.position.distanceTo(center) <= PLACEMENT_REACH_BLOCKS);
  return player ? { name: block.name, by: "player" } : null;
}
