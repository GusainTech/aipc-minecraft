import { PORTAL_POLICY } from "../../action/gameplay-policy.js";







const key = c => `${c.x},${c.y},${c.z}`;
const NEIGHBORS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const lower = (a, b) => a.y - b.y || a.x - b.x || a.z - b.z;

export function groupPortalCells(cells) {
  const byKey = new Map(cells.map(c => [key(c.position), c])), seen = new Set(), portals = [];
  for (const start of cells) {
    if (seen.has(key(start.position))) continue;
    const group = [], queue = [start];
    seen.add(key(start.position));
    while (queue.length) {
      const here = queue.pop();
      group.push(here);
      for (const [dx, dy, dz] of NEIGHBORS) {
        const next = byKey.get(key({ x: here.position.x + dx, y: here.position.y + dy, z: here.position.z + dz }));
        if (next && next.name === start.name && !seen.has(key(next.position))) { seen.add(key(next.position)); queue.push(next); }
      }
    }
    const cellsOf = group.map(c => c.position).sort(lower);
    portals.push({ name: start.name, cell: { ...cellsOf[0] }, cells: cellsOf.length,
      ...(start.axis ? { axis: start.axis } : {}) });
  }
  return portals;
}

export function scanPortals(bot, { radius = PORTAL_POLICY.nearby_radius_blocks } = {}) {
  const ids = PORTAL_POLICY.blocks.map(name => bot?.registry?.blocksByName?.[name]?.id).filter(Number.isInteger);
  if (!ids.length || typeof bot?.findBlocks !== "function" || !bot.entity?.position) return null;
  let found = [];
  try { found = bot.findBlocks({ matching: ids, maxDistance: radius, count: PORTAL_POLICY.scan_cells }); }
  catch { return null; }
  const cells = found.map(position => {
    const block = bot.blockAt?.(position);
    return block?.name && PORTAL_POLICY.blocks.includes(block.name)
      ? { name: block.name, position: { x: position.x, y: position.y, z: position.z }, axis: block.getProperties?.().axis ?? null } : null;
  }).filter(Boolean);
  const center = bot.entity.position;
  return { dimension: bot.game?.dimension ?? null, center: { x: center.x, y: center.y, z: center.z }, radius,
    complete: found.length < PORTAL_POLICY.scan_cells, portals: groupPortalCells(cells) };
}
