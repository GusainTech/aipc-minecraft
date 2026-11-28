

export function buildSearchCheckpoint({ check, yieldTurn, now = Date.now, sliceMs = 20 }) {
  let started = now();
  return () => {
    check();
    if (now() - started < sliceMs) return null;
    return Promise.resolve(yieldTurn()).then(() => { started = now(); check(); });
  };
}

const DIRECTIONS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [1, 0, 0], [-1, 0, 0]];
const SUPPORT_DIRECTIONS = [[0, -1, 0], [0, 0, -1], [0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0]];
const key = p => `${p.x},${p.y},${p.z}`;



export function placementDistance(p, target, reach) {
  return Math.max(0, Math.abs(p.x - target.x) - reach)
    + Math.max(0, Math.abs(p.z - target.z) - reach)
    + Math.max(0, target.y - reach - 1 - p.y, p.y - target.y - reach);
}

class Frontier {
  #heap = [];
  get size() { return this.#heap.length; }
  #before(a, b) { return a.g + a.h < b.g + b.h || a.g + a.h === b.g + b.h && a.h < b.h; }
  push(value) {
    const heap = this.#heap;
    let i = heap.length;
    heap.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.#before(value, heap[parent])) break;
      heap[i] = heap[parent]; i = parent;
    }
    heap[i] = value;
  }
  pop() {
    const heap = this.#heap, first = heap[0], last = heap.pop();
    if (!heap.length) return first;
    let i = 0;
    while (i * 2 + 1 < heap.length) {
      let child = i * 2 + 1;
      if (child + 1 < heap.length && this.#before(heap[child + 1], heap[child])) child++;
      if (!this.#before(heap[child], last)) break;
      heap[i] = heap[child]; i = child;
    }
    heap[i] = last;
    return first;
  }
}



export async function searchBuildFlight({ start, target, reach, bounds, canEnter, isGoal, maxNodes, checkpoint }) {
  const open = new Frontier(), best = new Map(), closed = new Set();
  const first = { p: start, g: 0, h: placementDistance(start, target, reach), parent: null };
  best.set(key(start), first); open.push(first);
  let examined = 0;
  while (open.size && examined < maxNodes) {
    const pending = checkpoint(); if (pending) await pending;
    const node = open.pop(), id = key(node.p);
    if (closed.has(id) || best.get(id) !== node) continue;
    if (node.parent && !canEnter(node.p)) continue;
    closed.add(id); examined++;
    if (isGoal(node.p)) {
      const path = [];
      for (let at = node; at; at = at.parent) path.push(at.p);
      path.reverse();
      return { path: path.slice(1).every(canEnter) ? path : null, examined };
    }
    for (const [dx, dy, dz] of DIRECTIONS) {
      const p = { x: node.p.x + dx, y: node.p.y + dy, z: node.p.z + dz }, nextId = key(p);
      if (closed.has(nextId) || p.x < bounds.min.x || p.x > bounds.max.x || p.y < bounds.min.y || p.y > bounds.max.y || p.z < bounds.min.z || p.z > bounds.max.z) continue;
      const previous = best.get(nextId), g = node.g + 1;
      if (previous && previous.g <= g || !canEnter(p)) continue;
      const next = { p, g, h: placementDistance(p, target, reach), parent: node };
      best.set(nextId, next); open.push(next);
    }
  }
  return { path: null, examined };
}




export function buildSupportSearch({ free, canAttach, checkpoint, maxDepth, maxNodes, cacheSize = 50000 }) {
  const facts = new Map();
  const inspect = p => {
    const id = key(p);
    let value = facts.get(id);
    if (value) return value;
    const available = free(p);
    value = { free: available, attached: available && canAttach(p) };
    if (facts.size >= cacheSize) facts.clear();
    facts.set(id, value);
    return value;
  };
  return {
    clear: () => facts.clear(),
    invalidate(position) {
      facts.delete(key(position));
      for (const [dx, dy, dz] of DIRECTIONS) facts.delete(key({ x: position.x + dx, y: position.y + dy, z: position.z + dz }));
    },
    async find(starts) {
      const queue = starts.filter(p => inspect(p).free).map(p => ({ p, depth: 1 }));
      const parent = new Map(queue.map(({ p }) => [key(p), null]));
      for (let i = 0; i < queue.length; i++) {
        const pending = checkpoint(); if (pending) await pending;
        const { p, depth } = queue[i];
        if (!inspect(p).free) continue;
        if (inspect(p).attached) {
          const path = [];
          for (let at = p; at; at = parent.get(key(at))) path.push(at);
          return path.every(spot => inspect(spot).free) && inspect(path[0]).attached ? path : null;
        }
        if (depth >= maxDepth || parent.size >= maxNodes) continue;
        for (const [dx, dy, dz] of SUPPORT_DIRECTIONS) {
          const next = { x: p.x + dx, y: p.y + dy, z: p.z + dz }, id = key(next);
          if (parent.has(id) || !inspect(next).free) continue;
          parent.set(id, p); queue.push({ p: next, depth: depth + 1 });
        }
      }
      return null;
    }
  };
}
