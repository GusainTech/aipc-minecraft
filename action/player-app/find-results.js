








import { Vec3 } from "vec3";
import { droppedItemInfo } from "../../observation/player-app/dropped-item.js";
import { isVehicle, vehicleItemName } from "../../observation/player-app/entity-traits.js";

export const FIND_POLICY = Object.freeze({ nearby_names: 12, similar_names: 6, water_above_max_blocks: 16 });
const GROUPS = Object.freeze({
  boat: name => /(^|_)boat$|_raft$/.test(name),
  raft: name => /_raft$/.test(name),
  chest_boat: name => /(^|_)chest_boat$|_chest_raft$/.test(name),
});



export function entityFindName(entity, bot) {
  return entity?.type === "player" ? entity.username || "player" : vehicleItemName(entity, bot) || entity?.name || entity?.type || "unknown";
}
export function entityNameMatches(entity, names, bot) {
  if (!names.length) return true;
  const own = [entity.name, entity.username, droppedItemInfo(entity)?.name, isVehicle(entity.name) ? vehicleItemName(entity, bot) : null].filter(Boolean);
  return names.some(name => own.includes(name) || (isVehicle(entity.name) && GROUPS[name]?.(entity.name) === true));
}
const known = (bot, name) => Boolean(bot.registry?.entitiesByName?.[name] || bot.registry?.itemsByName?.[name] || GROUPS[name]
  || name === "item" || Object.hasOwn(bot.players || {}, name));
function similarNames(bot, name) {
  const words = name.split(/[_\s]+/).filter(word => word.length > 2);
  return Object.keys(bot.registry?.entitiesByName || {}).filter(entity => entity !== name
    && (entity.includes(name) || name.includes(entity) || words.some(word => entity.split("_").includes(word))))
    .sort((a, b) => a.length - b.length).slice(0, FIND_POLICY.similar_names);
}


export function findMissHelp(bot, names, center, radius) {
  const unknown = Object.fromEntries(names.filter(name => !known(bot, name)).map(name => [name, similarNames(bot, name)]));
  const counts = new Map();
  for (const entity of Object.values(bot.entities || {})) {
    const p = entity.position;
    if (entity === bot.entity || !p || entity.isValid === false || Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z) > radius) continue;
    const name = entityFindName(entity, bot);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const nearby = Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, FIND_POLICY.nearby_names));
  const parts = [];
  for (const [name, close] of Object.entries(unknown))
    parts.push(`"${name}" is not an entity name${close.length ? `; close names: ${close.join(", ")}` : ""}.`);
  if (Object.keys(nearby).length) parts.push(`Within that radius I can find: ${Object.entries(nearby).map(([name, count]) => `${name} (${count})`).join(", ")}.`);
  return { sentence: parts.join(" "), details: { ...(Object.keys(unknown).length ? { unknown_names: unknown } : {}), nearby_names: nearby } };
}

const WATERY = new Set(["water", "bubble_column", "kelp", "kelp_plant", "seagrass", "tall_seagrass"]);
const watery = block => Boolean(block && (WATERY.has(block.name) || block.getProperties?.()?.waterlogged === true));


export function waterAboveBlocks(bot, position) {
  let count = 0;
  for (; count < FIND_POLICY.water_above_max_blocks; count++) {
    const block = bot.blockAt?.(new Vec3(position.x, position.y + 1 + count, position.z));
    if (!block) return count || null;
    if (!watery(block)) break;
  }
  return count;
}
