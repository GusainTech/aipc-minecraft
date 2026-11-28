




export const TELEPORT_POLICY = Object.freeze({

  min_blocks: 8,


  after_death_ms: 30000,




  pearl_ms: 10000, pearl_blocks: 4,
});

const finite = p => p && [p.x, p.y, p.z].every(Number.isFinite);
const at = p => ({ x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export class TeleportWatch {
  constructor(now = Date.now) { this.now = now; this.reset(); }
  reset() { this.last = null; this.deathAt = null; this.pearls = []; }



  sample(position, dimension) {
    if (!finite(position)) return;
    this.last = { position: { x: position.x, y: position.y, z: position.z }, dimension: this.last ? this.last.dimension : dimension ?? null };
  }
  died() { this.deathAt = this.now(); }
  pearlGone(position) {
    if (!finite(position)) return;
    this.pearls.push({ position: { x: position.x, y: position.y, z: position.z }, at: this.now() });
    this.pearls = this.pearls.filter(pearl => this.now() - pearl.at <= TELEPORT_POLICY.pearl_ms).slice(-8);
  }



  forced(position, dimension, { alive = true, pearls = [] } = {}) {
    for (const pearl of pearls) this.pearlGone(pearl);
    const before = this.last, now = this.now();
    if (finite(position)) this.last = { position: { x: position.x, y: position.y, z: position.z }, dimension: dimension ?? null };
    if (!before || !finite(position)) return null;
    const changed = (dimension ?? null) !== before.dimension;
    const blocks = distance(before.position, position);
    const big = changed || blocks >= TELEPORT_POLICY.min_blocks;
    if (this.deathAt !== null && now - this.deathAt > TELEPORT_POLICY.after_death_ms) this.deathAt = null;

    if (this.deathAt !== null && big) { this.deathAt = null; return null; }
    if (!alive || !big) return null;



    const pearl = !changed && this.pearls.some(value => now - value.at <= TELEPORT_POLICY.pearl_ms
      && Math.min(distance(value.position, position), distance(value.position, before.position)) <= TELEPORT_POLICY.pearl_blocks);
    return { type: "teleport", cause: changed ? "dimension_change" : pearl ? "ender_pearl" : "server",
      from: at(before.position), to: at(position),
      ...(changed ? { from_dimension: before.dimension, to_dimension: dimension ?? null } : { distance_blocks: Math.round(blocks) }) };
  }
}
