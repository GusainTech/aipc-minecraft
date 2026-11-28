import { Vec3 } from 'vec3';

const FACES = [
  { vector: new Vec3(0, 1, 0), face: 1 },
  { vector: new Vec3(0, -1, 0), face: 0 },
  { vector: new Vec3(1, 0, 0), face: 5 },
  { vector: new Vec3(-1, 0, 0), face: 4 },
  { vector: new Vec3(0, 0, 1), face: 3 },
  { vector: new Vec3(0, 0, -1), face: 2 },
];
const AXES = ['x', 'y', 'z'];
const nativeFace = v => v.x ? (v.x > 0 ? 5 : 4) : v.y ? (v.y > 0 ? 1 : 0) : v.z ? (v.z > 0 ? 3 : 2) : null;






export function selectVisibleDigAim(bot, block, { reach = 5 } = {}) {
  if (!block?.shapes || typeof bot.world?.raycast !== 'function') return null;
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  const center = block.position.offset(.5, .5, .5);
  if (block.shapes.length === 0) {



    if (!block.diggable || ['air', 'cave_air', 'void_air', 'water', 'lava'].includes(block.name)) return null;
    const direction = center.minus(eye), distance = direction.norm();
    if (distance < 1e-8 || distance > reach) return null;
    const hit = bot.world.raycast(eye, direction.normalize(), distance);
    if (hit && !hit.position?.equals(block.position)) return null;
    return { vector: 'auto', face: 1, aim: center, intersection: null, distance, basis: 'empty_shape_center_collision_segment' };
  }

  const candidates = FACES.map(({ vector }) => vector);
  for (const shape of block.shapes) {


    const lo = shape.slice(0, 3).map(value => Math.max(0, value));
    const hi = shape.slice(3).map(value => Math.min(1, value));
    if (hi.some((value, axis) => value <= lo[axis])) continue;
    for (const { vector: normal, face } of FACES) {
      const local = new Vec3(...lo.map((value, axis) => (value + hi[axis]) / 2));
      for (let axis = 0; axis < 3; axis++) {
        if (normal[AXES[axis]]) local[AXES[axis]] = normal[AXES[axis]] > 0 ? hi[axis] : lo[axis];
      }
      const vector = block.position.plus(local).minus(center).scaled(2);
      if (nativeFace(vector) === face) candidates.push(vector);
    }
  }
  let best = null;
  const seen = new Set();
  for (const vector of candidates) {
    if (seen.has(vector.toString())) continue;
    seen.add(vector.toString());
    const aim = center.plus(vector.scaled(.5)), direction = aim.minus(eye);
    if (direction.norm() < 1e-8) continue;
    const hit = bot.world.raycast(eye, direction.normalize(), reach);
    const face = nativeFace(vector);
    if (!hit?.position?.equals(block.position) || hit.face !== face || !hit.intersect) continue;
    const distance = eye.distanceTo(hit.intersect);
    if (distance > reach || (best && distance >= best.distance)) continue;
    best = { vector, face, aim, intersection: hit.intersect, distance };
  }
  return best;
}
