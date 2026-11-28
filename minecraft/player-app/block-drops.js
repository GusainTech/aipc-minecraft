import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { minecraftDirectory } from "./minecraft-block-models.js";

const tablesByVersion = new Map();
const plainName = value => value?.replace(/^minecraft:/, "");
const all = values => values.includes(false) ? false : values.includes(null) ? null : true;
const any = values => values.includes(true) ? true : values.includes(null) ? null : false;

function installedTables(version) {
  if (tablesByVersion.has(version)) return tablesByVersion.get(version);
  const tables = new Map();
  try {
    const files = unzipSync(fs.readFileSync(path.join(minecraftDirectory(), "versions", version, `${version}.jar`)),
      { filter: entry => /^data\/minecraft\/loot_table\/blocks\/.*\.json$/.test(entry.name) });
    for (const [file, bytes] of Object.entries(files))
      tables.set(file.split("/").at(-1).replace(/\.json$/, ""), JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch { /* Missing vanilla assets are unknown, not proof of no drops. */ }
  tablesByVersion.set(version, tables);
  return tables;
}

export function itemEnchantments(item, registry) {
  if (!item) return [];
  try {

    const raw = item.enchants ?? item.componentMap?.get("enchantments")?.data ?? [];
    const list = Array.isArray(raw) ? raw : raw.enchantments;
    if (!Array.isArray(list)) return null;
    const result = list.map(enchantment => ({
      name: typeof enchantment.name === "string" ? plainName(enchantment.name)
        : registry.enchantments?.[enchantment.id]?.name ?? null,
      level: enchantment.lvl ?? enchantment.level ?? null,
    }));
    return result.some(value => !value.name || !Number.isFinite(value.level)) ? null : result;
  } catch { return null; }
}

function matchTool(predicate, item, registry) {
  const results = [];
  if (predicate.items) {
    const names = Array.isArray(predicate.items) ? predicate.items : [predicate.items];
    results.push(names.some(name => name.startsWith("#")) ? null
      : names.some(name => plainName(name) === item?.name));
  }
  for (const [key, expectations] of Object.entries(predicate.predicates || {})) {
    if (key !== "minecraft:enchantments" || !Array.isArray(expectations)) { results.push(null); continue; }
    const enchants = itemEnchantments(item, registry);
    for (const expected of expectations) {
      const names = Array.isArray(expected.enchantments) ? expected.enchantments : [expected.enchantments];
      if (!enchants || names.some(name => typeof name !== "string" || name.startsWith("#"))) { results.push(null); continue; }
      const level = Math.max(0, ...enchants.filter(enchantment => names.map(plainName).includes(enchantment.name)).map(enchantment => enchantment.level));
      const range = typeof expected.levels === "number" ? { min: expected.levels, max: expected.levels } : expected.levels || { min: 1 };
      results.push(level >= (range.min ?? 1) && level <= (range.max ?? Infinity));
    }
  }
  if (Object.keys(predicate).some(key => !["items", "predicates"].includes(key))) results.push(null);
  return all(results);
}

function condition(value, context) {
  switch (value.condition) {
    case "minecraft:survives_explosion": return true; // Normal player breaking, no explosion.
    case "minecraft:match_tool": return matchTool(value.predicate || {}, context.item, context.registry);
    case "minecraft:any_of": return any(value.terms.map(term => condition(term, context)));
    case "minecraft:inverted": {
      const result = condition(value.term, context); return result === null ? null : !result;
    }
    case "minecraft:block_state_property": {

      const properties = context.ignoreState ? null : context.block.getProperties?.();
      if (!properties) return null;
      if (plainName(value.block) !== context.block.name) return false;
      return Object.entries(value.properties || {}).every(([key, expected]) => String(properties[key]) === String(expected));
    }
    case "minecraft:random_chance": return value.chance === 0 ? false : value.chance === 1 ? true : null;
    case "minecraft:table_bonus": return value.chances.every(chance => chance === 0) ? false
      : value.chances.every(chance => chance === 1) ? true : null;
    default: return null; // Entity/location predicates require information not collected here.
  }
}
const conditions = (values, context) => all((values || []).map(value => condition(value, context)));
function positiveCount(value) {
  if (typeof value === "number") return value > 0;
  if (value?.type === "minecraft:uniform") return value.max > 0;
  if (value?.type === "minecraft:binomial") return value.n > 0 && value.p > 0;
  return null;
}
function functions(values, context) {
  return all((values || []).map(value => {
    const gate = conditions(value.conditions, context);
    if (gate !== true) return gate === false ? true : null;
    switch (value.function) {
      case "minecraft:set_count": return value.add ? null : positiveCount(value.count);
      case "minecraft:limit_count": return value.limit?.max === 0 ? false : true;
      case "minecraft:explosion_decay":
      case "minecraft:apply_bonus":
      case "minecraft:copy_components":
      case "minecraft:copy_state": return true;
      default: return null;
    }
  }));
}
function entryContents(entry, context) {
  if (entry.type === "minecraft:item") return entry.name ? functions(entry.functions, context) : null;
  if (entry.type !== "minecraft:alternatives") return null;
  const children = entry.children || [];
  const visit = index => {
    if (index >= children.length) return false;
    const child = children[index], gate = conditions(child.conditions, context);
    if (gate === false) return visit(index + 1);
    const result = entryContents(child, context);
    if (gate === true) return result;
    const later = visit(index + 1);
    return result === later ? result : null;
  };
  return all([visit(0), functions(entry.functions, context)]);
}



export function dropsWithTool(bot, block, item, { ignoreState = false, table } = {}) {
  if (block.diggable === false || ["creative", "spectator"].includes(bot.game?.gameMode)) return "none";
  if (typeof block.canHarvest !== "function") return "unknown";
  if (!block.canHarvest(item?.type ?? null)) return "none";
  const loot = table === undefined ? installedTables(bot.companionGameVersion || bot.registry?.version?.minecraftVersion).get(block.name) : table;
  if (!loot?.pools) return "unknown";
  const context = { item, registry: bot.registry, block, ignoreState };
  const result = all([functions(loot.functions, context), any(loot.pools.map(pool => all([
    positiveCount(pool.rolls), conditions(pool.conditions, context), functions(pool.functions, context),
    any((pool.entries || []).filter(entry => (entry.weight ?? 1) > 0)
      .map(entry => all([conditions(entry.conditions, context), entryContents(entry, context)]))),
  ])))]);
  return result === null ? "unknown" : result ? "possible" : "none";
}
