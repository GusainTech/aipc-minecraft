import { Vec3 } from "vec3";
import { PORTAL_POLICY } from "../../action/gameplay-policy.js";
import { dimensionName, portalLeadsTo, advancementDimension } from "../portal-dimensions.js";












export { portalLeadsTo, advancementDimension };

const cell = (x, y, z) => ({ x, y, z });


export function portalTouch(blockAt, position, { reach = 0 } = {}) {
  if (typeof blockAt !== "function" || ![position?.x, position?.y, position?.z].every(Number.isFinite)) return null;
  const half = 0.3 + reach, low = position.y - reach, high = position.y + 1.8 + reach;
  let best = null;
  for (let x = Math.floor(position.x - half); x <= Math.floor(position.x + half); x++)
    for (let y = Math.floor(low); y <= Math.floor(high); y++)
      for (let z = Math.floor(position.z - half); z <= Math.floor(position.z + half); z++) {
        const name = blockAt(cell(x, y, z))?.name;
        if (!PORTAL_POLICY.blocks.includes(name)) continue;
        const gap = Math.hypot(x + .5 - position.x, z + .5 - position.z) + Math.abs(y + .5 - (position.y + .9)) / 4;
        if (!best || gap < best.gap) best = { name, cell: cell(x, y, z), gap };
      }
  return best && { name: best.name, cell: best.cell };
}

export class PortalWatch {
  constructor(now = Date.now, { onUse = null } = {}) {
    this.now = now; this.onUse = onUse; this.selfMovedAt = -Infinity;
    this.touching = new Map(); this.pending = new Map(); this.uses = new Map(); this.deaths = new Map();
  }


  sample(bot) {
    const now = this.now(), blockAt = position => bot.blockAt?.(new Vec3(position.x, position.y, position.z));
    for (const [name, player] of Object.entries(bot?.players || {})) {
      if (name === bot.username) continue;
      const entity = player?.entity;
      if (!entity?.position || entity.isValid === false) continue;
      const touch = portalTouch(blockAt, entity.position);
      if (touch) {
        const previous = this.touching.get(name);
        const same = previous?.cell && previous.cell.x === touch.cell.x && previous.cell.y === touch.cell.y && previous.cell.z === touch.cell.z;
        this.touching.set(name, { ...touch, since: same || previous?.name === touch.name && now - previous.last <= PORTAL_POLICY.inside_memory_ms ? previous.since : now, last: now,
          dimension: dimensionName(bot.game?.dimension), position: xyz(entity.position) });
      } else {
        const previous = this.touching.get(name);
        if (previous && now - previous.last > PORTAL_POLICY.inside_memory_ms) this.touching.delete(name);
        else if (previous) previous.position = xyz(entity.position);
        else this.touching.set(name, { name: null, last: -Infinity, position: xyz(entity.position), dimension: dimensionName(bot.game?.dimension) });
      }

      const use = this.uses.get(name);
      if (use && now - use.at > PORTAL_POLICY.confirm_ms * 2) this.uses.delete(name);
    }
    this.confirm(bot, now);
  }
  confirm(bot, now = this.now()) {
    for (const [name, use] of this.pending) {
      if (now < use.at + PORTAL_POLICY.confirm_ms) continue;
      this.pending.delete(name);

      if (Math.abs(use.at - this.selfMovedAt) <= PORTAL_POLICY.self_move_window_ms) continue;
      const died = this.deaths.get(name);
      if (!Object.hasOwn(bot?.players || {}, name) || died != null && Math.abs(died - use.at) <= PORTAL_POLICY.death_window_ms) continue;
      this.uses.set(name, use);
      try { this.onUse?.(structuredClone(use)); } catch { /* Reporting cannot change what was seen. */ }
    }
    for (const [name, at] of this.deaths) if (now - at > PORTAL_POLICY.death_window_ms * 2) this.deaths.delete(name);
  }


  gone(bot, entity) {
    const name = entity?.username;
    if (entity?.type !== "player" || !name || name === bot?.username) return null;
    const now = this.now(), dimension = dimensionName(bot.game?.dimension), last = this.touching.get(name);
    if (now - this.selfMovedAt <= PORTAL_POLICY.self_move_window_ms) { this.touching.delete(name); return null; }
    let touch = last?.name && now - last.last <= PORTAL_POLICY.inside_memory_ms ? last : null;
    if (!touch && entity.position) {
      const near = portalTouch(position => bot.blockAt?.(new Vec3(position.x, position.y, position.z)), entity.position, { reach: PORTAL_POLICY.vanish_blocks });
      if (near) touch = { ...near, since: now, last: now };
    }
    this.touching.delete(name);
    if (!touch) return null;
    const use = { player: name, portal: touch.name, portal_cell: { ...touch.cell }, portal_dimension: dimension,
      likely_dimension: portalLeadsTo(touch.name, dimension), known_by: "seen_entering", at: now,
      inside_seconds: Number.isFinite(touch.since) ? +((Math.max(touch.last, now) - touch.since) / 1000).toFixed(1) : null };
    this.pending.set(name, use);
    return use;
  }


  selfMoved() {
    this.selfMovedAt = this.now();
    this.pending.clear();
    this.touching.clear();
  }
  died(name) { if (typeof name === "string") { this.deaths.set(name, this.now()); this.pending.delete(name); } }
  left(name) { this.pending.delete(name); this.uses.delete(name); this.touching.delete(name); this.deaths.delete(name); }


  advancement(bot, name, id) {
    const dimension = advancementDimension(id);
    if (!dimension || name === bot?.username || this.pending.has(name)) return null;
    const entity = bot?.players?.[name]?.entity;
    if (entity?.position && entity.isValid !== false || dimensionName(bot?.game?.dimension) === dimension) return null;
    const current = this.uses.get(name);
    if (current?.likely_dimension === dimension) return null;
    const use = { player: name, portal: null, portal_cell: null, portal_dimension: null, likely_dimension: dimension,
      known_by: "advancement", advancement: id, at: this.now() };
    this.uses.set(name, use);
    try { this.onUse?.(structuredClone(use)); } catch { /* Reporting cannot change what was seen. */ }
    return use;
  }


  useFor(name, { pending = false, maxAgeMs = Infinity } = {}) {
    const use = (pending ? this.pending.get(name) : null) ?? this.uses.get(name);
    if (!use || this.now() - use.at > maxAgeMs) return null;
    return { ...structuredClone(use), ...(this.pending.get(name) === use ? { pending: true } : {}) };
  }

  view(name) {
    const use = this.uses.get(name);
    if (!use) return null;
    return { portal: use.portal, portal_cell: use.portal_cell, portal_dimension: use.portal_dimension,
      likely_dimension: use.likely_dimension, known_by: use.known_by, seconds_ago: Math.round((this.now() - use.at) / 1000),
      ...(use.inside_seconds != null ? { inside_seconds: use.inside_seconds } : {}) };
  }
  clear() { this.touching.clear(); this.pending.clear(); this.deaths.clear(); }
}

const xyz = p => ({ x: p.x, y: p.y, z: p.z });
