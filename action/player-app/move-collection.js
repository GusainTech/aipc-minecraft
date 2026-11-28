

import { droppedItemInfo } from "../../observation/player-app/dropped-item.js";

export function watchTargetItemCollection(bot, target, { isActive = () => true, onCollected = () => {} } = {}) {
  const self = bot.entity;


  const ownUuid = () => self?.uuid ?? (bot.player?.entity === self ? bot.player.uuid : null) ?? bot._client?.uuid;
  const selfId = self?.id, selfUuid = ownUuid();
  const targetId = target?.id, targetUuid = target?.uuid;
  let receipt = null;
  const enabled = target?.name === "item" && typeof targetUuid === "string" && targetUuid.length > 0
    && typeof selfUuid === "string" && selfUuid.length > 0;
  const onCollect = (collector, collected) => {
    if (receipt || !isActive() || bot.entity !== self || collector !== self || collected !== target
      || collector.id !== selfId || ownUuid() !== selfUuid || (collector.uuid != null && collector.uuid !== selfUuid)
      || collected.id !== targetId || collected.uuid !== targetUuid || collected.name !== "item"
      || collected.isValid === false || bot.entities?.[selfId] !== self || bot.entities?.[targetId] !== target) return;
    receipt = { completion_basis: "target_item_collected", evidence: "playerCollect",
      collector: { entity_id: selfId, uuid: selfUuid },
      collected_target: { entity_id: targetId, uuid: targetUuid, expected_name: "item", dropped_item: droppedItemInfo(collected) },
      collected_count: null,
      collected_at: new Date().toISOString() };
    onCollected();
  };



  const onPacket = packet => {
    if (receipt && receipt.collected_count === null && packet.collectorEntityId === selfId && packet.collectedEntityId === targetId
      && Number.isInteger(packet.pickupItemCount) && packet.pickupItemCount > 0)
      receipt.collected_count = packet.pickupItemCount;
  };
  if (enabled) { bot.on("playerCollect", onCollect); bot._client?.on("collect", onPacket); }
  return { get receipt() { return receipt; }, dispose() { if (enabled) { bot.removeListener("playerCollect", onCollect); bot._client?.removeListener("collect", onPacket); } } };
}
