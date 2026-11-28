import prismarineBlock from "prismarine-block";

const AIR = new Set(["air", "cave_air", "void_air"]);
const SOURCES = new Set(["direct_view", "self_interaction"]);
const coordinates = p => p && [p.x, p.y, p.z].every(Number.isInteger);
const key = p => `${p.x},${p.y},${p.z}`;
const clone = value => JSON.parse(JSON.stringify(value));
const blocksByRegistry = new WeakMap();

export function knowledgeAvailable(snapshot, dimension) {
  return !!snapshot && Array.isArray(snapshot.blocks) && typeof dimension === "string" && snapshot.dimension === dimension;
}

function records(snapshot, dimension) {
  if (!knowledgeAvailable(snapshot, dimension)) return [];
  const byPosition = new Map();
  for (const record of snapshot.blocks) {
    if (!SOURCES.has(record?.source) || !coordinates(record.position) || typeof record.name !== "string"
      || !Number.isFinite(Date.parse(record.last_seen_at))) continue;
    const previous = byPosition.get(key(record.position));
    if (previous && Date.parse(previous.last_seen_at) > Date.parse(record.last_seen_at)) continue;
    byPosition.set(key(record.position), record);
  }
  return [...byPosition.values()];
}

function describe(record) {
  return {
    position: { ...record.position }, name: record.name,
    ...(Number.isInteger(record.state_id) ? { state_id: record.state_id } : {}),
    ...(record.properties && typeof record.properties === "object" ? { properties: clone(record.properties) } : {}),
    knowledge: { kind: record.source === "direct_view" && record.currently_visible === true ? "current_view" : "last_seen", last_seen_at: record.last_seen_at, source: record.source },
  };
}

export function knowledgeBlock(snapshot, position, { dimension } = {}) {
  if (!coordinates(position)) return null;
  const record = records(snapshot, dimension).find(r => key(r.position) === key(position));
  return record ? describe(record) : null;
}

export function knowledgeBlocks(snapshot, { dimension, center, radius, names = [], limit = 64 } = {}) {
  const distance = p => Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z);
  return records(snapshot, dimension).filter(r => !AIR.has(r.name) && (!names.length || names.includes(r.name)) && distance(r.position) <= radius)
    .sort((a, b) => Number(b.source === "direct_view" && b.currently_visible === true) - Number(a.source === "direct_view" && a.currently_visible === true)
      || distance(a.position) - distance(b.position)).slice(0, limit).map(describe);
}

export function knowledgeTerrain(snapshot, { dimension, center, radius = 8, limit = 25, registry } = {}) {
  let side = Math.min(2 * radius + 1, Math.floor(Math.sqrt(limit)));
  if (side % 2 === 0) side--;
  const offsets = side <= 1 ? [0] : [...new Set(Array.from({ length: side }, (_, i) => Math.round(-radius + i * 2 * radius / (side - 1))))];
  const vertical = Math.max(4, radius), minY = Math.floor(center.y) - vertical, maxY = Math.floor(center.y) + vertical;
  const visibleOrPast = records(snapshot, dimension), columns = [];
  let Block = blocksByRegistry.get(registry);
  if (!Block) { Block = prismarineBlock(registry); blocksByRegistry.set(registry, Block); }
  for (const dx of offsets) for (const dz of offsets) {
    const x = Math.floor(center.x) + dx, z = Math.floor(center.z) + dz;
    const cells = visibleOrPast.filter(r => r.position.x === x && r.position.z === z && r.position.y >= minY && r.position.y <= maxY)
      .sort((a, b) => b.position.y - a.position.y);
    const surfaces = [], fluids = [];
    for (const record of cells) {
      const support = describe(record);
      if (["water", "lava"].includes(record.name)) { fluids.push({ ...support, surface_confirmed: false }); continue; }
      if (!Number.isInteger(record.state_id)) continue;
      const block = Block.fromStateId(record.state_id, 0);
      if (block.name !== record.name) continue;


      const tops = block.shapes.filter(s => s[0] < .8 && s[3] > .2 && s[2] < .8 && s[5] > .2).map(s => s[4]);
      if (!tops.length) continue;
      surfaces.push({ feet_position: { x: x + .5, y: record.position.y + Math.max(...tops), z: z + .5 }, support,
        surface_kind: "geometric_candidate_from_observed_block", top_visibility_confirmed: false,
        headroom_clear: null, blocked_by: [], medium: null, known_hazards: [], locally_clear_standing_position: null,
        knowledge: support.knowledge });
    }
    columns.push({ x, z, observed_blocks: cells.map(describe), unknown_blocks: Math.max(0, maxY - minY + 1 - cells.length),
      surfaces: surfaces.slice(0, 2), surfaces_saturated: surfaces.length > 2, fluid_surfaces: fluids.slice(0, 2), fluids_saturated: fluids.length > 2 });
  }
  return { center: { ...center }, radius, only_loaded: false, columns,
    coverage: { method: "uniform_xz_grid_of_direct_view_records", scope: "current_view_and_verified_history", sampled_columns: columns.length,
      offsets, vertical_bounds: { min_y: minY, max_y: maxY }, unknown_cells_are_not_air: true,
      historical_records_are_not_current: true, route_reachability_checked: false, standing_clearance_checked: false } };
}
