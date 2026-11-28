




export function acknowledgedChatChecksum(tracker, acknowledged) {
  let checksum = 1;
  for (let i = 0; i < tracker.capacity; i++) {
    if (!(acknowledged[i >> 3] & (1 << (i & 7)))) continue;
    const message = tracker[(tracker.offset + i) % tracker.capacity];
    if (!message?.signature) continue;
    let signatureHash = 1;
    for (const byte of message.signature)
      signatureHash = (Math.imul(31, signatureHash) + byte) | 0;
    checksum = (Math.imul(31, checksum) + signatureHash) | 0;
  }
  const byte = checksum & 255;
  return byte === 0 ? 1 : byte;
}

export function correctChatChecksum(bot) {
  if (!bot.supportFeature("chatGlobalIndexAndChecksum")) return;
  const client = bot._client, write = client.write;
  client.write = function (name, packet) {
    if ((name === "chat_message" || name === "chat_command_signed") &&
        packet.acknowledged && client._lastSeenMessages?.capacity) {
      packet = { ...packet, checksum: acknowledgedChatChecksum(client._lastSeenMessages, packet.acknowledged) };
    }
    return write.call(this, name, packet);
  };
}
