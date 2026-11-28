import { filterObservation } from "./observation-settings.js";
const cell = position => position ? { x: position.x, y: position.y, z: position.z } : null;
const relative = position => position ? { forward: position.forward, right: position.right, up: position.up } : null;
function historicalBlocks(blocks) {
  return blocks.map(block => ({
    name: block.name, visible_count: block.visible_count,
    nearby: block.nearby.map(hit => ({ relative: relative(hit.relative), world_cell: cell(hit.position), surface_distance: hit.distance })),
    distant: block.distant.map(part => ({
      screen_region: part.screen_region, count: part.count,
      surface_distance_range: { min: part.distance_range[0], max: part.distance_range[1] },
      representative: { relative: relative(part.representative?.relative), world_cell: cell(part.representative?.position) },
    })),
  }));
}
export const BLOCK_TOOL_FIELDS = Object.freeze([
  "breakable", "requires_tool_type_for_drops", "drops_with_current_tool",
  "owned_tools_for_drops", "owned_tools_drops_unconfirmed", "faster_tools_owned",
]);




export function modelObservation(value) {
  if (value && Object.hasOwn(value, "entity_candidates")) {
    const { entity_candidates, ...modelValue } = value;
    value = modelValue;
  }
  value = filterObservation(value);
  if (value?.world?.body_blocks && Object.values(value.world.body_blocks).some(block => block != null && typeof block !== "string"))
    value = { ...value, world: { ...value.world,
    body_blocks: Object.fromEntries(Object.entries(value.world.body_blocks).map(([key, block]) =>
      [key, typeof block === "string" ? block : block?.name ?? null])) } };
  const past = value?.last_confirmed_view;
  if (past?.visible_blocks?.some(block => block.nearby.some(hit => hit.position) || block.distant.some(part => part.representative?.position)))
    value = { ...value, last_confirmed_view: { ...past, visible_blocks: historicalBlocks(past.visible_blocks) } };
  if (!value?.block_view || value.block_view.tool_profiles) return value;
  const { eye_position, direction, camera, relative_axes, ...view } = value.block_view;
  const profiles = {}, profileIds = new Map();
  const profileFor = block => {
    const profile = Object.fromEntries(BLOCK_TOOL_FIELDS.filter(key => key in block).map(key => [key, block[key]]));
    const signature = JSON.stringify(profile);
    if (!profileIds.has(signature)) {
      const base = profile.breakable === false ? "cannot_break"
        : profile.drops_with_current_tool === "none" ? "break_only"
        : profile.drops_with_current_tool === "possible" ? "drops_possible" : "drops_unknown";
      let name = base, suffix = 2;
      while (name in profiles) name = `${base}_${suffix++}`;
      profileIds.set(signature, name); profiles[name] = profile;
    }
    return profileIds.get(signature);
  };
  const { target, ...rest } = view;
  const visible = value.visible_blocks == null ? null : value.visible_blocks.map(block => ({
    name: block.name, visible_count: block.visible_count, tool_profile: profileFor(block),
    nearby: block.nearby.map(hit => ({
      relative: relative(hit.relative), world_cell: cell(hit.position),
      surface_distance: hit.distance, within_mining_range: hit.within_mining_range,
    })),
    distant: block.distant.map(part => ({
      screen_region: part.screen_region, count: part.count,
      surface_distance_range: { min: part.distance_range[0], max: part.distance_range[1] },
      representative: {
        relative: relative(part.representative?.relative), world_cell: cell(part.representative?.position),
      },
    })),
  }));
  const aimed = target ? {
    name: target.name, relative: relative(target.relative), world_cell: cell(target.position),
    surface_distance: target.distance, within_mining_range: target.within_mining_range,
    tool_profile: profileFor(target),
  } : null;
  return {
    ...value,
    world: value.world,
    block_view: {
      ...rest, target: aimed, units: "blocks",
      tool_profiles: profiles,
    },
    visible_blocks: visible,
  };
}
