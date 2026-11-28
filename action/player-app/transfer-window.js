import { itemReference } from "./item-reference.js";

const unsafe = message => Object.assign(new Error(message), { code: "UNSAFE_TRANSFER_CLICK" });
const copyVariant = (source, copy) => {
  for (const key of Object.keys(source)) if (!["count", "slot", "stackId"].includes(key)) copy[key] = source[key];
};



export async function withTransferWindow(ctx, window, ref, fn) {
  return ctx.call(async () => {
    const find = window.findItemRange, accept = window.acceptClick;
    const client = ctx.bot._client, write = client?.write;
    const filteredFind = typeof find === "function" ? function (start, end, ...args) {
      for (let slot = start; slot < end;) {
        const item = find.call(this, slot, end, ...args);
        if (!item || itemReference(item) === ref) return item;
        slot = Math.max(slot + 1, item.slot + 1);
      }
      return null;
    } : null;
    const guardedAccept = typeof accept === "function" ? function (click, ...args) {
      if (click.slot === -999) throw unsafe("A transfer cannot drop items outside the window.");
      if (click.mode === 0 && click.slot >= 0) {
        const target = this.slots[click.slot], cursor = this.selectedItem;
        if (cursor && itemReference(cursor) !== ref || target && itemReference(target) !== ref)
          throw unsafe("The transfer item changed; I refused to swap a different item onto the cursor.");
      }
      const target = this.slots[click.slot], cursor = this.selectedItem, count = target?.count;



      const updateSlot = this.updateSlot;
      const rightClick = click.mode === 0 && click.mouseButton === 1;
      const splitting = rightClick && !cursor && target && click.slot !== this.craftingResultSlot;
      const preserveCopies = rightClick && (cursor && !target || splitting)
        && typeof updateSlot === "function" ? function (slot, item, ...rest) {
          if (cursor && slot === click.slot && !target && !this.slots[slot] && item?.count === 0
            && item.type === cursor.type && item.metadata === cursor.metadata && item.nbt === cursor.nbt)
            copyVariant(cursor, item);


          if (splitting && slot === click.slot && !item && this.slots[slot] === target
            && target.count === 0 && this.selectedItem?.count === count)
            copyVariant(target, this.selectedItem);
          return updateSlot.call(this, slot, item, ...rest);
        } : null;
      if (preserveCopies) this.updateSlot = preserveCopies;
      try {
        const result = accept.call(this, click, ...args);
        const split = this.selectedItem;
        if (splitting && count > 1 && split && split !== target
          && split.type === target.type && split.metadata === target.metadata && split.nbt === target.nbt
          && split.count === Math.ceil(count / 2) && target.count === Math.floor(count / 2))
          copyVariant(target, split);
        return result;
      } finally { if (this.updateSlot === preserveCopies) this.updateSlot = updateSlot; }
    } : null;
    const guardedWrite = typeof write === "function" ? function (name, packet, ...args) {
      if (name === "window_click" && packet?.slot === -999)
        throw unsafe("A transfer cannot send an item-drop click.");
      return write.call(this, name, packet, ...args);
    } : null;
    if (filteredFind) window.findItemRange = filteredFind;
    if (guardedAccept) window.acceptClick = guardedAccept;
    if (guardedWrite) client.write = guardedWrite;
    try { return await fn(); }
    finally {
      if (window.findItemRange === filteredFind) window.findItemRange = find;
      if (window.acceptClick === guardedAccept) window.acceptClick = accept;
      if (client?.write === guardedWrite) client.write = write;
    }
  });
}




export async function returnTransferCursor(ctx, window, sourceRange, preferredSlot, { fallbackRanges = [] } = {}) {
  const held = window.selectedItem;
  if (!held) return true;
  const ref = itemReference(held);
  const ranges = [sourceRange, ...fallbackRanges];
  const slots = [...new Set(ranges.flatMap(([start, end]) => Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i)))];
  return withTransferWindow(ctx, window, ref, async () => {
    while (window.selectedItem) {
      ctx.check();
      if (ctx.bot.currentWindow !== window && ctx.bot.inventory !== window || itemReference(window.selectedItem) !== ref) return false;
      const cursor = window.selectedItem;
      const compatible = slots.find(slot => {
        const item = window.slots[slot];
        return item && itemReference(item) === ref && item.count < (item.stackSize || cursor.stackSize || 64);
      });
      const empty = slots.includes(preferredSlot) && !window.slots[preferredSlot] ? preferredSlot
        : slots.find(slot => !window.slots[slot]);
      const destination = compatible ?? empty;
      if (destination === undefined) return false;
      const before = cursor.count;
      await ctx.bot.clickWindow(destination, 0, 0);
      if (window.selectedItem && window.selectedItem.count >= before) return false;
    }
    return true;
  });
}
