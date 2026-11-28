import { POINT_ARRIVAL_POLICY } from '../gameplay-policy.js';

export function pointArrivalEvidence(range, actualDistance) {
  return { requested_range: range,
    arrival_tolerance: range > 0 ? POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks : null,
    effective_arrival_threshold: range > 0 ? range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks : null,
    nominal_range_satisfied: range > 0 ? actualDistance <= range : null };
}



export const HALF_STEP = 0.5 + 1e-6;







export function trackPointGoalArrival(bot, goal, target, { footing } = {}) {
  const originalIsEnd = goal.isEnd;
  let active = false, terminal = null, receipt = null;
  const coordinates = p => ({ x: p.x, y: p.y, z: p.z });
  const onGoal = selected => { active = selected === goal; terminal = null; };
  const onReset = () => { terminal = null; };
  const onStop = () => { active = false; terminal = null; };
  const onPath = path => {
    terminal = active && path.status === 'success' && path.path?.length
      ? coordinates(path.path[path.path.length - 1]) : null;
  };
  goal.isEnd = function (node) {
    if (originalIsEnd.call(this, node)) return true;
    if (!active || !terminal || bot.pathfinder?.isMoving?.() !== false) return false;
    const feet = bot.entity?.position;
    if (!feet || bot.entity.onGround !== true || bot.entity.isInWater || bot.entity.isInLava) return false;


    if (node.x !== Math.floor(feet.x) || node.z !== Math.floor(feet.z)
      || ![Math.floor(feet.y), Math.floor(feet.y) + 1].includes(node.y)) return false;
    if (Math.abs(feet.x - terminal.x) > 0.35 || Math.abs(feet.z - terminal.z) > 0.35
      || Math.abs(feet.y - terminal.y) > 0.12 || feet.distanceTo(target) > 1.25
      || Math.abs(feet.y - target.y) > HALF_STEP) return false;
    try {
      if (footing(bot, feet)?.locally_clear_standing_position !== true
        || footing(bot, target)?.locally_clear_standing_position !== true) return false;
    } catch { return false; }
    receipt ||= { reason: 'physical_waypoint_reached_outside_goal_cell', position: coordinates(feet),
      waypoint: terminal, grid_node: coordinates(node), target: coordinates(target),
      distance_to_target: feet.distanceTo(target), final_distance_check_pending: true };
    return true;
  };
  const listeners = [['goal_updated', onGoal], ['path_update', onPath], ['path_reset', onReset], ['path_stop', onStop]];
  for (const [event, listener] of listeners) bot.on(event, listener);
  return {
    get receipt() { return receipt; },
    dispose() { goal.isEnd = originalIsEnd; for (const [event, listener] of listeners) bot.removeListener(event, listener); },
  };
}







export function standingNodeY(bot, target, footing) {
  const original = Math.floor(target.y);
  if (Number.isInteger(target.y)) return original;
  try {
    const support = bot.blockAt(target.floored());
    if (!support?.shapes?.length || footing(bot, target)?.locally_clear_standing_position !== true) return original;
    const tops = support.shapes.map(shape => support.position.y + shape[4]), top = Math.max(...tops);
    if (!tops.some(value => Math.abs(value - target.y) <= 1e-6) || top - target.y > HALF_STEP) return original;

    if (top - original <= 1 / 16 + 1e-6) return original;
    const nativeY = original + 1, above = bot.blockAt(target.offset(0, nativeY - target.y, 0).floored());


    if (!above || above.shapes?.length) return original;
    return nativeY;
  } catch { return original; }
}





export function standingTarget(bot, target, range, footing) {
  const clear = p => { try { return footing(bot, p)?.locally_clear_standing_position === true; } catch { return false; } };
  if (clear(target)) return target;
  const heights = [0];
  try {
    const cell = bot.blockAt(target.floored());
    const lift = cell?.shapes?.length ? Math.max(...cell.shapes.map(shape => cell.position.y + shape[4])) - target.y : 0;
    if (lift > 0 && lift <= 1 / 16 + 1e-6) heights.push(lift);
  } catch { /* Only horizontal room remains. */ }


  const reach = Math.min(range - POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks, 0.5);
  for (let r = 0; r <= reach + 1e-9; r += 0.025) {
    for (const dy of heights) {
      if (Math.hypot(r, dy) > reach + 1e-9) continue;
      for (let i = 0; i < (r ? 16 : 1); i++) {
        const p = target.offset(r * Math.sin(i * Math.PI / 8), dy, r * Math.cos(i * Math.PI / 8));
        if ((r || dy) && clear(p)) return p;
      }
    }
  }
  return null;
}
