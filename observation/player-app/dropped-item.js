

export const isDroppedItemEntity = entity => ["item", "Item", "item_stack"].includes(entity?.name);
export function droppedItemInfo(entity) {
  if (!isDroppedItemEntity(entity)) return null;
  let item;
  try { item = entity.getDroppedItem?.(); } catch { return null; }
  if (!item) return null;
  return {
    name: typeof item.name === "string" && item.name.length ? item.name : null,
    count: Number.isInteger(item.count) && item.count > 0 ? item.count : null,
  };
}
