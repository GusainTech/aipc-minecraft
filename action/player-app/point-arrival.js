import physicsPackage from 'prismarine-physics';
import { HALF_STEP, pointArrivalEvidence } from './point-goal.js';

const { PlayerState } = physicsPackage;
const point = p => ({ x: p.x, y: p.y, z: p.z });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const idle = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };







export async function refinePointArrival(ctx, target, range, { footing } = {}) {
  const bot = ctx.bot, start = point(bot.entity.position);
  const threshold = pointArrivalEvidence(range, distance(start, target)).effective_arrival_threshold;
  const receipt = { attempted: false, started_at: start, requested_range: range, steps: 0, settling_cycles: 0, reason: 'not_needed' };
  const finish = reason => ({ ...receipt, ...pointArrivalEvidence(range, distance(bot.entity.position, target)), reason,
    position: point(bot.entity.position), distance: distance(bot.entity.position, target) });
  const low = Math.min(start.y, target.y) - 0.12, high = Math.max(start.y, target.y) + 0.12, descent = target.y < start.y - 0.12;
  const level = p => p.y >= low && p.y <= high;
  const stable = p => {
    try { return level(p) && footing(bot, p)?.locally_clear_standing_position === true; }
    catch { return false; }
  };
  const settled = s => s.onGround === true && !s.isInWater && !s.isInLava && stable(s.pos);

  const passing = s => settled(s) || (descent && !s.isInWater && !s.isInLava && level(s.pos) && s.vel.y <= 0);
  ctx.check();
  if (!(range > 0) || distance(start, target) <= threshold) return finish('not_needed');
  if (typeof footing !== 'function' || typeof bot.physics?.simulatePlayer !== 'function' || typeof bot.on !== 'function' || typeof bot.removeListener !== 'function') return finish('physics_unavailable');
  if (distance(start, target) > 1.25 || Math.abs(start.y - target.y) > HALF_STEP) return finish('outside_local_scope');
  if (bot.entity.onGround !== true || bot.entity.isInWater || bot.entity.isInLava || !stable(bot.entity.position) || !stable(target)) return finish('standing_route_not_confirmed');
  const world = { getBlock: position => bot.blockAt(position) };
  let ownsControls = false;
  const release = () => {
    if (!ownsControls) return;
    let error = null;
    for (const name of ['forward', 'sneak']) {
      try { bot.setControlState(name, false); } catch (failure) { error ||= failure; }
    }
    ownsControls = false;
    return error;
  };
  const forecast = (yaw = null) => {
    try {
      const state = new PlayerState(bot, { ...idle, forward: yaw !== null, sneak: yaw !== null });
      let staysInRange = true;
      if (yaw !== null) {
        state.yaw = yaw;
        bot.physics.simulatePlayer(state, world);
        if (!passing(state)) return { safe: false };
      }


      state.control = { ...idle };
      for (let i = 0; i < 8; i++) {
        bot.physics.simulatePlayer(state, world);
        if (!passing(state)) return { safe: false };
        if (distance(state.pos, target) > threshold) staysInRange = false;
      }
      return { safe: settled(state), staysInRange };
    } catch { return { safe: false }; }
  };
  const tick = walking => ctx.call(() => new Promise((resolve, reject) => {
    let done = false, timer = null;
    const finishTick = (ran, error = null) => {
      if (done) return;
      done = true;


      clearTimeout(timer);
      bot.removeListener('physicsTick', onTick);
      ctx.signal.removeEventListener('abort', onAbort);
      const releaseError = release();
      if (error || releaseError) reject(error || releaseError); else resolve(ran);
    };


    const onTick = () => finishTick(true), onAbort = () => finishTick(false);
    try {
      bot.on('physicsTick', onTick);
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => finishTick(false), 250);
      if (ctx.signal.aborted) return finishTick(false);
      ownsControls = true;
      for (const name of Object.keys(idle)) bot.setControlState(name, walking && (name === 'forward' || name === 'sneak'));
    } catch (error) { finishTick(false, error); }
  }));
  try {
    for (let step = 0; step < 20; step++) {
      ctx.check();
      const feet = bot.entity.position, now = { pos: feet, vel: bot.entity.velocity, onGround: bot.entity.onGround, isInWater: bot.entity.isInWater, isInLava: bot.entity.isInLava };
      if (!settled(now)) {

        if (!passing(now) || !forecast().safe) return finish('standing_route_changed');
        receipt.settling_cycles++;
        if (!await tick(false)) return finish('physics_tick_unavailable');
        continue;
      }
      if (distance(feet, target) <= threshold) {
        const stopping = forecast();
        if (!stopping.safe) return finish('physical_stopping_not_confirmed');
        if (stopping.staysInRange) return finish('within_effective_range');
        receipt.settling_cycles++;
        if (!await tick(false)) return finish('physics_tick_unavailable');
        continue;
      }
      const yaw = Math.atan2(feet.x - target.x, feet.z - target.z);
      if (!forecast(yaw).safe) return finish('physical_step_not_confirmed');
      if (!receipt.attempted) {
        receipt.attempted = true;
        ctx.emit({ kind: 'point_arrival_refinement', target: point(target), started_at: start, requested_range: range, maximum_control_cycles: 20, stepping: 'single_tick_sneak_walk_with_native_physics_forecast' });
      }
      await ctx.call(() => bot.look(yaw, bot.entity.pitch, true));
      ctx.check();
      receipt.steps++;
      if (!await tick(true)) return finish('physics_tick_unavailable');
    }
    const stopping = forecast();
    return finish(distance(bot.entity.position, target) <= threshold && stopping.safe && stopping.staysInRange ? 'within_effective_range' : 'bounded_attempt_ended');
  } finally { release(); }
}
