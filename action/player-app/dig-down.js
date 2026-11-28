import { Vec3 } from "vec3";
import { LIQUID, liquidName, breakObstacle, obstacleSentence } from "./dig-rules.js";
























const ORE = /(_ore|^ancient_debris)$/;
const open = block => block.boundingBox === "empty" && !LIQUID.test(block.name);



export const supportCell = position => new Vec3(Math.floor(position.x), Math.floor(position.y - 0.01), Math.floor(position.z));





export function digDownStep(blockAt, support, { minY, breakKind, canFall, harmful = () => false }) {
  const at = (y, dx = 0, dz = 0) => blockAt(new Vec3(support.x + dx, y, support.z + dz));
  const block = at(support.y);
  if (!block) return { reason: "unloaded", y: support.y };
  if (block.name === "bedrock" || support.y <= minY) return { reason: "bedrock", y: support.y, block };
  if (open(block)) return { reason: "no_floor", y: support.y, block };
  if (block.diggable === false) return { reason: "not_diggable", y: support.y, block };
  const shared = breakObstacle(blockAt, block, { canFall, breakKind: cell => ORE.test(cell.name) ? "natural" : breakKind(cell) });
  if (shared) return shared;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const side = at(support.y, dx, dz), under = at(support.y - 1, dx, dz);
    if (!side || !under) return { reason: "unloaded", y: support.y };
    if (canFall(side) && (open(under) || LIQUID.test(under.name))) return { reason: "falling_block", falls: "beside", y: support.y, block: side };
  }

  for (let y = support.y - 1; ; y--) {
    if (y < minY) return { reason: "void", y };
    const below = at(y);
    if (!below) return { reason: "unloaded", y };
    if (open(below)) continue;
    const depth = support.y - y;
    if (LIQUID.test(below.name)) return { reason: liquidName(below), y, block: below, depth };
    if (harmful(below)) return { reason: "harmful_below", y, block: below, depth };
    if (depth > 1) return { reason: "opening", y, block: below, depth };
    if (canFall(below)) {
      const under = at(y - 1);
      if (!under) return { reason: "unloaded", y: y - 1 };
      if (open(under) || LIQUID.test(under.name)) return { reason: "falling_block", falls: "under_me", y, block: below };
    }
    return { dig: block, fall: depth };
  }
}




export function digDownSentence(obstacle, { label, protection = null, safeFall = 3 }) {
  const shared = obstacleSentence(obstacle, { where: "Below me", label, protection, keep: "obsidian, ice or a spawner", beyond: "below" });
  if (shared) return shared;
  const under = `Below me, the block at height ${obstacle.y + (obstacle.depth || 0)}`;
  switch (obstacle.reason) {
    case "opening": return `${under} opens into a drop of ${obstacle.depth} blocks, like a cave below; the fall would cost ${Math.max(0, obstacle.depth - safeFall)} HP.`;
    case "harmful_below": return `${under} has ${label} under it, which hurts to stand on.`;
    case "bedrock": return `I've reached bedrock at height ${obstacle.y}.`;
    case "not_diggable": return `Below me, ${label} at height ${obstacle.y} can't be broken by digging.`;
    case "no_floor": return "I'm not standing on a block I can dig.";
    case "void": return "There is nothing under me down to the bottom of the world.";
    default: return null;
  }
}
