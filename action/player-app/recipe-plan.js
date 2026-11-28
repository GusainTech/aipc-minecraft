




import { CRAFT_PLAN_POLICY } from "../gameplay-policy.js";
import { knowledgeBlocks } from "./block-knowledge.js";





const SMELTING = Object.freeze({
  iron_ingot: { inputs: ["raw_iron", "iron_ore", "deepslate_iron_ore"], kind: "ore" },
  gold_ingot: { inputs: ["raw_gold", "gold_ore", "deepslate_gold_ore", "nether_gold_ore"], kind: "ore" },
  copper_ingot: { inputs: ["raw_copper", "copper_ore", "deepslate_copper_ore"], kind: "ore" },
  netherite_scrap: { inputs: ["ancient_debris"], kind: "ore" },
  charcoal: { inputs: "wood", kind: "other" },
  glass: { inputs: ["sand", "red_sand"], kind: "other" },
  stone: { inputs: ["cobblestone"], kind: "other" },
  smooth_stone: { inputs: ["stone"], kind: "other" },
  deepslate: { inputs: ["cobbled_deepslate"], kind: "other" },
  brick: { inputs: ["clay_ball"], kind: "other" },
  terracotta: { inputs: ["clay"], kind: "other" },
  nether_brick: { inputs: ["netherrack"], kind: "other" },
  smooth_sandstone: { inputs: ["sandstone"], kind: "other" },
  smooth_red_sandstone: { inputs: ["red_sandstone"], kind: "other" },
  smooth_quartz: { inputs: ["quartz_block"], kind: "other" },
  smooth_basalt: { inputs: ["basalt"], kind: "other" },
  cracked_stone_bricks: { inputs: ["stone_bricks"], kind: "other" },
  green_dye: { inputs: ["cactus"], kind: "other" },
  lime_dye: { inputs: ["sea_pickle"], kind: "other" },
  sponge: { inputs: ["wet_sponge"], kind: "other" },
  popped_chorus_fruit: { inputs: ["chorus_fruit"], kind: "other" },
  cooked_beef: { inputs: ["beef"], kind: "food" },
  cooked_porkchop: { inputs: ["porkchop"], kind: "food" },
  cooked_chicken: { inputs: ["chicken"], kind: "food" },
  cooked_mutton: { inputs: ["mutton"], kind: "food" },
  cooked_rabbit: { inputs: ["rabbit"], kind: "food" },
  cooked_cod: { inputs: ["cod"], kind: "food" },
  cooked_salmon: { inputs: ["salmon"], kind: "food" },
  baked_potato: { inputs: ["potato"], kind: "food" },
  dried_kelp: { inputs: ["kelp"], kind: "food" },
});
const FURNACES = Object.freeze({ furnace: ["ore", "food", "other"], blast_furnace: ["ore"], smoker: ["food"] });

export function furnacesFor(input) {
  const wood = /_(log|wood)$/.test(input || "") && !NETHER_WOOD.test(input);
  const kind = Object.values(SMELTING).find(entry => entry.inputs === "wood" ? wood : entry.inputs.includes(input))?.kind;
  return kind ? Object.keys(FURNACES).filter(name => FURNACES[name].includes(kind)) : ["furnace"];
}
const CRAFT_STATION_BLOCKS = Object.freeze(["crafting_table", ...Object.keys(FURNACES)]);

const FUEL_ITEMS = Object.freeze({ coal: 8, charcoal: 8, coal_block: 80, blaze_rod: 12, dried_kelp_block: 20, lava_bucket: 100, stick: 0.5, bamboo: 0.25 });
const NETHER_WOOD = /^(stripped_)?(crimson|warped)_/;
const isWood = name => /_(log|wood|planks)$/.test(name) && !NETHER_WOOD.test(name);
export const fuelValue = name => FUEL_ITEMS[name] ?? (isWood(name) ? 1.5 : 0);

const idOf = entry => entry == null ? null : typeof entry === "object" ? entry.id ?? null : entry;
const nameOf = (registry, entry) => { const id = idOf(entry); return id == null || id < 0 ? null : registry.items?.[id]?.name ?? null; };

const needsTable = recipe => !!recipe.inShape && (recipe.inShape.length > 2 || recipe.inShape.some(row => row.length > 2)) || (recipe.ingredients?.length || 0) > 4;
const add = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
const list = map => [...map].filter(([, count]) => count > 0).map(([name, count]) => ({ name, count }));

