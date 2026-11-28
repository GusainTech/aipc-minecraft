









export const DYE_COLORS = Object.freeze(["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray",
  "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"]);



const BUILT_IN = Object.freeze({

  cat_variant: ["tabby", "black", "red", "siamese", "british_shorthair", "calico", "persian", "ragdoll", "white", "jellie", "all_black"],
  frog_variant: ["temperate", "warm", "cold"],
  villager_type: ["desert", "jungle", "plains", "savanna", "snow", "swamp", "taiga"],
  villager_profession: ["none", "armorer", "butcher", "cartographer", "cleric", "farmer", "fisherman", "fletcher",
    "leatherworker", "librarian", "mason", "nitwit", "shepherd", "toolsmith", "weaponsmith"],
});
const SYNCED_SINCE = Object.freeze({ cat_variant: "1.21.5", frog_variant: "1.21.5" });
const HORSE_COLORS = ["white", "creamy", "chestnut", "brown", "black", "gray", "dark_brown"];
const HORSE_MARKINGS = ["none", "white_stockings", "white_field", "white_dots", "black_dots"];
const LLAMA_VARIANTS = ["creamy", "white", "brown", "gray"];
const RABBIT_TYPES = { 0: "brown", 1: "white", 2: "black", 3: "white_splotched", 4: "gold", 5: "salt_and_pepper", 99: "killer_bunny" };
const FOX_TYPES = ["red", "snow"];
const PARROT_VARIANTS = ["red_blue", "blue", "green", "yellow_blue", "gray"];
const AXOLOTL_VARIANTS = ["lucy", "wild", "gold", "cyan", "blue"];
const MOOSHROOM_TYPES = ["red", "brown"];
const PANDA_GENES = ["normal", "lazy", "worried", "playful", "brown", "weak", "aggressive"];
const VILLAGER_LEVELS = [null, "novice", "apprentice", "journeyman", "expert", "master"];
const FISH_PATTERNS = [["kob", "sunstreak", "snooper", "dasher", "brinely", "spotty"], ["flopper", "stripey", "glitter", "blockfish", "betty", "clayfish"]];
const BOAT_WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "cherry", "dark_oak", "mangrove", "bamboo"];
const TAMEABLE = new Set(["wolf", "cat", "parrot"]);

const DRAGON_PHASES = ["circling", "strafing_player", "landing_approach", "landing", "taking_off", "perched_breathing",
  "perched_looking", "perched_attacking", "charging_player", "dying", "hovering"];
const HORSES = new Set(["horse", "donkey", "mule", "llama", "trader_llama", "skeleton_horse", "zombie_horse", "camel"]);



export const isVehicle = name => typeof name === "string" && /(^|_)boat$|_raft$|(^|_)minecart$/.test(name);



export function recordRegistry(bot, packet) {
  const id = typeof packet?.id === "string" ? packet.id.replace(/^minecraft:/, "") : null;
  if (!bot || !id || !Array.isArray(packet.entries)) return;
  bot.companionRegistries ||= {};
  bot.companionRegistries[id] = packet.entries.map(entry => typeof entry?.key === "string" ? entry.key.replace(/^minecraft:/, "") : null);
}
function registryName(bot, registry, id) {
  if (!Number.isInteger(id) || id < 0) return null;
  const synced = bot?.companionRegistries?.[registry];
  if (synced) return synced[id] ?? null;
  const since = SYNCED_SINCE[registry];

  if (since && bot?.registry?.version?.[">="]?.(since)) return null;
  return BUILT_IN[registry]?.[id] ?? null;
}
const listed = (list, value) => Number.isInteger(value) ? list[value] ?? null : null;




const metadataReader = (entity, bot) => {
  const keys = bot?.registry?.entitiesByName?.[entity?.name || entity?.type]?.metadataKeys || [];
  return (name, fallback) => {
    const key = keys.indexOf(name);
    if (key < 0) return undefined;
    const value = entity?.metadata?.[key];
    return value === undefined ? fallback : value;
  };
};
const uuidText = value => typeof value === "string" ? value.toLowerCase().replace(/-/g, "") : null;
function ownerName(bot, uuid) {
  const id = uuidText(uuid);
  if (!id) return null;
  if (uuidText(bot?.entity?.uuid) === id || uuidText(bot?.player?.uuid) === id) return "you";
  const player = Object.entries(bot?.players || {}).find(([, value]) => uuidText(value?.uuid) === id);
  return player ? player[0] : "another_player";
}
function customName(entity) {
  try {
    const name = entity?.getCustomName?.();
    const text = name == null ? "" : String(name.toString?.() ?? name).trim();
    return text && text !== "[object Object]" ? text.slice(0, 48) : null;
  } catch { return null; }
}
function equipmentNames(entity) {
  return [...new Set((entity?.equipment || []).map(item => item?.name).filter(name => typeof name === "string" && name !== "air"))];
}



