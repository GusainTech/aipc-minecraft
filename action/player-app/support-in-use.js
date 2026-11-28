import { Vec3 } from "vec3";



export function supportInUse(bot, position, { includeSelf = true, traceColumn = true } = {}) {
  const actors = new Set([bot.entity, ...Object.values(bot.players || {}).map(player => player.entity),
    ...Object.values(bot.entities || {}).filter(entity => entity.type === "player" || entity.username || entity.name === "player")]);
  for (const actor of actors) {
    if (!actor?.position || actor.isValid === false) continue;
    if (!includeSelf && actor === bot.entity) continue;
    const feet = actor.position, half = (actor.width ?? 0.6) / 2;
    if (position.x < Math.floor(feet.x - half + 1e-6) || position.x > Math.floor(feet.x + half - 1e-6)
      || position.z < Math.floor(feet.z - half + 1e-6) || position.z > Math.floor(feet.z + half - 1e-6)) continue;
    let root = null;


    for (let y = Math.floor(feet.y - 0.01); y >= Math.floor(feet.y - 0.01) - 1; y--) {
      const block = bot.blockAt(new Vec3(position.x, y, position.z));
      const shapes = block?.shapes ?? (block?.boundingBox === "block" ? [[0, 0, 0, 1, 1, 1]] : []);
      if (shapes.some(s => Math.abs(y + s[4] - feet.y) <= 1 / 16 + 1e-6
        && position.x + s[0] < feet.x + half && position.x + s[3] > feet.x - half
        && position.z + s[2] < feet.z + half && position.z + s[5] > feet.z - half)) { root = y; break; }
    }
    if (root === null || position.y > root || !traceColumn && position.y !== root) continue;
    let connected = true;
    for (let y = position.y; y <= root; y++) {
      const block = bot.blockAt(new Vec3(position.x, y, position.z));
      if (block && block.boundingBox !== "block") { connected = false; break; }
    }
    if (connected) return { entity_id: actor.id, self: actor === bot.entity };
  }
  return null;
}