const optionCache = new WeakMap();
function recipeOptions(registry, name, policy) {

  let byPolicy = optionCache.get(registry);
  if (!byPolicy) optionCache.set(registry, byPolicy = new WeakMap());
  let cache = byPolicy.get(policy);
  if (!cache) byPolicy.set(policy, cache = new Map());
  if (cache.has(name)) return cache.get(name);
  const item = registry.itemsByName?.[name], options = [], keys = new Set();
  const preferred = names => Math.min(...names.map(n => { const i = policy.preferred_ingredients.indexOf(n); return i < 0 ? Infinity : i; }));
  for (const recipe of item ? registry.recipes?.[item.id] || [] : []) {
    if (idOf(recipe.result) !== item.id) continue;
    const counts = new Map(); let unknown = false, idSum = 0;
    for (const cell of [...(recipe.inShape || []).flat(), ...(recipe.ingredients || [])]) {
      const id = idOf(cell);
      if (id == null || id < 0) continue;
      const input = nameOf(registry, cell);
      if (!input) { unknown = true; break; }
      add(counts, input, 1); idSum += id;
    }
    if (unknown || !counts.size) continue;
    const makes = (typeof recipe.result === "object" && recipe.result.count) || 1, table = needsTable(recipe);
    const key = `craft:${table ? 3 : 2}:${makes}:${[...counts].map(([n, c]) => `${n}*${c}`).sort().join(",")}`;
    if (keys.has(key)) continue;
    keys.add(key);
    options.push({ method: "craft", ingredients: [...counts], map: counts, makes, table, key, rank: [preferred([...counts.keys()]), idSum] });
  }
  const smelting = SMELTING[name];
  if (smelting) {
    const inputs = smelting.inputs === "wood" ? (registry.itemsArray || []).map(entry => entry.name).filter(n => /_(log|wood)$/.test(n) && !NETHER_WOOD.test(n)) : smelting.inputs;
    inputs.filter(input => registry.itemsByName?.[input]).forEach((input, index) => options.push({ method: "smelt", ingredients: [[input, 1]], map: new Map([[input, 1]]),
      makes: 1, table: false, kind: smelting.kind, key: `smelt:${input}`, rank: [preferred([input]), index] }));
  }
  options.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1]);
  cache.set(name, options);
  return options;
}


function replacement(option, other, input) {
  if (other.method !== option.method || other.makes !== option.makes || other.table !== option.table || other.map.size !== option.map.size || other.map.has(input)) return null;
  let swapped = null;
  for (const [name, count] of other.map) {
    if (option.map.get(name) === count) continue;
    if (swapped || option.map.has(name) || count !== option.map.get(input)) return null;
    swapped = name;
  }
  return swapped;
}

function compactAlternatives(chosen, others, policy) {
  if (!others.length) return null;
  if (others.length <= policy.listed_alternatives_max) return { text: others, suffix: null };
  const suffixes = [...new Set([chosen, ...others].map(n => n.includes("_") ? n.slice(n.lastIndexOf("_")) : n))];
  if (suffixes.length > 2) return { text: `${others.length} other kinds`, suffix: null };
  const own = chosen.includes("_") ? chosen.slice(chosen.lastIndexOf("_")) : null;
  return { text: `any ${suffixes.map(s => s.startsWith("_") ? `*${s}` : s).join(" or ")} (${others.length + 1} kinds)`, suffix: own };
}

function newState(inventory) {
  return { sim: false, carried: new Map(inventory), surplus: new Map(), used: new Map(), missing: new Map(), missingTotal: 0, taken: 0, work: 0,
    smelting: false, steps: new Map(), producers: new Map() };
}
function copyState(state, sim) {
  const copy = { ...state, sim, carried: new Map(state.carried), surplus: new Map(state.surplus) };
  if (!sim) Object.assign(copy, { used: new Map(state.used), missing: new Map([...state.missing].map(([k, v]) => [k, { ...v }])),
    steps: new Map([...state.steps].map(([k, v]) => [k, { ...v, deps: new Set(v.deps) }])), producers: new Map([...state.producers].map(([k, v]) => [k, new Set(v)])) });
  return copy;
}
function take(state, name, count) {
  const surplus = Math.min(state.surplus.get(name) || 0, count), carried = Math.min(state.carried.get(name) || 0, count - surplus);
  if (surplus) add(state.surplus, name, -surplus);
  if (carried) { add(state.carried, name, -carried); if (!state.sim) add(state.used, name, carried); }

  state.taken += carried;
  return { surplus, carried };
}
function addMissing(state, name, count, alternatives) {
  state.missingTotal += count;
  if (state.sim) return;
  const entry = state.missing.get(name) || { count: 0, alternatives: null };
  entry.count += count; entry.alternatives ??= alternatives ?? null;
  state.missing.set(name, entry);
}
const better = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

