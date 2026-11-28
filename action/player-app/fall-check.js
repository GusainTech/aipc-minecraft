











const GRAVITY = 0.08, DRAG = 0.98;
const CATCHERS = /^(ladder|vine|water|bubble_column)$/;

const PLANNED_FALL_MARGIN_BLOCKS = 0.5;






export const PLANNED_COLUMN_REACH_BLOCKS = 1;



export function speedAfterFalling(blocks, speed = 0) {
  let v = Math.max(speed, GRAVITY * DRAG), fallen = 0;
  while (fallen + v < blocks && v < 4) { fallen += v; v = (v + GRAVITY) * DRAG; }
  return v;
}




export function catches(stop, speed = 0) {
  if (!stop?.by) return false;
  if (!/^(ladder|vine)$/.test(stop.by)) return true;
  return stop.below === 0 || stop.cells >= speedAfterFalling(stop.above, speed);
}









export function fallStop(at, feet, depth = 64) {
  const x = Math.floor(feet.x), z = Math.floor(feet.z), top = Math.floor(feet.y), bottom = top - depth;
  const above = y => +Math.max(0, feet.y - (y + 1)).toFixed(2);
  const ground = from => {
    for (let y = from; y > bottom; y--) {
      const block = at(x, y, z);
      if (!block) return null;
      if (block.boundingBox === "block" || CATCHERS.test(block.name)) return from + 1 - (y + 1);
    }
    return null;
  };
  for (let y = top; y > bottom; y--) {
    const block = at(x, y, z);
    if (!block) return null;
    if (CATCHERS.test(block.name)) {
      if (!/^(ladder|vine)$/.test(block.name)) return { by: block.name, above: above(y) };
      let cells = 1;
      while (y - cells > bottom && at(x, y - cells, z)?.name === block.name) cells++;
      return { by: block.name, above: above(y), cells, below: ground(y - cells) };
    }
    if (block.boundingBox === "block") return { by: null, landing: block.name, above: above(y) };
  }
  return null;
}






export function plannedFallHolds(fall, stop, { drop, speed = 0 }) {
  if (!Number.isFinite(fall?.blocks) || !stop || !Number.isFinite(drop)) return { holds: false, blocks: null };
  let blocks;
  if (stop.by === "ladder" || stop.by === "vine") blocks = catches(stop, speed) && Number.isFinite(stop.below) ? stop.below : null;
  else if (stop.by) blocks = 0;
  else blocks = drop + stop.above;
  if (blocks === null) return { holds: false, blocks: null };
  return { holds: blocks <= fall.blocks + PLANNED_FALL_MARGIN_BLOCKS, blocks: +blocks.toFixed(2) };
}




export function followsPlannedFall(planned, { drop, speed = 0 }) {
  const here = plannedFallHolds(planned?.fall, planned?.stop, { drop, speed });
  if (here.holds || !(planned?.off_column <= PLANNED_COLUMN_REACH_BLOCKS)) return { ...here, column: "feet" };
  return { ...plannedFallHolds(planned.fall, planned.column_stop, { drop, speed }), column: "planned" };
}
