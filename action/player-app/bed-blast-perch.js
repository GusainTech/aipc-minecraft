import { Vec3 } from "vec3";
import { BED_BLAST_POLICY } from "../gameplay-policy.js";











export function findPodium(blockAt, { fromY = 100, toY = 30 } = {}) {
  for (let y = fromY; y >= toY; y--) {
    if (blockAt(new Vec3(0, y, 0))?.name !== "bedrock") continue;

    let bottom = y;
    while (blockAt(new Vec3(0, bottom - 1, 0))?.name === "bedrock") bottom--;
    return { top: { x: 0, y, z: 0 }, base_y: bottom, center: { x: 0.5, y: bottom, z: 0.5 } };
  }
  return null;
}


export function perchBedCells(podium, from, { radius = BED_BLAST_POLICY.head_offset_blocks } = {}) {
  const angle = Math.atan2(from.z - podium.center.z, from.x - podium.center.x), cells = [];
  for (const spread of [0, 0.35, -0.35, 0.7, -0.7]) for (const reach of [radius, radius - 1, radius + 1, radius - 2]) {
    const a = angle + spread, x = Math.floor(podium.center.x + Math.cos(a) * reach), z = Math.floor(podium.center.z + Math.sin(a) * reach);
    for (const y of [podium.base_y + 1, podium.base_y + 2, podium.base_y]) {
      const key = `${x},${y},${z}`;
      if (!cells.some(cell => `${cell.x},${cell.y},${cell.z}` === key)) cells.push({ x, y, z });
    }
  }
  return cells;
}