function resolve(run, state, name, need, depth, path, { top = false, alternatives = null, variant = null } = {}) {
  run.evaluations++;
  const node = state.sim ? null : { item: name, count: need };
  if (node && alternatives) node.alternatives = alternatives.text;
  let remaining = need;
  if (!top) {
    const got = take(state, name, need);
    remaining -= got.surplus + got.carried;
    if (node && got.carried) node.carried = got.carried;
    if (node && got.surplus) node.made_earlier = got.surplus;
  }
  if (remaining <= 0) return { node };
  const options = recipeOptions(run.registry, name, run.policy);
  const raw = flag => {


    const family = variant && name.startsWith(`${variant}_`) ? `any *${name.slice(variant.length)}` : null;
    const text = family ?? alternatives?.text ?? null;
    addMissing(state, name, remaining, text);
    if (node) { node.missing = remaining; if (flag) node[flag] = true; if (text) node.alternatives = text; }
    return { node, blocked: flag === "only_from_parent" };
  };
  if (!options.length) return raw(null);
  if (depth >= run.policy.max_depth) return raw("depth_capped");


  const usable = options.filter(option => !option.ingredients.some(([input]) => input === name || path.has(input)));
  if (!usable.length) return raw("only_from_parent");
  const branch = new Set(path).add(name);
  let chosen = usable[0];
  if (usable.length > 1 && run.evaluations <= run.policy.max_evaluations) {





    const atHand = option => {
      const executions = Math.ceil(remaining / option.makes);
      let have = 0, total = 0;
      for (const [input, per] of option.ingredients) {
        total += per * executions;
        have += Math.min(per * executions, (state.carried.get(input) || 0) + (state.surplus.get(input) || 0));
      }
      return total ? have / total : 0;
    };
    let best = null;
    for (const option of usable) {
      const trial = copyState(state, true);
      if (apply(run, trial, name, remaining, option, depth, branch, usable, variant).invalid) continue;
      const score = [trial.missingTotal - state.missingTotal, -atHand(option), trial.work - state.work, trial.taken - state.taken, ...option.rank];
      if (!best || better(score, best.score)) best = { option, score };
    }
    chosen = best?.option ?? null;
  }


  if (!chosen) return raw(null);
  const attempt = copyState(state, state.sim);
  const applied = apply(run, attempt, name, remaining, chosen, depth, branch, usable, variant);
  if (applied.invalid) return raw("no_usable_recipe");
  Object.assign(state, attempt);
  if (node) {
    node[chosen.method] = chosen.method === "craft" ? { executions: applied.executions, makes: applied.executions * chosen.makes, grid: chosen.table ? "3x3" : "2x2" }
      : { executions: applied.executions };
    node.inputs = applied.inputs;
  }
  return { node };
}

function apply(run, state, name, remaining, option, depth, branch, siblings, variant) {
  const executions = Math.ceil(remaining / option.makes), inputs = [];
  state.work += executions;
  let invalid = false;
  for (const [input, per] of option.ingredients) {
    const others = siblings.map(other => other === option ? null : replacement(option, other, input)).filter(Boolean);
    const alternatives = compactAlternatives(input, others, run.policy);
    const family = alternatives?.suffix ? input.slice(0, -alternatives.suffix.length) : variant;
    const child = resolve(run, state, input, per * executions, depth + 1, branch, { alternatives, variant: family });
    if (child.blocked) { invalid = true; if (state.sim) break; }
    if (child.node) inputs.push(child.node);
  }
  add(state.surplus, name, executions * option.makes - remaining);
  if (option.method === "smelt" && !state.smelting) { state.missingTotal += furnacePenalty(run); state.smelting = true; }
  if (!state.sim) {
    const key = `${option.key}>${name}`;
    let step = state.steps.get(key);
    if (!step) state.steps.set(key, step = { key, item: name, option, executions: 0, deps: new Set() });
    step.executions += executions;
    for (const [input] of option.ingredients) for (const producer of state.producers.get(input) || []) if (producer !== key) step.deps.add(producer);
    if (!state.producers.has(name)) state.producers.set(name, new Set());
    state.producers.get(name).add(key);
  }
  return { executions, inputs, invalid };
}




function furnacePenalty(run) {
  if (run.furnaceReady) return 0;
  if (run.furnaceCost == null) {
    run.furnaceCost = 0;
    const trial = copyState(newState(run.inventory), true);
    resolve(run, trial, "furnace", 1, 1, new Set());
    run.furnaceCost = trial.missingTotal;
  }
  return run.furnaceCost + (run.fuelCarried ? 0 : 1);
}



