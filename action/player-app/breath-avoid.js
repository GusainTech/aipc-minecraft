import { MOVEMENT_POLICY } from "../gameplay-policy.js";
import { breathClouds, inBreath, DIMENSION_HAZARD_POLICY } from "../../observation/player-app/dimension-hazards.js";






const HARMFUL = new Set([...MOVEMENT_POLICY.harmful_blocks, ...MOVEMENT_POLICY.conditional_harmful_blocks]);
const solid = block => !!block && block.boundingBox === "block" && !HARMFUL.has(block.name);
const open = block => !!block && block.boundingBox === "empty" && !HARMFUL.has(block.name) && !/lava|portal|end_gateway/.test(block.name);
const NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1]];


const groundUnder = (blockAt, x, y, z) => [1, 2].some(d => solid(blockAt({ x, y: y - d, z })));
export function breathEscapeTarget(blockAt, feet, clouds, { radius = 8 } = {}) {
  const base = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) };
  let best = null;
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (const dy of [0, 1, -1]) {
    const cell = { x: base.x + dx, y: base.y + dy, z: base.z + dz }, center = { x: cell.x + .5, y: cell.y, z: cell.z + .5 };
    if (!solid(blockAt({ ...cell, y: cell.y - 1 })) || !open(blockAt(cell)) || !open(blockAt({ ...cell, y: cell.y + 1 }))) continue;

    if (inBreath(clouds, center, DIMENSION_HAZARD_POLICY.breath_margin_blocks + 1)) continue;

    if (!NEIGHBORS.every(([x, z]) => groundUnder(blockAt, cell.x + x, cell.y, cell.z + z))) continue;
    const distance = Math.hypot(center.x - feet.x, center.z - feet.z) + Math.abs(dy) * .5;
    if (!best || distance < best.distance) best = { distance, position: center };
  }
  return best?.position ?? null;
}



export function breathStepCost(bot) {
  const self = bot?.entity?.position;
  if (!self || !(bot.game?.dimension || "").includes("end")) return null;
  const clouds = breathClouds(bot, self, DIMENSION_HAZARD_POLICY.breath_radius_blocks * 2);
  if (!clouds.length) return null;
  const around = clouds.filter(cloud => inBreath([cloud], self)), apart = clouds.filter(cloud => !around.includes(cloud));
  return block => {
    if (!block?.position) return 0;
    const cell = { x: block.position.x + .5, y: block.position.y, z: block.position.z + .5 };
    return inBreath(apart, cell) ? 100 : inBreath(around, cell) ? 4 : 0;
  };
}
