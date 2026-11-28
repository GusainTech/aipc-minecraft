import { Vec3 } from "vec3";







export const BALLISTICS_POLICY = Object.freeze({ speed: 3, drag: 0.99, gravity: 0.05, max_ticks: 100, hit_blocks: 0.6,
  pitch_step: 0.002, step_blocks: 0.25 });
const STOPS = block => !!block && (block.boundingBox === "block" || /iron_bars|glass_pane|_fence$/.test(block.name || ""));


export function flight(from, yaw, pitch, { speed = BALLISTICS_POLICY.speed, ticks = BALLISTICS_POLICY.max_ticks } = {}) {
  let p = { ...from }, v = { x: -Math.sin(yaw) * Math.cos(pitch) * speed, y: Math.sin(pitch) * speed, z: -Math.cos(yaw) * Math.cos(pitch) * speed };
  const points = [{ ...p }];
  for (let i = 0; i < ticks; i++) {
    p = { x: p.x + v.x, y: p.y + v.y, z: p.z + v.z };
    points.push(p);
    v = { x: v.x * BALLISTICS_POLICY.drag, y: v.y * BALLISTICS_POLICY.drag - BALLISTICS_POLICY.gravity, z: v.z * BALLISTICS_POLICY.drag };
    if (p.y < from.y - 64) break;
  }
  return points;
}


export function flightToward(points, target, blockAt = null, hit = BALLISTICS_POLICY.hit_blocks) {
  let best = { gap: Infinity, index: -1 };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, len2 = dx * dx + dy * dy + dz * dz;
    const t = len2 ? Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy + (target.z - a.z) * dz) / len2)) : 0;
    const gap = Math.hypot(a.x + dx * t - target.x, a.y + dy * t - target.y, a.z + dz * t - target.z);
    if (gap < best.gap) best = { gap, index: i };
  }
  let stop = null;
  if (blockAt) {
    outer: for (let i = 1; i <= best.index; i++) {
      const a = points[i - 1], b = points[i], length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      const steps = Math.max(1, Math.ceil(length / BALLISTICS_POLICY.step_blocks));
      for (let s = 1; s <= steps; s++) {
        const q = { x: a.x + (b.x - a.x) * s / steps, y: a.y + (b.y - a.y) * s / steps, z: a.z + (b.z - a.z) * s / steps };
        if (Math.hypot(q.x - target.x, q.y - target.y, q.z - target.z) < hit) break outer;
        const cell = new Vec3(Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)), block = blockAt(cell);
        if (STOPS(block)) { stop = { x: cell.x, y: cell.y, z: cell.z, name: block.name }; break outer; }
      }
    }
  }
  return { gap: best.gap, ticks: best.index, stop };
}

export function aimArrow(from, target, blockAt = null, options = {}) {
  const yaw = Math.atan2(-(target.x - from.x), -(target.z - from.z)), hit = options.hit ?? BALLISTICS_POLICY.hit_blocks;
  let best = null;
  for (let pitch = -Math.PI / 2 + 0.01; pitch <= Math.PI / 2 - 0.01; pitch += BALLISTICS_POLICY.pitch_step) {
    const result = flightToward(flight(from, yaw, pitch, options), target, null, hit);
    if (result.gap <= Math.min(hit, BALLISTICS_POLICY.hit_blocks) && (!best || Math.abs(pitch) < Math.abs(best.pitch) || result.gap < best.gap && Math.abs(pitch - best.pitch) < 0.02))
      best = { pitch, gap: result.gap, ticks: result.ticks };

  }
  if (!best) return { reason: "out_of_range", yaw };
  const check = blockAt ? flightToward(flight(from, yaw, best.pitch, options), target, blockAt, hit) : { stop: null };
  return { yaw, pitch: best.pitch, ticks: best.ticks, miss_blocks: +best.gap.toFixed(2), ...(check.stop ? { blocked_by: check.stop, reason: "blocked" } : {}) };
}


export function shootingSpot(blockAt, feet, target, { radius = 8, away = 20, hit } = {}) {
  const solid = block => !!block && block.boundingBox === "block";
  const open = block => !!block && block.boundingBox === "empty" && !/lava|fire|portal/.test(block.name || "");
  const base = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }, spots = [];
  for (let r = 2; r <= radius; r += 2) for (let a = 0; a < 16; a++) for (const dy of [0, 1, -1, 2, -2]) {
    const x = base.x + Math.round(Math.cos(a * Math.PI / 8) * r), z = base.z + Math.round(Math.sin(a * Math.PI / 8) * r), y = base.y + dy;
    if (!solid(blockAt(new Vec3(x, y - 1, z))) || !open(blockAt(new Vec3(x, y, z))) || !open(blockAt(new Vec3(x, y + 1, z)))) continue;
    spots.push({ x, y, z, distance: Math.hypot(x + .5 - feet.x, z + .5 - feet.z) });
  }


  const flat = Math.hypot(target.x - feet.x, target.z - feet.z) || 1, ux = (feet.x - target.x) / flat, uz = (feet.z - target.z) / flat;
  for (let d = 3; d <= away; d += 3) for (const dy of [0, 1, -1, 2, -2]) {
    const x = Math.floor(feet.x + ux * d), z = Math.floor(feet.z + uz * d), y = base.y + dy;
    if (!solid(blockAt(new Vec3(x, y - 1, z))) || !open(blockAt(new Vec3(x, y, z))) || !open(blockAt(new Vec3(x, y + 1, z)))) continue;
    spots.push({ x, y, z, distance: radius + d });
  }
  spots.sort((a, b) => a.distance - b.distance);


  const OFFSETS = [[0, 0], [.25, 0], [-.25, 0], [0, .25], [0, -.25]];
  for (const spot of spots.slice(0, 64)) {
    const aim = aimArrow({ x: spot.x + .5, y: spot.y + 1.62, z: spot.z + .5 }, target, blockAt, { hit });
    if (aim.reason) continue;
    if (OFFSETS.slice(1).every(([ox, oz]) => !aimArrow({ x: spot.x + .5 + ox, y: spot.y + 1.62, z: spot.z + .5 + oz }, target, blockAt, { hit }).reason))
      return { x: spot.x, y: spot.y, z: spot.z, aim };
  }
  return null;
}