export function entityTraits(entity, bot) {
  const name = entity?.name || entity?.type;
  if (!entity || entity.type === "player" || name === "item" || name === "player") return null;
  const value = metadataReader(entity, bot), traits = {};
  const set = (key, item) => { if (item !== null && item !== undefined) traits[key] = item; };
  const custom = customName(entity);
  if (custom) traits.custom_name = custom;
  const worn = equipmentNames(entity);
  if (name === "sheep") {
    const wool = value("wool", 0);
    if (Number.isInteger(wool)) { traits.wool_color = DYE_COLORS[wool & 15]; traits.sheared = (wool & 16) !== 0; }
  }
  if (TAMEABLE.has(name)) {
    const flags = value("flags", 0);
    if (Number.isInteger(flags)) {
      traits.tamed = (flags & 4) !== 0;
      if (traits.tamed) traits.sitting = (flags & 1) !== 0;
    }
    const owner = ownerName(bot, value("owneruuid"));
    if (owner) traits.owner = owner;
    if (traits.tamed && name !== "parrot") set("collar_color", listed(DYE_COLORS, value("collar_color", 14)));
  }
  if (name === "cat") set("variant", registryName(bot, "cat_variant", value("variant")));
  if (name === "wolf") {
    set("variant", registryName(bot, "wolf_variant", value("variant")));

    const left = value("remaining_anger_time"), end = Number(value("anger_end_time"));
    if (Number.isInteger(left) && left > 0 || Number.isFinite(end) && end > 0 && Number.isFinite(bot?.time?.age) && end > bot.time.age)
      traits.angry = true;
  }
  if (name === "parrot") set("variant", listed(PARROT_VARIANTS, value("variant", 0)));
  for (const kind of ["frog", "pig", "cow", "chicken"])
    if (name === kind && value("variant") !== undefined) set("variant", registryName(bot, `${kind}_variant`, value("variant")));
  if (HORSES.has(name)) {
    const flags = value("flags", 0);
    if (Number.isInteger(flags)) {
      traits.tamed = (flags & 2) !== 0;

      if (flags & 4 && !bot?.registry?.version?.[">="]?.("1.21.5")) traits.saddled = true;
    }
    if (name === "horse") {
      const coat = value("type_variant", 0);
      if (Number.isInteger(coat)) { set("color", listed(HORSE_COLORS, coat & 255)); set("markings", listed(HORSE_MARKINGS, (coat >> 8) & 255)); }
    }
    if (["llama", "trader_llama"].includes(name)) {
      set("variant", listed(LLAMA_VARIANTS, value("variant", 0)));
      const carpet = value("swag");
      if (Number.isInteger(carpet) && carpet >= 0) set("carpet_color", listed(DYE_COLORS, carpet));
    }
    if (value("chest") === true) traits.chest = true;
  }
  if (["pig", "strider"].includes(name) && value("saddle") === true) traits.saddled = true;
  if (worn.includes("saddle")) traits.saddled = true;
  const armor = worn.filter(item => item !== "saddle" && (/_horse_armor$|^wolf_armor$|_carpet$/.test(item)));
  if (armor.length) traits.body_armor = armor[0];
  if (name === "rabbit") set("variant", RABBIT_TYPES[value("type", 0)] ?? null);
  if (name === "fox") set("variant", listed(FOX_TYPES, value("type", 0)));
  if (name === "axolotl") set("variant", listed(AXOLOTL_VARIANTS, value("variant", 0)));
  if (name === "mooshroom") {
    const type = value("type", 0);
    set("variant", typeof type === "string" ? type : listed(MOOSHROOM_TYPES, type));
  }
  if (name === "goat") {
    const left = value("has_left_horn", true), right = value("has_right_horn", true);
    if (typeof left === "boolean" && typeof right === "boolean") traits.horns = Number(left) + Number(right);
  }
  if (name === "panda") {
    const main = listed(PANDA_GENES, value("main_gene", 0)), hidden = listed(PANDA_GENES, value("hidden_gene", 0));

    if (main) traits.personality = ["brown", "weak"].includes(main) && hidden !== main ? "normal" : main;
  }
  if (name === "tropical_fish") {
    const variant = value("type_variant", 0);
    if (Number.isInteger(variant)) {
      set("pattern", FISH_PATTERNS[variant & 255]?.[(variant >> 8) & 255] ?? null);
      set("base_color", listed(DYE_COLORS, (variant >> 16) & 255));
      set("pattern_color", listed(DYE_COLORS, (variant >> 24) & 255));
    }
  }
  if (["villager", "zombie_villager"].includes(name)) {

    const data = value("villager_data", { villagerType: 2, villagerProfession: 0, level: 1 });
    if (data && typeof data === "object") {
      set("profession", registryName(bot, "villager_profession", data.villagerProfession));
      set("level", listed(VILLAGER_LEVELS, data.level));
      set("biome_type", registryName(bot, "villager_type", data.villagerType));
    }
  }
  if (["boat", "chest_boat"].includes(name)) {

    const wood = listed(BOAT_WOODS, value("type", 0));
    if (wood) traits.wood = wood;
  }
  if (name === "goat" && value("is_screaming_goat") === true) traits.screaming = true;



  if (name === "ender_dragon") {
    const phase = DRAGON_PHASES[value("phase")];
    if (phase) { traits.phase = phase; if (["landing", "perched_breathing", "perched_looking", "perched_attacking"].includes(phase)) traits.perched = true; }
  }
  if (name === "enderman" && value("creepy") === true) traits.angry = true;
  if (name === "area_effect_cloud") {
    const particle = value("particle"), id = particle?.particleId ?? particle?.type ?? particle;
    const kind = typeof id === "number" ? bot?.registry?.particles?.[id]?.name : typeof id === "string" ? id.replace(/^minecraft:/, "") : null;
    if (kind) traits.particle = kind;
    if (kind === "dragon_breath") traits.dragon_breath = true;
    if (Number.isFinite(value("radius"))) traits.radius = +value("radius").toFixed(1);
  }
  return Object.keys(traits).length ? traits : null;
}



