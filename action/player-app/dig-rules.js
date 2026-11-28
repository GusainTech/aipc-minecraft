import { Vec3 } from "vec3";






export const LIQUID = /^(water|lava|bubble_column)$/;
export const liquidName = block => block.name === "lava" ? "lava" : "water";
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];






export function breakObstacle(blockAt, block, { breakKind, canFall }) {
  const p = block.position, at = (dx, dy, dz) => blockAt(new Vec3(p.x + dx, p.y + dy, p.z + dz));
  if (LIQUID.test(block.name)) return { reason: liquidName(block), block, y: p.y };
  const kind = breakKind(block);
  if (kind !== "natural") return { reason: kind, block, y: p.y };
  const above = at(0, 1, 0);
  if (above && canFall(above)) return { reason: "falling_block", block: above, y: p.y + 1 };
  const wet = [above, ...SIDES.map(([dx, dz]) => at(dx, 0, dz))].find(side => side && LIQUID.test(side.name));
  if (wet) return { reason: liquidName(wet), block: wet, y: wet.position.y };
  return null;
}

const PROTECTION = { placed_by_player: "placed by a player", placed_leaves: "placed leaves", made_block: "a made block", near_base: "near a base", built_by_me: "part of something I built" };


const FALLS = {
  on_me: "would fall on me if I broke the block under it",
  beside: "has nothing under it and would fall if I broke the block beside it",
  under_me: "has nothing under it and would drop away under me if I broke the block above it",
};




export function obstacleSentence(obstacle, { where, label, protection = null, keep = "ore, obsidian, ice or bedrock", beyond = "above" }) {
  const at = `${where}, ${label} at height ${obstacle.y}`;
  switch (obstacle.reason) {
    case "protected": return `${at} is ${PROTECTION[protection] || PROTECTION.placed_by_player}, which I don't break without a player's word.`;
    case "keep": return `${at} is a block routes keep (${keep}).`;
    case "occupied": return `${at} has someone standing on it, so I won't break their footing.`;
    case "falling_block": return `${at} ${FALLS[obstacle.falls || "on_me"]}.`;
    case "water": case "lava": return `${where}, there is ${obstacle.reason} at height ${obstacle.y}, so I don't dig there.`;
    case "unloaded": return `The world ${beyond} height ${obstacle.y} isn't loaded.`;
    default: return null;
  }
}
