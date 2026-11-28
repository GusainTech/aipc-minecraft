







import { Vec3 } from "vec3";
import { TRAIL_POLICY } from "../../action/gameplay-policy.js";

const CLIMBABLE = /^(ladder|vine|scaffolding|twisting_vines(_plant)?|weeping_vines(_plant)?|cave_vines(_plant)?)$/;
const round = value => +value.toFixed(2);






function support(bot, p) {
  const at = y => bot.blockAt?.(new Vec3(Math.floor(p.x), Math.floor(y), Math.floor(p.z))) ?? null;
  const feet = at(p.y);
  if (CLIMBABLE.test(feet?.name || "")) return "climb";
  if (/^(water|bubble_column)$/.test(feet?.name || "") || feet?.getProperties?.().waterlogged === true) return "water";
  return [0.01, 0.2].some(drop => at(p.y - drop)?.boundingBox === "block") ? "ground" : null;
}

export class WalkTrails {
  constructor({ now = Date.now, policy = TRAIL_POLICY } = {}) {
    Object.assign(this, { now, policy });
    this.trails = new Map();
    this.unseen = new Set();
    this.bot = null;
    this.timer = null;
  }

  attach(bot) {
    this.detach();
    this.trails.clear();
    this.unseen.clear();
    this.bot = bot;
    this.timer = setInterval(() => this.sample(), this.policy.sample_ms);
    this.timer.unref?.();
  }
  detach() {
    clearInterval(this.timer);
    this.timer = null;
    this.bot = null;
  }
  sample() {
    const bot = this.bot, dimension = bot?.game?.dimension ?? null;
    if (!bot?.entity?.position || !dimension) return;
    const seen = new Set([null]);
    this.record(null, bot.entity, dimension);
    for (const [name, player] of Object.entries(bot.players || {}))
      if (player?.entity && player.entity !== bot.entity && name !== bot.username) {
        seen.add(name.toLowerCase());
        this.record(name.toLowerCase(), player.entity, dimension);
      }
    for (const key of this.trails.keys()) if (!seen.has(key)) this.unseen.add(key);
  }
  record(key, entity, dimension) {
    const p = entity.position;
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return;
    if (entity.vehicle) { this.unseen.add(key); return; }
    const held = support(this.bot, p);
    if (!held) return;
    const trail = this.trails.get(key) || [], last = trail.at(-1), now = this.now();
    if (last && last.dimension === dimension && Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) < this.policy.min_step_blocks) return;
    trail.push({ at: now, dimension, x: round(p.x), y: round(p.y), z: round(p.z), support: held, ...(this.unseen.delete(key) ? { after_unseen: true } : {}) });
    while (trail.length > this.policy.keep_samples || now - trail[0].at > this.policy.keep_ms) trail.shift();
    this.trails.set(key, trail);
  }

  trail(walker = null) {
    return (this.trails.get(walker == null ? null : String(walker).toLowerCase()) || []).map(sample => ({ ...sample }));
  }
}