function nearest(stations, names, origin) {
  const dist = p => origin ? Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z) : 0;
  const found = (stations || []).filter(station => names.includes(station.name)).map(station => ({ ...station, distance: +dist(station.position).toFixed(1) }))
    .sort((a, b) => Number(b.seen === "current_view") - Number(a.seen === "current_view") || a.distance - b.distance)[0];
  return found ? { use: found.seen === "current_view" ? "in_view" : "remembered", name: found.name, position: { ...found.position }, distance: found.distance, seen: found.seen } : null;
}

function allocateFuel(run, state, step) {
  let remaining = step.executions;
  const fuel = [];
  for (const pattern of run.policy.fuel_preference) {
    const names = new Set([...state.surplus.keys(), ...state.carried.keys()]);
    for (const name of names) {
      if (remaining <= 0) break;
      if (!(pattern.startsWith("*") ? name.endsWith(pattern.slice(1)) : name === pattern) || !fuelValue(name)) continue;
      const available = (state.surplus.get(name) || 0) + (state.carried.get(name) || 0);
      const units = Math.min(available, Math.ceil(remaining / fuelValue(name)));
      if (!units) continue;
      take(state, name, units);
      for (const producer of state.producers.get(name) || []) step.deps.add(producer);
      fuel.push({ name, count: units });
      remaining -= units * fuelValue(name);
    }
    if (remaining <= 0) break;
  }
  if (remaining > 0) {
    const count = Math.ceil(remaining / FUEL_ITEMS.coal);
    addMissing(state, "coal", count, ["charcoal"]);
    fuel.push({ name: "coal", count, missing: true });
  }
  return fuel;
}

function orderSteps(state, target, places) {
  const ordered = [], seen = new Set();
  const visit = key => {
    if (seen.has(key)) return;
    seen.add(key);
    const step = state.steps.get(key) || places.get(key);
    if (!step) return;
    for (const dep of step.station ? [step.station] : []) visit(dep);
    for (const dep of step.deps) visit(dep);
    ordered.push(step);
  };
  for (const key of state.producers.get(target) || []) visit(key);
  for (const key of [...places.keys(), ...state.steps.keys()]) visit(key);
  return ordered;
}


function prune(node, budget) {
  if (!node) return node;
  budget.left--;
  if (!node.inputs?.length) return node;
  const inputs = [];
  for (const child of node.inputs) { if (budget.left <= 0) break; inputs.push(prune(child, budget)); }
  const omitted = node.inputs.length - inputs.length;
  return { ...node, inputs, ...(omitted ? { inputs_omitted: omitted } : {}) };
}

/**
 * inventory: [{ name, count }] carried items. knownStations: crafting tables
 * and furnaces seen nearby ([{ name, position, seen }]) or null when block
 * knowledge was unavailable. selectedTable: the station the request named.
 */
