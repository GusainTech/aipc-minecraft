


export function watchServerBlockState(bot, position) {
  let stateId = null;
  const client = bot._client;
  const matches = p => p && p.x === position.x && p.y === position.y && p.z === position.z;
  const single = packet => { if (matches(packet.location)) stateId = packet.type; };
  const multiple = packet => {
    const packed = bot.supportFeature?.("usesMultiblockSingleLong");
    const section = bot.supportFeature?.("usesMultiblock3DChunkCoords")
      ? packet.chunkCoordinates : { x: packet.chunkX, y: 0, z: packet.chunkZ };
    if (!section) return;


    for (const record of packet.records || []) {
      const x = packed ? (record >> 8) & 15 : (record.horizontalPos >> 4) & 15;
      const z = packed ? (record >> 4) & 15 : record.horizontalPos & 15;
      const y = packed ? record & 15 : record.y;
      if (matches({ x: section.x * 16 + x, y: section.y * 16 + y, z: section.z * 16 + z }))
        stateId = packed ? record >> 12 : record.blockId;
    }
  };


  const column = packet => { if (packet.x === Math.floor(position.x / 16) && packet.z === Math.floor(position.z / 16)) stateId = null; };
  client?.on?.("block_change", single); client?.on?.("multi_block_change", multiple); client?.on?.("map_chunk", column);
  return { get stateId() { return stateId; }, close() {
    client?.removeListener?.("block_change", single); client?.removeListener?.("multi_block_change", multiple);
    client?.removeListener?.("map_chunk", column);
  } };
}






export function serverConfirmedChange(bot, server, position, original, { dig = false } = {}) {
  const actual = bot.blockAt(position);
  if (!original || !actual || server.stateId == null || server.stateId !== actual.stateId) return null;
  if (actual.name !== original.name) return true;
  if (actual.stateId === original.stateId) return false;


  return dig ? null : true;
}



export async function awaitServerConfirmedChange(ctx, server, position, original, { polls = 6, dig = false } = {}) {
  let changed = serverConfirmedChange(ctx.bot, server, position, original, { dig });
  for (let i = 0; changed !== true && i < polls; i++) {
    await ctx.sleep(50);
    changed = serverConfirmedChange(ctx.bot, server, position, original, { dig });
  }
  ctx.check();
  const actual = ctx.bot.blockAt(position);




  if (changed !== true && actual && server.stateId != null && actual.stateId !== server.stateId
    && typeof ctx.bot._updateBlockState === "function") {
    ctx.bot._updateBlockState(position, server.stateId);

    changed = serverConfirmedChange(ctx.bot, server, position, original, { dig }) === false ? false : null;
  }
  return changed;
}

export async function navigationInteractionEvidence(ctx, name, args, invoke, describeBlock) {
  ctx.check();
  const position = name === "dig" ? args[0]?.position?.clone()
    : name === "placeBlock" && args[0]?.position && args[1] ? args[0].position.plus(args[1]) : null;
  if (!position) return invoke();

  const original = ctx.bot.blockAt(position);



  const frozen = original && { name: original.name, stateId: original.stateId };
  const before = ctx.blockOutput.project(describeBlock(original));
  const server = watchServerBlockState(ctx.bot, position);
  try {
    const value = await invoke();
    ctx.check();


    if (await awaitServerConfirmedChange(ctx, server, position, frozen, { dig: name === "dig" }) !== true) return value;

    const after = describeBlock(ctx.bot.blockAt(position));
    const basis = name === "dig" ? "block_change_after_navigation_dig" : "block_change_after_navigation_place";
    ctx.blockOutput.confirmBlock(after, basis);
    ctx.emit({ kind: name === "dig" ? "block_broken" : "block_placed", changed: true,
      position: { x: position.x, y: position.y, z: position.z }, before, after, basis,
      origin: "navigation_interaction" });


    if (name === "dig") ctx.ownBreak?.(position, frozen.name, "navigation_interaction");
    return value;
  } finally { server.close(); }
}