export function vehicleItemName(entity, bot) {
  const name = entity?.name;
  if (!isVehicle(name)) return null;
  if (!["boat", "chest_boat"].includes(name)) return name;
  const wood = entityTraits(entity, bot)?.wood;
  if (!wood) return null;
  if (wood === "bamboo") return name === "boat" ? "bamboo_raft" : "bamboo_chest_raft";
  return `${wood}_${name}`;
}


export function seatOf(entity) {
  const vehicle = entity?.vehicle;
  if (!vehicle) return null;
  const index = (vehicle.passengers || []).indexOf(entity);
  return index === 0 ? "driver" : index > 0 ? "passenger" : null;
}
const riderName = (rider, bot) => rider === bot?.entity ? "you" : rider?.username
  || Object.entries(bot?.players || {}).find(([, player]) => player.entity === rider)?.[0] || rider?.name || null;

export function ridingInfo(entity, bot) {
  const vehicle = entity?.vehicle;
  if (!vehicle) return null;
  return { entity_id: vehicle.id ?? null, type: vehicle.name || vehicle.type || null, seat: seatOf(entity) };
}

export function selfRiding(bot) {
  const vehicle = bot?.vehicle;
  if (!vehicle) return null;
  const riders = (vehicle.passengers || []).filter(Boolean), index = riders.findIndex(rider => rider === bot.entity || rider.id === bot.entity?.id);
  const others = riders.filter((rider, at) => at !== index).map(rider => ({ entity_id: rider.id ?? null, name: riderName(rider, bot) }));
  return { entity_id: vehicle.id ?? null, type: vehicle.name || vehicle.type || null, seat: index === 0 ? "driver" : index > 0 ? "passenger" : null,
    ...(others.length ? { with: others } : {}) };
}

export function passengersOf(entity, bot) {
  const riders = (entity?.passengers || []).filter(Boolean);
  return riders.length ? riders.map(rider => ({ entity_id: rider.id ?? null, name: riderName(rider, bot) })) : null;
}
