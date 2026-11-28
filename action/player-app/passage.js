



export async function runPassage(ctx, args, { open, move, close, stopMovement }, arrival = {}) {
  const receipt = ctx.passageReceipt = {
    target: args.target, destination: args.destination, close_after: args.close_after, ...arrival,
    opening: { status: 'not_attempted', interaction_sent: false },
    movement: { status: 'not_started' },
    closing: { status: args.close_after ? 'pending' : 'not_requested', interaction_sent: false },
  };
  const began = Date.now(), total = args.timeout_ms ?? 30000;
  let movementTimer = null, movementExpired = false;
  try {
    ctx.emit({ kind: 'passage_phase', phase: 'opening_passage', close_after: args.close_after });
    receipt.opening = await open(receipt.opening);
    ctx.check();
    if (receipt.opening.status === 'open') {


      const remaining = total - (Date.now() - began) - (args.close_after ? 1200 : 0);
      if (remaining > 0) {
        movementTimer = setTimeout(() => {
          if (ctx.signal.aborted) return;
          movementExpired = true;
          try { stopMovement(); } catch { /* The overall deadline still cancels this action. */ }
        }, remaining);
        receipt.movement = { status: 'running' };
        ctx.emit({ kind: 'passage_phase', phase: 'crossing_passage', destination: args.destination });
        try { receipt.movement = await move(); }
        catch (error) {
          try { ctx.check(); } catch (stopped) {
            receipt.movement = { status: 'interrupted', reason: 'action_cancelled' };
            throw stopped;
          }
          receipt.movement = { status: movementExpired ? 'timed_out' : 'failed',
            message: movementExpired ? "I stopped the crossing in time to check the door." : "I couldn't reach the selected exit during this attempt.",
            diagnostics: { name: error.name, message: error.message } };
        } finally { clearTimeout(movementTimer); movementTimer = null; }
      } else receipt.movement = { status: 'not_started', reason: 'insufficient_time_for_crossing' };
    }
  } finally {
    clearTimeout(movementTimer);
    let movementStopped = true;
    if (!ctx.signal.aborted) try { stopMovement(); } catch { movementStopped = false; }
    if (args.close_after) {
      if (ctx.signal.aborted) receipt.closing = { status: 'not_attempted', reason: 'action_cancelled', interaction_sent: false };
      else if (!movementStopped) receipt.closing = { status: 'not_attempted', reason: 'movement_stop_unconfirmed', interaction_sent: false };


      else if (receipt.opening.interaction_sent && receipt.opening.status !== 'open')
        receipt.closing = { status: 'unconfirmed', reason: 'opening_click_unconfirmed', interaction_sent: false };
      else {
        try {
          ctx.emit({ kind: 'passage_phase', phase: 'closing_passage', movement_status: receipt.movement.status });
          receipt.closing = await close(receipt.closing);
        }
        catch (error) {
          receipt.closing = { ...receipt.closing,
            status: ctx.signal.aborted ? 'unconfirmed' : 'not_attempted',
            reason: ctx.signal.aborted ? 'action_cancelled' : 'close_unavailable',
            diagnostics: { name: error.name, message: error.message } };
        }
      }
    }
  }
  ctx.check();

  ctx.passageReceipt = receipt;
  const crossed = receipt.movement.status === 'completed';
  const closed = !args.close_after || receipt.closing.status === 'closed';
  return { status: crossed && closed ? 'completed' : 'partial',
    message: crossed
      ? args.close_after ? closed ? "I reached the selected exit and checked that the passage was closed." : "I reached the selected exit, but haven't confirmed closing the passage."
        : "I reached the selected exit and left the passage as requested."
      : !args.close_after ? "I couldn't finish crossing. I did not request a close afterward."
        : closed ? "I couldn't finish crossing, but checked that the passage was closed." : "I couldn't finish crossing, and haven't confirmed closing the passage.",
    details: { passage: receipt } };
}

export function passageBounds(block) {
  const properties = block?.getProperties?.() || {};
  if (!/_(door|fence_gate)$/.test(block?.name || '') || block.name === 'iron_door'
    || !['north', 'south', 'east', 'west'].includes(properties.facing)) return null;
  const axis = ['north', 'south'].includes(properties.facing) ? 'z' : 'x';
  const gate = block.name.endsWith('_fence_gate');
  const low = gate ? .375 : ['south', 'east'].includes(properties.facing) ? 0 : .8125;
  const high = gate ? .625 : low + .1875;
  return { axis, low: block.position[axis] + low, high: block.position[axis] + high,
    center: block.position[axis] + (low + high) / 2,
    lower_y: block.position.y - (properties.half === 'upper' ? 1 : 0), height: gate ? 1.5 : 2 };
}





