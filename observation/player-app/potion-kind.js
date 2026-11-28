




const POTIONS = Object.freeze(["water", "mundane", "thick", "awkward", "night_vision", "long_night_vision", "invisibility", "long_invisibility",
  "leaping", "long_leaping", "strong_leaping", "fire_resistance", "long_fire_resistance", "swiftness", "long_swiftness", "strong_swiftness",
  "slowness", "long_slowness", "strong_slowness", "turtle_master", "long_turtle_master", "strong_turtle_master", "water_breathing",
  "long_water_breathing", "healing", "strong_healing", "harming", "strong_harming", "poison", "long_poison", "strong_poison", "regeneration",
  "long_regeneration", "strong_regeneration", "strength", "long_strength", "strong_strength", "weakness", "long_weakness", "luck",
  "slow_falling", "long_slow_falling", "wind_charged", "weaving", "oozing", "infested"]);
export const POTION_ITEMS = Object.freeze(["potion", "splash_potion", "lingering_potion"]);
export function potionKind(item) {
  if (!item || !POTION_ITEMS.includes(item.name)) return null;
  let data = null;
  try { data = item.componentMap?.get?.("potion_contents")?.data ?? null; } catch { data = null; }
  const id = data?.potionId ?? data?.potion_id ?? data?.potion;
  if (typeof id === "string") return id.replace(/^minecraft:/, "");
  if (Number.isInteger(id) && (data.hasPotionId ?? true)) return POTIONS[id] ?? null;
  const nbt = item.nbt?.value?.Potion?.value;
  return typeof nbt === "string" ? nbt.replace(/^minecraft:/, "") : null;
}
export const firesResistance = kind => kind === "fire_resistance" || kind === "long_fire_resistance";
