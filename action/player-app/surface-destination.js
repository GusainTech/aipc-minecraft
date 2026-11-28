import { Vec3 } from "vec3";
import { SURFACE_POLICY } from "../gameplay-policy.js";
import { dryAround } from "./surface.js";

const key = p => `${p.x},${p.y},${p.z}`;
const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const top = block => block?.shapes?.length ? block.position.y + Math.max(...block.shapes.map(shape => shape[4])) : null;
const point = block => {
  const y = top(block);
  return y == null ? null : new Vec3(block.position.x + .5, y, block.position.z + .5);
};





export function surfaceLandings(blockAt, reference, anchor, { footing, occupied = () => false,
  prune = () => false, exact = false, tolerance = SURFACE_POLICY.destination_height_tolerance_blocks } = {}) {
  const found = [], queue = [anchor], seen = new Set();
  for (let index = 0; index < queue.length; index++) {
    const cell = queue[index], id = key(cell);
    if (seen.has(id)) continue;
    seen.add(id);
    if (Math.hypot(cell.x + .5 - reference.x, cell.z + .5 - reference.z) > SURFACE_POLICY.destination_surface_blocks) continue;
    const block = blockAt(cell), feet = point(block);


    if (!feet || Math.abs(feet.y - reference.y) > 1 + tolerance) continue;
    const standing = footing(feet);
    if (standing.supported !== true || standing.unknown_cells || standing.known_hazards?.length || standing.medium !== "air"
      || key(standing.support?.position ?? {}) !== id) continue;
    const obstructions = standing.body_obstructions || [];
    if (standing.body_clear !== true && (!obstructions.length || obstructions.some(b => !/_leaves$/.test(b.name) || !prune(blockAt(new Vec3(b.position.x, b.position.y, b.position.z)))))) continue;
    found.push({ position: feet, support: { position: cell.clone(), name: block.name }, occupied: occupied(feet),
      level: Math.abs(feet.y - reference.y) <= tolerance,
      near: feet.distanceTo(reference) <= SURFACE_POLICY.destination_range_blocks });
    for (const [dx, dz] of sides) for (const dy of [-1, 0, 1]) queue.push(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz));
  }


  return { surface: found, landings: found.filter(cell => cell.level && !cell.occupied && (exact ? key(cell.support.position) === key(anchor) : cell.near)) };
}




export function surfaceEntries(blockAt, from, landings, { footing, occupied = () => false, clearable,
  radius = SURFACE_POLICY.destination_approach_blocks } = {}) {
  const found = new Map(), level = Math.floor(from.y);
  for (const landing of landings) for (const [dx, dz] of sides) {
    const x = landing.support.position.x + dx, z = landing.support.position.z + dz;
    if (Math.hypot(x + .5 - from.x, z + .5 - from.z) > radius) continue;
    for (let y = level + 1; y >= level - 1; y--) {
      const floor = blockAt(new Vec3(x, y - 1, z)), feet = point(floor);
      if (!feet || feet.y >= landing.position.y || !dryAround(blockAt, new Vec3(x, y, z)) || occupied(feet)) continue;
      const standing = footing(feet);
      if (standing.supported !== true || standing.unknown_cells || standing.known_hazards?.length || standing.medium !== "air"
        || key(standing.support?.position ?? {}) !== key(floor.position)) continue;
      let dug = 0, safe = true;
      for (let height = Math.floor(feet.y); height <= Math.ceil(landing.position.y) + 1; height++) {
        const block = blockAt(new Vec3(x, height, z));
        if (!block || !clearable(block)) { safe = false; break; }
        if (block.boundingBox !== "empty") dug++;
      }
      if (!safe) continue;
      const entry = { position: feet, landing, dug, distance: feet.distanceTo(from) }, id = key(feet), previous = found.get(id);
      if (!previous || entry.dug < previous.dug) found.set(id, entry);
    }
  }
  return [...found.values()].sort((a, b) => a.dug - b.dug || a.distance - b.distance
    || a.landing.position.distanceTo(from) - b.landing.position.distanceTo(from));
}