export function doorwayAxis(blockAt, position, height = 2) {
  const cells = (dx, dz) => Array.from({ length: height }, (_, dy) => blockAt(position.offset(dx, dy, dz)));
  const open = (dx, dz) => cells(dx, dz).every(block => block && block.boundingBox === 'empty');
  const wall = (dx, dz) => cells(dx, dz).every(block => block && block.boundingBox === 'block');
  if (wall(-1, 0) && wall(1, 0) && open(0, -1) && open(0, 1)) return 'z';
  if (wall(0, -1) && wall(0, 1) && open(-1, 0) && open(1, 0)) return 'x';
  return null;
}



export function gateBoundsAlong(bounds, block, axis) {
  if (!bounds || !axis || axis === bounds.axis || !block?.name?.endsWith('_fence_gate')) return bounds;
  const at = block.position[axis];
  return { ...bounds, axis, low: at + .375, high: at + .625, center: at + .5 };
}
const WAY = { z: { walls: 'east and west', way: 'north-south', facings: 'north or south' }, x: { walls: 'north and south', way: 'east-west', facings: 'east or west' } };
export function sidewaysDoorMessage(name, way) {
  return `That ${name.replace(/_/g, ' ')} is turned sideways for its doorway: walls stand on its ${WAY[way].walls} sides, so the way through runs ${WAY[way].way}, and opened it would block the gap. It needs to face ${WAY[way].facings}.`;
}

export function passageSide(position, bounds, margin = .3) {
  return position[bounds.axis] < bounds.low - margin ? -1 : position[bounds.axis] > bounds.high + margin ? 1 : 0;
}






export function passageExit(destination, bounds, startSide, half, requested, minimum = .1) {
  const clearance = startSide < 0 ? destination[bounds.axis] - bounds.high : bounds.low - destination[bounds.axis];
  const range = Math.min(requested, Math.floor((clearance - half - .05) * 1000) / 1000);
  return { clearance, range: range >= requested || range >= minimum ? range : null,
    nearest: bounds[startSide < 0 ? 'high' : 'low'] - startSide * (half + .05 + Math.min(requested, minimum)) };
}

export function passageBodyOverlaps(position, blockPosition, bounds, half = .3, height = 1.8) {
  const other = bounds.axis === 'x' ? 'z' : 'x';
  return position[bounds.axis] + half > bounds.low && position[bounds.axis] - half < bounds.high
    && position[other] + half > blockPosition[other] && position[other] - half < blockPosition[other] + 1
    && position.y + height > bounds.lower_y && position.y < bounds.lower_y + bounds.height;
}




export function visiblePassageAim(bot, blocks) {
  if (typeof bot.world?.raycast !== 'function') return null;
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  const faces = [[0, -1, 0, 0], [0, 1, 0, 1], [0, 0, -1, 2], [0, 0, 1, 3], [-1, 0, 0, 4], [1, 0, 0, 5]];
  for (const block of blocks) {
    const candidates = block.shapes?.length ? block.shapes.flatMap(shape => faces.map(face => {
      const lo = shape.slice(0, 3).map(v => Math.max(0, v));
      const hi = shape.slice(3).map(v => Math.min(1, v));
      const p = lo.map((v, i) => (v + hi[i]) / 2);
      for (let i = 0; i < 3; i++) if (face[i]) p[i] = face[i] > 0 ? hi[i] : lo[i];
      return { point: block.position.offset(...p), face: face[3] };
    })) : [{ point: block.position.offset(.5, .5, .5), face: 1 }];
    for (const candidate of candidates) {
      const direction = candidate.point.minus(eye), distance = direction.norm();
      if (distance < 1e-8 || distance > 4.5) continue;



      const ahead = direction.normalize();
      const hit = bot.world.raycast(eye, ahead, distance + .01, (block, iterator) => {
        const at = (block.shapes || []).map(shape => iterator.intersect([shape], block.position))
          .filter(found => found && found.pos.minus(eye).dot(ahead) >= 0).sort((a, b) => a.pos.distanceTo(eye) - b.pos.distanceTo(eye))[0];
        if (!at) return false;
        block.face = at.face; block.intersect = at.pos;
        return true;
      });
      if (hit && !hit.position?.equals(block.position)) continue;
      if (!hit && block.shapes?.length) continue;
      return { block, aim: hit?.intersect || candidate.point, face: hit?.face ?? candidate.face };
    }
  }
  return null;
}
