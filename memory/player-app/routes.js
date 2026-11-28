




export const ROUTE_POLICY = Object.freeze({ limit: 24, name_characters: 60, note_characters: 160, max_points: 256,


  point_spacing_blocks: 4, straight_tolerance_blocks: 0.75,





  gap_blocks: 6, teleport_blocks: 12,

  endpoint_blocks: 4, min_length_blocks: 6 });

const finite = value => value && [value.x, value.y, value.z].every(Number.isFinite);
export const routeCell = value => finite(value) ? { x: Math.floor(value.x), y: Math.floor(value.y + 1e-6), z: Math.floor(value.z) } : null;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
const key = cell => `${cell.x},${cell.y},${cell.z}`;
export const routeName = name => typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
export const routeKey = name => routeName(name).toLowerCase();
export const pointsOf = route => route.points.map(([x, y, z]) => ({ x, y, z }));
export const routeLength = points => points.slice(1).reduce((sum, point, index) => sum + distance(points[index], point), 0);




function legBetween(piece, from, to) {
  const gap = (sample, point) => distance(sample, { x: point.x + 0.5, y: point.y, z: point.z + 0.5 });
  const near = (sample, point) => point && gap(sample, point) <= ROUTE_POLICY.endpoint_blocks;

  const closest = (k, point) => {
    let best = k;
    for (let m = k - 1; m >= 0 && near(piece[m], point); m--) if (gap(piece[m], point) < gap(piece[best], point)) best = m;
    return best;
  };
  if (from && to) {
    for (let j = piece.length - 1; j >= 0; j--) {
      const reached = near(piece[j], to) ? to : near(piece[j], from) ? from : null;
      if (!reached) continue;
      const other = reached === to ? from : to;
      for (let i = j - 1; i >= 0; i--) if (near(piece[i], other) && !near(piece[i], reached)) {
        const leg = piece.slice(closest(i, other), closest(j, reached) + 1);
        return reached === to ? leg : leg.reverse();
      }
    }
    return null;
  }
  if (from) { for (let i = piece.length - 1; i >= 0; i--) if (near(piece[i], from)) return piece.slice(closest(i, from)); return null; }
  for (let j = piece.length - 1; j >= 0; j--) if (near(piece[j], to)) return piece.slice(0, closest(j, to) + 1);
  return null;
}



function withoutLoops(cells) {
  const kept = [], index = new Map();
  const cut = at => { for (const removed of kept.splice(at + 1)) index.delete(key(removed)); };
  for (const cell of cells) {

    const again = index.get(key(cell));
    if (again !== undefined) { cut(again); continue; }

    let back = -1;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const at = index.get(key({ x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }));
      if (at !== undefined && at <= kept.length - 3 && (back < 0 || at < back)) back = at;
    }
    if (back >= 0) cut(back);
    index.set(key(cell), kept.length);
    kept.push(cell);
  }
  return kept;
}


function bends(cells, tolerance) {
  const keep = new Array(cells.length).fill(false);
  keep[0] = keep[cells.length - 1] = true;
  const stack = [[0, cells.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    const a = cells[first], b = cells[last], ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }, span = Math.hypot(ab.x, ab.y, ab.z);
    let farthest = -1, most = tolerance;
    for (let i = first + 1; i < last; i++) {
      const ap = { x: cells[i].x - a.x, y: cells[i].y - a.y, z: cells[i].z - a.z };
      const off = span === 0 ? Math.hypot(ap.x, ap.y, ap.z)
        : Math.hypot(ap.y * ab.z - ap.z * ab.y, ap.z * ab.x - ap.x * ab.z, ap.x * ab.y - ap.y * ab.x) / span;
      if (off > most) { most = off; farthest = i; }
    }
    if (farthest < 0) continue;
    keep[farthest] = true;
    stack.push([first, farthest], [farthest, last]);
  }
  return keep;
}

function thinned(cells, spacing) {
  const keep = bends(cells, ROUTE_POLICY.straight_tolerance_blocks), points = [cells[0]];
  for (let i = 1; i < cells.length; i++)
    if (keep[i] || i === cells.length - 1 || distance(points.at(-1), cells[i + 1]) > spacing) points.push(cells[i]);
  return points;
}