export function craftPlan({ registry, inventory = [], item, count = 1, selectedTable = null, knownStations = null, origin = null, policy = CRAFT_PLAN_POLICY }) {
  const carried = new Map();
  for (const entry of inventory) if (entry?.name && entry.count > 0) add(carried, entry.name, entry.count);
  const run = { registry, policy, inventory: carried, evaluations: 0, furnaceCost: null,
    furnaceReady: !!nearest(knownStations, Object.keys(FURNACES), origin) || Object.keys(FURNACES).some(name => carried.get(name) > 0),
    fuelCarried: [...carried.keys()].some(name => fuelValue(name) > 0) };
  const state = newState(carried);
  const root = resolve(run, state, item, count, 0, new Set(), { top: true });
  const plan = { item, count, carried_now: carried.get(item) || 0 };
  if (root.node.missing && !root.node.craft && !root.node.smelt) {
    return { ...plan, status: "no_recipe", missing: [{ name: item, count }], steps: [{ do: "gather", items: [{ name: item, count }] }],
      note: "No crafting or smelting recipe makes this from other materials; it has to be gathered, mined, traded or found." };
  }
  plan.makes = (root.node.craft?.makes ?? root.node.smelt?.executions) || count;



  const stations = {}, places = new Map();
  const smeltSteps = () => [...state.steps.values()].filter(step => step.option.method === "smelt");
  if (smeltSteps().length) {
    const kinds = new Set(smeltSteps().map(step => step.option.kind));
    const suitable = Object.keys(FURNACES).filter(name => [...kinds].every(kind => FURNACES[name].includes(kind)));
    const known = nearest(knownStations, suitable, origin);
    const carriedFurnace = suitable.find(name => (state.carried.get(name) || 0) > 0);
    stations.furnace = known ? known : carriedFurnace ? { use: "carried", name: carriedFurnace } : { use: "craft", name: "furnace" };
    if (!known) {
      const name = carriedFurnace || "furnace";
      if (carriedFurnace) take(state, name, 1); else resolve(run, state, "furnace", 1, 1, new Set());
      places.set("place:furnace", { key: "place:furnace", place: name, deps: new Set(state.producers.get(name) || []) });
    }
  }
  if ([...state.steps.values()].some(step => step.option.table)) {
    const known = selectedTable ? { name: "crafting_table", position: { ...selectedTable } } : nearest(knownStations, ["crafting_table"], origin);
    if (known) stations.crafting_table = selectedTable ? { use: "selected", ...known } : known;
    else {
      const carriedTable = (state.carried.get("crafting_table") || 0) + (state.surplus.get("crafting_table") || 0) > 0;
      if (carriedTable) { take(state, "crafting_table", 1); stations.crafting_table = { use: "carried", name: "crafting_table" }; }
      else { resolve(run, state, "crafting_table", 1, 1, new Set()); stations.crafting_table = { use: "craft", name: "crafting_table" }; }
      places.set("place:crafting_table", { key: "place:crafting_table", place: "crafting_table", deps: new Set(state.producers.get("crafting_table") || []) });
    }
  }
  if (knownStations == null && Object.keys(stations).length) plan.stations_seen_nearby = "unknown";
  for (const step of state.steps.values()) {
    if (step.option.table && places.has("place:crafting_table")) step.station = "place:crafting_table";
    if (step.option.method === "smelt" && places.has("place:furnace")) step.station = "place:furnace";
  }
  const fuel = new Map();
  for (const step of smeltSteps()) fuel.set(step.key, allocateFuel(run, state, step));

  const tableRef = stations.crafting_table?.position ?? (stations.crafting_table ? "the placed crafting_table" : null);
  const furnaceRef = stations.furnace?.position ?? (stations.furnace ? `the placed ${stations.furnace.name}` : null);
  const steps = orderSteps(state, item, places).map(step => {
    if (step.place) return { do: "place", item: step.place };
    const uses = step.option.ingredients.map(([name, per]) => ({ name, count: per * step.executions }));
    if (step.option.method === "smelt") return { do: "smelt", item: step.item, input: uses[0].name, input_count: uses[0].count, fuel: fuel.get(step.key), station: furnaceRef };
    return { do: "craft", item: step.item, executions: step.executions, makes: step.executions * step.option.makes, grid: step.option.table ? "3x3" : "2x2",
      station: step.option.table ? tableRef : null, uses };
  });
  const missing = [...state.missing].map(([name, entry]) => ({ name, count: entry.count, ...(entry.alternatives ? { alternatives: entry.alternatives } : {}) }));
  if (missing.length) steps.unshift({ do: "gather", items: missing.map(({ name, count }) => ({ name, count })) });
  const materials = [...new Set([...state.used.keys(), ...state.missing.keys()])].map(name => {
    const have = state.used.get(name) || 0, lacking = state.missing.get(name)?.count || 0;
    return { name, need: have + lacking, carried: have, missing: lacking };
  }).filter(entry => entry.need > 0);
  const budget = { left: policy.tree_node_limit };
  Object.assign(plan, {
    status: missing.length ? "missing_materials" : "ready",
    missing, materials, stations,
    steps: steps.slice(0, policy.step_limit),
    ...(steps.length > policy.step_limit ? { steps_omitted: steps.length - policy.step_limit } : {}),
    leftover: list(state.surplus),
    tree: prune(root.node, budget),
    ...(run.evaluations > policy.max_evaluations ? { note: "The recipe search hit its limit; some alternatives were not compared." } : {}),
  });
  return plan;
}



export function craftStationsFrom(snapshot, { dimension, origin, policy = CRAFT_PLAN_POLICY }) {
  return knowledgeBlocks(snapshot, { dimension, center: origin, radius: policy.station_search_radius_blocks, names: CRAFT_STATION_BLOCKS, limit: 16 })
    .map(block => ({ name: block.name, position: block.position, seen: block.knowledge.kind }));
}


export function planSentence(plan) {
  if (!plan) return "";
  if (plan.status === "no_recipe") return `${plan.item} has no crafting or smelting recipe; it has to be gathered.`;
  const needs = plan.missing.slice(0, 4).map(entry => `${entry.count} ${entry.name}`).join(", ");
  return plan.status === "ready" ? `I have what I need for ${plan.count} ${plan.item}; plan.steps has the order.`
    : `For ${plan.count} ${plan.item} I'm missing ${needs}${plan.missing.length > 4 ? " and more" : ""}; plan.steps has the order.`;
}
