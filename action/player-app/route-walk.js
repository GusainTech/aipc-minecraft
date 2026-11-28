import { ROUTE_WALK_POLICY } from "../gameplay-policy.js";





const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const weighted = (a, b) => Math.hypot(a.x - b.x, (a.y - b.y) * ROUTE_WALK_POLICY.vertical_weight, a.z - b.z);

export const standingPoint = cell => ({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 });
const lengthOf = points => points.slice(1).reduce((sum, point, index) => sum + distance(points[index], point), 0);
const nearest = (points, at, measure) => points.reduce((found, cell, index) => {
  const gap = measure(at, standingPoint(cell));
  return gap < found.gap ? { index, gap } : found;
}, { index: -1, gap: Infinity });





export function routeTarget(goal) {
  const point = goal?.entity?.position ?? goal?.pos ?? goal?.plan?.target ?? goal;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.z)) return null;
  return { x: point.x, y: Number.isFinite(point.y) ? point.y : null, z: point.z };
}






export function planRouteWalk(routes, { start, target }) {
  const policy = ROUTE_WALK_POLICY, across = target.y == null;
  const toTarget = across ? (a, b) => Math.hypot(a.x - b.x, a.z - b.z) : distance, straight = toTarget(start, target);
  let best = null;
  for (const route of Array.isArray(routes) ? routes : []) {
    const points = route.points || [];
    if (points.length < 2) continue;
    const entry = nearest(points, start, weighted), exit = nearest(points, target, toTarget);
    const part = entry.index <= exit.index ? points.slice(entry.index, exit.index + 1) : points.slice(exit.index, entry.index + 1).reverse();
    const along = lengthOf(part);
    if (!(entry.gap <= policy.join_blocks && exit.gap <= policy.exit_blocks && along >= policy.min_walk_blocks
      && along <= policy.detour_factor * straight + policy.detour_extra_blocks)) continue;
    const cost = entry.gap + along + exit.gap;
    if (!best || cost < best.cost) best = { name: route.name, points: part, entry_index: entry.index, exit_index: exit.index,
      reversed: entry.index > exit.index, along_blocks: along, join_blocks: entry.gap, leave_blocks: exit.gap, cost };
  }
  return best;
}



export function legTarget(points, index) {
  let next = index + 1, along = distance(points[index], points[next]);
  while (next + 1 < points.length && along + distance(points[next], points[next + 1]) <= ROUTE_WALK_POLICY.leg_blocks)
    along += distance(points[next], points[++next]);
  return next;
}



export function resumeIndex(points, feet, reached, aimed) {
  const from = Math.max(0, reached - 1), to = Math.min(points.length - 1, aimed + 2);
  return from + nearest(points.slice(from, to + 1), feet, weighted).index;
}