export function routeFromTrail(samples, { dimension, from = null, to = null } = {}) {
  const trail = (Array.isArray(samples) ? samples : []).filter(sample => sample?.dimension === dimension && finite(sample));
  if (trail.length < 2) return { problem: "no_walk" };
  const pieces = [[trail[0]]];
  for (let i = 1; i < trail.length; i++) {
    const apart = distance(trail[i - 1], trail[i]);
    if (apart > ROUTE_POLICY.teleport_blocks || apart > ROUTE_POLICY.gap_blocks && trail[i].after_unseen) pieces.push([]);
    pieces.at(-1).push(trail[i]);
  }
  let leg = pieces.at(-1);
  if (from || to) {
    leg = null;
    for (const piece of pieces.toReversed()) if ((leg = legBetween(piece, from, to))) break;
    if (!leg) return { problem: "not_between", walk: walkSeen(pieces) };
  }
  const cells = withoutLoops(leg.map(routeCell).filter((cell, i, all) => i === 0 || !same(cell, all[i - 1])));
  if (cells.length < 2 || routeLength(cells) < ROUTE_POLICY.min_length_blocks) return { problem: "too_short", walk: walkSeen(pieces) };
  let spacing = ROUTE_POLICY.point_spacing_blocks, points = thinned(cells, spacing);
  while (points.length > ROUTE_POLICY.max_points) points = thinned(cells, spacing *= 1.5);
  if (points.length > ROUTE_POLICY.max_points) return { problem: "too_long", walk: walkSeen(pieces) };
  return { points: points.map(point => [point.x, point.y, point.z]), seconds: Math.round(Math.abs(leg.at(-1).at - leg[0].at) / 1000) };
}


function walkSeen(pieces) {
  const piece = pieces.at(-1);
  return { from: routeCell(piece[0]), to: routeCell(piece.at(-1)), pieces: pieces.length };
}

const WALKS = ["times", "arrived"];
export function storedRoute(value) {
  const name = routeName(value?.name), at = typeof value?.set_at === "string" ? Date.parse(value.set_at) : NaN;
  if (!name || name.length > ROUTE_POLICY.name_characters || typeof value.dimension !== "string" || !value.dimension
    || !["player", "self"].includes(value.set_by) || !Number.isFinite(at) || !Array.isArray(value.points)
    || value.points.length < 2 || value.points.length > ROUTE_POLICY.max_points
    || !value.points.every(point => Array.isArray(point) && point.length === 3 && point.every(Number.isInteger))) return null;
  const walks = value.walks && WALKS.every(field => Number.isInteger(value.walks[field]) && value.walks[field] >= 0)
    ? { times: value.walks.times, arrived: value.walks.arrived,
      ...(typeof value.walks.last_at === "string" ? { last_at: value.walks.last_at } : {}),
      ...(typeof value.walks.last_status === "string" ? { last_status: value.walks.last_status } : {}),
      ...(Number.isFinite(value.walks.last_seconds) ? { last_seconds: value.walks.last_seconds } : {}) } : null;
  return { name, dimension: value.dimension, points: value.points.map(point => [...point]),
    note: typeof value.note === "string" && value.note ? value.note.slice(0, ROUTE_POLICY.note_characters) : null,
    walked_by: typeof value.walked_by === "string" && value.walked_by ? value.walked_by : "self",
    set_by: value.set_by, ...(typeof value.requested_by === "string" && value.requested_by ? { requested_by: value.requested_by } : {}),
    set_how: typeof value.set_how === "string" ? value.set_how : "restored", set_at: new Date(at).toISOString(), ...(walks ? { walks } : {}) };
}


export function routeSummary(route) {
  const points = pointsOf(route), heights = points.map(point => point.y);
  return { name: route.name, dimension: route.dimension, from: points[0], to: points.at(-1),
    length_blocks: Math.round(routeLength(points)), lowest_y: Math.min(...heights), highest_y: Math.max(...heights), points: points.length,
    walked_by: route.walked_by, note: route.note, set_by: route.set_by, ...(route.requested_by ? { requested_by: route.requested_by } : {}),
    set_at: route.set_at, ...(route.walks ? { walks: { ...route.walks } } : {}) };
}
