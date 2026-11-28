import { Vec3 } from "vec3";
import { itemReference } from "./item-reference.js";
import { withTransferWindow, returnTransferCursor } from "./transfer-window.js";

const cleanName = name => typeof name === "string" ? name.replace(/^minecraft:/, "") : name;
const STORAGE = /^(chest|trapped_chest|barrel|ender_chest|hopper|dispenser|dropper|([a-z]+_)*shulker_box)$/;
const FURNACE = /^(furnace|smoker|blast_furnace)$/;
const SHULKER = /(^|_)shulker_box$/;
const matches = (selector, item) => !!item && (!selector.name || item.name === cleanName(selector.name))
  && (!selector.item_ref || itemReference(item) === selector.item_ref);
const sourceItems = (slots, range) => slots.slice(...range).flatMap((item, index) => item
  ? [{ item, slot: range[0] + index, ref: itemReference(item), available: item.count, reserved: 0 }] : []);
const short = (entry, reason, extra = {}) => ({ item: cleanName(entry.name) || null,
  ...(entry.item_ref ? { item_ref: entry.item_ref } : {}), requested: entry.count, moved: 0, reason, ...extra });



export function reserveTransferItems(sources, keep) {
  for (const selector of [...keep].sort((a, b) => Number(!!b.item_ref) - Number(!!a.item_ref))) {
    const matching = sources.filter(source => matches(selector, source.item));
    if (selector.item_ref && !matching.length) return selector;
    const already = matching.reduce((n, source) => n + source.reserved, 0);
    let left = selector.count === null ? Infinity : Math.max(0, selector.count - already);
    for (const source of matching) {
      const count = Math.min(left, source.available - source.reserved);
      source.reserved += count; left -= count;
    }
  }
  return null;
}

function shortfallText(entry, deposit) {
  const why = { fewer_there: entry.there ? (deposit ? `I had only ${entry.there}` : `only ${entry.there} were there`)
    : (deposit ? "I had none" : "none were there"),
  no_room: deposit ? "no room left in the container" : "no room left in my inventory",
  item_changed: "the referenced item changed or is no longer there; I did not substitute another item",
  unconfirmed: "I couldn't confirm the move", container_closed: "the container closed",
  output_needs_room: "no room in my inventory for the output's whole stack",
  output_kept: "the output must be taken whole, so I left it to preserve the requested amount",
  keep_item_changed: "the specific item to keep changed during the transfer, so I stopped",
  cursor_occupied: "an item is safely held on my cursor; there is no safe space to return it yet",
  shulker_box_in_shulker_box: "a shulker box can't go in a shulker box" }[entry.reason];
  return `${entry.item || "the referenced item"} ${entry.moved} of ${entry.requested} (${why})`;
}




async function settleTransfer(ctx, window, syncInventory, evidence, count) {
  const began = Date.now(); let changedAt = began, previous;
  const updated = packet => {
    if (packet?.windowId == null || [0, -1, -2, window.id].includes(packet.windowId)) changedAt = Date.now();
  };
  const events = ["window_items", "set_slot", "set_player_inventory", "set_cursor_item"];
  for (const event of events) ctx.bot._client?.on?.(event, updated);
  try {
    await syncInventory(ctx, window);
    do {
      if (ctx.bot.currentWindow !== window) return;
      const current = evidence(), signature = JSON.stringify(current);
      if (signature !== previous) { previous = signature; changedAt = Date.now(); }
      if (current.removed >= count && current.added >= count && Date.now() - began >= 150 && Date.now() - changedAt >= 120) return;
      await ctx.sleep(25);
    } while (Date.now() - began < 1500);
  } finally { for (const event of events) ctx.bot._client?.removeListener?.(event, updated); }
}

