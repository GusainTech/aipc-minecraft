export function normalizeAttributeNames(bot) {
  const packetType = bot.registry.protocol.play.toClient.types.packet_entity_update_attributes;
  const properties = packetType[1].find((field) => field.name === "properties");
  const fields = properties.type[1].type[1];
  const key = fields.find((field) => field.name === "key");


  if (!key && fields.some((field) => field.name === "name" && field.type === "string")) {
    bot._client.prependListener("entity_update_attributes", (packet) => {
      for (const property of packet.properties) {
        const name = property.name?.replace(/^minecraft:/, "");
        if (name) property.key = name;
      }
    });
    return;
  }
  const ids = new Map(Object.entries(key.type[1].mappings)
    .map(([id, name]) => [name, Number(id)]));


  bot._client.prependListener("entity_update_attributes", (packet) => {
    for (const property of packet.properties) {
      const id = typeof property.key === "number" ? property.key : ids.get(property.key);
      const attribute = bot.registry.attributesArray[id];
      if (attribute) property.key = attribute.resource;
    }
  });
}
