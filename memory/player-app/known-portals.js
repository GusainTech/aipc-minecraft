import { PORTAL_POLICY } from "../../action/gameplay-policy.js";
import { portalLeadsTo } from "../../observation/portal-dimensions.js";









const cellOf = value => [value?.x, value?.y, value?.z].every(Number.isInteger) ? { x: value.x, y: value.y, z: value.z } : null;
const time = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
const sameCell = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z;

const close = (a, b, blocks = 3) => a && b && Math.abs(a.x - b.x) <= blocks && Math.abs(a.y - b.y) <= blocks && Math.abs(a.z - b.z) <= blocks;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function storedPortal(value) {
  const cell = cellOf(value?.cell);
  if (!cell || !PORTAL_POLICY.blocks.includes(value?.name) || typeof value.dimension !== "string" || !value.dimension) return null;
  const link = value.link && typeof value.link.dimension === "string" ? { dimension: value.link.dimension, cell: cellOf(value.link.cell) } : null;
  const sources = Array.isArray(value.sources) ? [...new Set(value.sources.filter(source => ["nearby", "used", "player"].includes(source)))] : [];
  const usedBy = Array.isArray(value.used_by) ? [...new Set(value.used_by.filter(name => typeof name === "string" && name))].slice(0, 8) : [];
  return { name: value.name, dimension: value.dimension, cell, first_seen_at: time(value.first_seen_at), last_seen_at: time(value.last_seen_at),
    ...(time(value.last_used_at) ? { last_used_at: value.last_used_at } : {}), ...(value.lit === false ? { lit: false, unlit_at: time(value.unlit_at) } : {}), sources, used_by: usedBy, link };
}

const findPortal = (world, { dimension, name, cell }) => (world.portals || []).find(portal => portal.dimension === dimension && portal.name === name
  && (sameCell(portal.cell, cell) || close(portal.cell, cell)));
function upsert(world, { dimension, name, cell }, at, source) {
  world.portals ||= [];
  let portal = findPortal(world, { dimension, name, cell }), added = false;
  if (!portal) {
    portal = { name, dimension, cell: { ...cell }, first_seen_at: at, last_seen_at: at, sources: [], used_by: [], link: null };
    world.portals.push(portal);
    added = true;
  }
  portal.last_seen_at = at;
  if (portal.lit === false) { delete portal.lit; delete portal.unlit_at; added = true; }
  if (!portal.sources.includes(source)) { portal.sources.push(source); added = true; }
  return { portal, added };
}


function trim(world) {
  const limit = PORTAL_POLICY.remembered_portals;
  if ((world.portals || []).length <= limit) return;
  const rank = portal => [portal.sources.includes("used") ? 1 : 0, portal.last_seen_at || ""];
  world.portals.sort((a, b) => rank(a)[0] - rank(b)[0] || String(rank(a)[1]).localeCompare(String(rank(b)[1])));
  world.portals.splice(0, world.portals.length - limit);
}



export function observePortals(world, scan, { at, blockName = null } = {}) {
  if (!scan?.dimension || !Array.isArray(scan.portals) || !time(at)) return false;
  let changed = false;
  const matched = new Set();
  for (const seen of scan.portals) {
    const { portal, added } = upsert(world, { dimension: scan.dimension, name: seen.name, cell: seen.cell }, at, "nearby");
    matched.add(portal);
    changed ||= added;
  }
  if (scan.complete && typeof blockName === "function" && scan.center) {
    for (let index = world.portals.length - 1; index >= 0; index--) {
      const portal = world.portals[index];
      if (portal.dimension !== scan.dimension || matched.has(portal)
        || distance(scan.center, { x: portal.cell.x + .5, y: portal.cell.y + .5, z: portal.cell.z + .5 }) > scan.radius - 1) continue;
      const name = blockName(portal.cell);
      if (name == null || name === portal.name || portal.lit === false) continue;
      portal.lit = false;
      portal.unlit_at = at;
      changed = true;
    }
  }
  trim(world);
  return changed;
}



export function recordPortalTravel(world, { from, to, at }) {
  if (!from?.dimension || !PORTAL_POLICY.blocks.includes(from.name) || !cellOf(from.cell) || !time(at)) return false;
  const start = upsert(world, { dimension: from.dimension, name: from.name, cell: cellOf(from.cell) }, at, "used").portal;
  start.last_used_at = at;
  if (to?.dimension && cellOf(to.cell) && PORTAL_POLICY.blocks.includes(to.name)) {
    const end = upsert(world, { dimension: to.dimension, name: to.name, cell: cellOf(to.cell) }, at, "used").portal;
    end.last_used_at = at;
    start.link = { dimension: end.dimension, cell: { ...end.cell } };
    end.link = { dimension: start.dimension, cell: { ...start.cell } };
  } else if (to?.dimension) start.link = { dimension: to.dimension, cell: null };
  trim(world);
  return true;
}


export function recordPlayerPortal(world, use, { at }) {
  if (!use?.portal_dimension || !cellOf(use.portal_cell) || !PORTAL_POLICY.blocks.includes(use.portal) || !time(at)) return false;
  const { portal } = upsert(world, { dimension: use.portal_dimension, name: use.portal, cell: cellOf(use.portal_cell) }, at, "player");
  portal.used_by = [use.player, ...portal.used_by.filter(name => name !== use.player)].slice(0, 8);
  portal.last_used_at = at;
  trim(world);
  return true;
}



export function knownPortalsView(world, observation) {
  const dimension = observation?.world?.dimension ?? null, here = observation?.self?.position;
  const at = here && [here.x, here.y, here.z].every(Number.isFinite) ? here : null;
  const all = world?.portals || [];
  const local = all.filter(portal => !dimension || portal.dimension === dimension).map(portal => ({ portal,
    distance: at ? Math.round(distance(at, { x: portal.cell.x + .5, y: portal.cell.y, z: portal.cell.z + .5 })) : null }))
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0));
  const shown = local.slice(0, PORTAL_POLICY.listed_portals).map(({ portal, distance }) => ({ name: portal.name, position: { ...portal.cell }, distance,
    leads_to: portal.link ? { dimension: portal.link.dimension, position: portal.link.cell ? { ...portal.link.cell } : null }
      : { dimension: portalLeadsTo(portal.name, portal.dimension), position: null },
    i_went_through: portal.sources.includes("used"), ...(portal.lit === false ? { lit: false } : {}), ...(portal.used_by.length ? { used_by: [...portal.used_by] } : {}) }));

  const arrival = dimension && dimension !== "overworld" ? local.filter(({ portal }) => portal.sources.includes("used") && portal.link?.dimension && portal.link.dimension !== dimension)
    .sort((a, b) => String(b.portal.last_used_at || "").localeCompare(String(a.portal.last_used_at || "")))[0] : null;
  const wayBack = arrival ? { name: arrival.portal.name, position: { ...arrival.portal.cell }, distance: arrival.distance, lit: arrival.portal.lit !== false,
    leads_to: { dimension: arrival.portal.link.dimension, position: arrival.portal.link.cell ? { ...arrival.portal.link.cell } : null } } : null;
  const elsewhere = {};
  for (const portal of all) if (dimension && portal.dimension !== dimension) elsewhere[portal.dimension] = (elsewhere[portal.dimension] || 0) + 1;
  return { portals: shown, ...(wayBack ? { way_back: wayBack } : {}), ...(local.length > shown.length ? { omitted_count: local.length - shown.length } : {}),
    ...(Object.keys(elsewhere).length ? { in_other_dimensions: elsewhere } : {}) };
}
