import prismarineItem from "prismarine-item";
import { CREATIVE_TAKE_POLICY } from "../gameplay-policy.js";







const label = name => name.replace(/_/g, " ");
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
const MODES = { survival: "survival", adventure: "adventure", spectator: "spectator" };

const STORAGE_SLOTS = [...Array.from({ length: 27 }, (_, i) => 9 + i), ...Array.from({ length: 9 }, (_, i) => 36 + i)];
const plain = item => !item.nbt && !item.components?.length && !item.removedComponents?.length;


export const creativeItemName = text => typeof text === "string"
  ? text.trim().toLowerCase().replace(/^minecraft:/, "").replace(/[\s-]+/g, "_") : "";


export function creativeRefusal(name, registry, policy = CREATIVE_TAKE_POLICY) {
  if (!registry?.itemsByName?.[name]) return "unknown_item";
  if (policy.operator_items.includes(name)) return "operator_item";
  if (policy.not_in_creative_inventory.includes(name) || name.endsWith(policy.filled_map_suffix)) return "not_in_creative_inventory";
  if (policy.variants_only.includes(name)) return "variants_only";
  return null;
}



export function similarCreativeItems(name, registry, policy = CREATIVE_TAKE_POLICY) {
  const words = name.split("_").filter(Boolean);
  const has = (parts, word) => parts.includes(word) || parts.includes(word.replace(/e?s$/, "")) || parts.includes(`${word}s`);
  const names = Object.keys(registry?.itemsByName || {}).filter(item => !creativeRefusal(item, registry, policy));
  const pick = test => names.filter(item => test(item.split("_"))).sort((a, b) => a.length - b.length || a.localeCompare(b));
  const all = pick(parts => words.every(word => has(parts, word)));
  return (all.length ? all : pick(parts => words.some(word => word.length > 2 && has(parts, word)))).slice(0, policy.suggestions_max);
}

const REFUSAL_TEXT = {
  unknown_item: (name, similar) => `There's no item called ${label(name)}${similar.length ? `; did you mean ${similar.map(label).join(", ")}?` : "."}`,
  operator_item: name => `${capital(label(name))} is an operator item that the creative inventory shows only to server operators, so I can't take it.`,
  not_in_creative_inventory: name => `${capital(label(name))} isn't in the creative inventory.`,
  variants_only: name => `The creative inventory has ${label(name)} only as particular kinds (a potion of each effect, a book of each enchantment), and I can only take plain items.`,
};




export function planCreativeTake(slots, requests, registry) {
  const occupied = new Map(STORAGE_SLOTS.map(slot => [slot, slots[slot] ? { name: slots[slot].name, count: slots[slot].count, plain: plain(slots[slot]) } : null]));
  const placements = [], shortfalls = [];
  for (const { name, count } of requests) {
    const info = registry.itemsByName[name], stack = info.stackSize || 64;
    let left = count;
    for (const slot of STORAGE_SLOTS) {
      const held = occupied.get(slot);
      if (left <= 0 || stack <= 1 || !held || held.name !== name || !held.plain || held.count >= stack) continue;
      const add = Math.min(left, stack - held.count);
      placements.push({ slot, name, id: info.id, count: held.count + add, added: add });
      held.count += add; left -= add;
    }
    for (const slot of STORAGE_SLOTS) {
      if (left <= 0) break;
      if (occupied.get(slot)) continue;
      const add = Math.min(left, stack);
      placements.push({ slot, name, id: info.id, count: add, added: add });
      occupied.set(slot, { name, count: add, plain: true }); left -= add;
    }
    if (left > 0) shortfalls.push({ item: name, requested: count, not_taken: left, reason: "inventory_full" });
  }
  return { placements, shortfalls };
}

export function createCreativeTakeHandler({ syncInventory, inventoryCounts, inventoryDelta, ActionProblem, policy = CREATIVE_TAKE_POLICY }) {
  return async (ctx, args) => {
    const { bot } = ctx, mode = bot.game?.gameMode ?? null;
    if (mode !== policy.game_mode)
      throw new ActionProblem(mode === "spectator"
        ? "I'm in spectator mode, so I can't take or hold any items."
        : `I'm ${MODES[mode] ? `in ${mode} mode` : "not in creative mode"}, so I can't take items from the creative inventory. I get items by gathering, crafting, trading or from a player.`,
      { reason: "not_creative_mode", game_mode: mode });

    const wanted = new Map();
    for (const entry of args.items || []) {
      const name = creativeItemName(entry.name);
      wanted.set(name, (wanted.get(name) || 0) + entry.count);
    }
    if (!wanted.size) throw new ActionProblem("I need at least one item to take.", { reason: "no_items" });
    const refused = [], requests = [];
    for (const [name, count] of wanted) {
      const reason = creativeRefusal(name, bot.registry, policy);
      if (!reason) { requests.push({ name, count }); continue; }
      const similar = reason === "unknown_item" ? similarCreativeItems(name, bot.registry, policy) : [];
      refused.push({ item: name, requested: count, reason, ...(similar.length ? { similar_items: similar } : {}), message: REFUSAL_TEXT[reason](name, similar) });
    }
    if (!requests.length)
      throw new ActionProblem(refused.map(entry => entry.message).join(" "), { reason: refused[0].reason, refused });
    const before = inventoryCounts(bot);
    const { placements, shortfalls } = planCreativeTake(bot.inventory.slots, requests, bot.registry);
    const Item = prismarineItem(bot.registry);
    const rejected = [];

    await Promise.all(placements.map(placement => ctx.call(() => bot.creative.setInventorySlot(placement.slot, new Item(placement.id, placement.count), policy.slot_reject_wait_ms))
      .catch(error => { if (ctx.signal?.aborted) throw error; rejected.push({ slot: placement.slot, item: placement.name, error: error.message }); })));

    await syncInventory(ctx, bot.inventory);
    const delta = inventoryDelta(before, bot);
    const taken = requests.map(({ name, count }) => ({ item: name, requested: count, taken: Math.max(0, delta[name] || 0) }));
    const unconfirmed = taken.filter(entry => entry.taken < entry.requested - (shortfalls.find(s => s.item === entry.item)?.not_taken || 0))
      .map(entry => ({ item: entry.item, requested: entry.requested, not_taken: entry.requested - entry.taken, reason: "not_confirmed" }));
    const got = taken.filter(entry => entry.taken > 0);
    const freeSlots = STORAGE_SLOTS.filter(slot => !bot.inventory.slots[slot]).length;
    const details = { taken: got.map(({ item, taken: count }) => ({ item, count })), refused, shortfalls: [...shortfalls, ...unconfirmed],
      ...(rejected.length ? { rejected_slots: rejected } : {}), free_inventory_slots: freeSlots, inventory_changes: delta };
    const sentences = [
      got.length ? `I took ${got.map(entry => `${entry.taken} ${label(entry.item)}`).join(", ")} from the creative inventory.`
        : placements.length ? "I couldn't confirm taking anything from the creative inventory." : "I took nothing from the creative inventory.",
      ...shortfalls.map(entry => `${entry.not_taken} ${label(entry.item)} didn't fit because my inventory is full.`),
      ...(shortfalls.length ? ["To take more I need to store or drop something first."] : []),
      ...unconfirmed.map(entry => `The game didn't confirm ${entry.not_taken} ${label(entry.item)}.`),
      ...refused.map(entry => entry.message),
    ];
    const complete = taken.every(entry => entry.taken >= entry.requested) && !refused.length;
    return { status: complete ? "completed" : got.length ? "partial" : "failed", message: sentences.join(" "), details };
  };
}