export function createTransferHandler({ openTarget, closeWindow, syncInventory, inventoryCounts, inventoryDelta, blockInfo, ActionProblem, ActionInterrupted }) {
  const opening = (block, direction) => {
    if (FURNACE.test(block.name)) {
      if (direction === "deposit") throw new ActionProblem("Transfer only takes items out of a furnace, smoker or blast furnace; I put items into one with the smelt action.", { block: blockInfo(block), reason: "furnace_deposit" });
      return "openFurnace";
    }
    if (!STORAGE.test(block.name)) throw new ActionProblem("Transfer opens only chests, barrels and similar storage, and furnaces, smokers and blast furnaces to take items out; that block is none of those.", { block: blockInfo(block), reason: "not_a_container" });
    return "openContainer";
  };
  return async (ctx, args) => {
    const all = args.all === true, items = args.items || [], keep = args.keep || [], deposit = args.direction === "deposit";
    if (all && items.length) throw new ActionProblem("Choose either all items or an explicit list, not both.", { reason: "conflicting_selection" });
    if (!all && keep.length) throw new ActionProblem("Keep applies only when moving all items.", { reason: "keep_without_all" });
    if (!all && !items.length) throw new ActionProblem("I need at least one item to move, or all set to true.", { reason: "no_items" });
    for (const entry of [...items, ...keep]) if (!entry.name?.trim() && !entry.item_ref?.trim())
      throw new ActionProblem("Select an item by name or by an observed item reference.", { reason: "no_selector" });
    if ((ctx.bot.currentWindow || ctx.bot.inventory)?.selectedItem)
      throw new ActionProblem("An item is still on my inventory cursor. I need to put it away before transferring anything.", { reason: "cursor_occupied" });
    const seen = args.target?.entity_id == null && args.target?.position ? ctx.bot.blockAt(new Vec3(args.target.position.x, args.target.position.y, args.target.position.z)) : null;
    if (seen && ctx.blockOutput.current(blockInfo(seen))) opening(seen, args.direction);
    if (deposit && !all && items.every(entry => !ctx.bot.inventory.slots.slice(9, 45).some(item => matches(entry, item)))) {
      const shortfalls = items.map(entry => short(entry, entry.item_ref ? "item_changed" : "fewer_there", entry.item_ref ? {} : { there: 0 }));
      throw new ActionProblem(items.some(entry => entry.item_ref)
        ? "The referenced item changed or is no longer in my storage slots. I need to inspect it again; I did not substitute another item."
        : `I don't carry ${items.length === 1 ? "that item" : "any of those items"} in my storage slots.`, { direction: args.direction, shortfalls });
    }
    const before = inventoryCounts(ctx.bot);
    let furnace = false, container;
    const window = await openTarget(ctx, args.target, object => {
      container = object;
      const method = args.target?.entity_id != null ? "openContainer" : opening(object, args.direction);
      furnace = method === "openFurnace";
      return method;
    });
    if (window.selectedItem) throw new ActionProblem("An item is still on my inventory cursor. I stopped before transferring anything.", { reason: "cursor_occupied" });
    const range = deposit ? [window.inventoryStart, window.inventoryEnd] : [0, window.inventoryStart];
    const destination = deposit ? [0, window.inventoryStart] : [window.inventoryStart, window.inventoryEnd];
    const sources = sourceItems(window.slots, range);
    const missingKeep = reserveTransferItems(sources, keep);
    if (missingKeep) {
      await closeWindow(ctx, window);
      throw new ActionProblem("I could not confirm the specific item you wanted to keep. I moved nothing; I need to inspect it again.", { reason: "keep_item_changed", item_ref: missingKeep.item_ref });
    }
    let reservations = new Map(sources.map(source => [source.slot, { ref: source.ref, count: source.reserved }]));
    const refreshReservations = () => {
      const current = sourceItems(window.slots, range);
      if (reserveTransferItems(current, keep)) return false;
      reservations = new Map(current.map(source => [source.slot, { ref: source.ref, count: source.reserved }]));
      return true;
    };
    const selection = all ? [...sources.reduce((groups, source) => {
      const count = source.available - source.reserved;
      if (count) groups.set(source.item.name, (groups.get(source.item.name) || 0) + count);
      return groups;
    }, new Map())].map(([name, count]) => ({ name, item_ref: null, count })) : items;
    const moved = [], shortfalls = [], evidence = [];
    for (const entry of selection) {
      if (window.selectedItem) { shortfalls.push(short(entry, "cursor_occupied")); break; }
      if (!refreshReservations()) { shortfalls.push(short(entry, "keep_item_changed")); break; }
      const label = cleanName(entry.name), exact = entry.item_ref;
      const candidates = sourceItems(window.slots, range).filter(source => matches(entry, source.item));
      if (furnace) candidates.sort((a, b) => Number(b.slot === 2) - Number(a.slot === 2));
      const available = candidates.reduce((n, source) => n + Math.max(0, source.available - (reservations.get(source.slot)?.count || 0)), 0);
      let transferred = 0, reason = exact && !candidates.length ? "item_changed" : "fewer_there", wholeOutput = false;
      const itemName = label || candidates[0]?.item.name || null;
      for (const source of candidates) {
        if (transferred >= entry.count) break;
        ctx.check();
        if (ctx.bot.currentWindow !== window) { reason = "container_closed"; break; }
        if (!refreshReservations()) { reason = "keep_item_changed"; break; }
        const item = window.slots[source.slot], reservation = reservations.get(source.slot);
        if (itemReference(item) !== source.ref || reservation?.count && reservation.ref !== source.ref) { reason = "item_changed"; break; }
        const reserved = reservation?.count || 0;
        let wanted = Math.min(entry.count - transferred, Math.max(0, item.count - reserved));
        if (!wanted) continue;
        const output = furnace && source.slot === 2;
        if (output && reserved) { reason = "output_kept"; continue; }
        if (output) wanted = item.count;
        if (deposit && SHULKER.test(container?.name || "") && SHULKER.test(item.name)) { reason = "shulker_box_in_shulker_box"; continue; }
        const same = candidate => candidate && itemReference(candidate) === source.ref;
        const countIn = (start, end) => window.slots.slice(start, end).filter(same).reduce((n, candidate) => n + candidate.count, 0);
        const room = window.slots.slice(...destination).reduce((n, candidate) => n + (!candidate ? item.stackSize || 64 : same(candidate) ? Math.max(0, (item.stackSize || 64) - candidate.count) : 0), 0);
        if (output && room < wanted) { reason = "output_needs_room"; continue; }
        const count = Math.min(wanted, room);
        if (!count) { reason = "no_room"; continue; }
        const sourceBefore = item.count, destinationBefore = countIn(...destination);
        let full = false, changed = false;
        try {
          await withTransferWindow(ctx, window, source.ref, () => ctx.bot.transfer({ window, itemType: item.type, metadata: item.metadata, count,
            sourceStart: source.slot, sourceEnd: source.slot + 1, destStart: destination[0], destEnd: destination[1] }));
        } catch (error) {
          if (error instanceof ActionInterrupted || ctx.signal.aborted || !/destination full/.test(error?.message) && error.code !== "UNSAFE_TRANSFER_CLICK") throw error;
          full = /destination full/.test(error?.message);
          changed = !full;
          if (window.selectedItem) await returnTransferCursor(ctx, window,
            furnace ? destination : range, furnace ? destination[0] : source.slot);
        }
        await settleTransfer(ctx, window, syncInventory, () => ({
          removed: sourceBefore - countIn(source.slot, source.slot + 1),
          added: countIn(...destination) - destinationBefore,
          cursor: window.selectedItem ? [itemReference(window.selectedItem), window.selectedItem.count] : null,
        }), count);
        const open = ctx.bot.currentWindow === window;
        const sourceAfter = open ? countIn(source.slot, source.slot + 1) : null, destinationAfter = open ? countIn(...destination) : null;
        const removed = sourceAfter == null ? null : sourceBefore - sourceAfter, added = destinationAfter == null ? null : destinationAfter - destinationBefore;
        const confirmed = removed == null || added == null ? 0 : Math.max(0, Math.min(count, removed, added));
        evidence.push({ item: item.name, source_before: sourceBefore, source_after: sourceAfter, destination_before: destinationBefore,
          destination_after: destinationAfter, source_decrease: removed, destination_increase: added });
        if (confirmed) { transferred += confirmed; wholeOutput ||= output && transferred > entry.count; ctx.emit({ kind: "items_moved", direction: args.direction, item: item.name, count: confirmed }); }
        if (window.selectedItem) { reason = "cursor_occupied"; break; }
        if (confirmed < count) { reason = changed ? "item_changed" : full ? "no_room" : "unconfirmed"; break; }
        if (count < wanted) reason = "no_room";
      }
      if (transferred) moved.push({ item: itemName, count: transferred, ...(wholeOutput ? { whole_output: true } : {}) });
      if (transferred < entry.count) shortfalls.push({ ...short({ ...entry, name: itemName }, reason), moved: transferred,
        ...(reason === "fewer_there" ? { there: available } : {}) });
    }

    if (!window.selectedItem) await closeWindow(ctx, window);
    const status = !shortfalls.length ? "completed" : moved.length ? "partial" : shortfalls.some(entry => entry.reason === "unconfirmed") ? "unknown" : "failed";
    const listed = shortfalls.slice(0, 4).map(entry => shortfallText(entry, deposit)).join("; ") + (shortfalls.length > 4 ? `; and ${shortfalls.length - 4} more` : "");
    const whole = moved.find(entry => entry.whole_output);
    const message = (!selection.length ? "There was nothing to move after leaving the requested items."
      : status === "completed" ? "I moved the requested items and checked both sides."
        : status === "partial" ? `I moved what I could and checked both sides. Short: ${listed}.`
          : status === "unknown" ? `I tried the transfer, but couldn't confirm matching changes on both sides. Short: ${listed}.`
            : `I moved nothing. Short: ${listed}.`)
      + (whole ? ` I took all ${whole.count} ${whole.item} from the output slot, which takes nothing back.` : "");
    return { status, message, details: { direction: args.direction, moved, shortfalls, inventory_changes: inventoryDelta(before, ctx.bot),
      ...(window.selectedItem ? { cursor_retained: true } : {}),
      transfer_evidence: { items: evidence, basis: "matching_window_changes_bounded_by_attempt" } } };
  };
}
