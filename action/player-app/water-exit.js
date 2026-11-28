import { Vec3 } from "vec3";
import { isNaturalTerrain } from "./blueprint.js";



















export const SWIMMABLE = /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/;
const HARMFUL = /^(lava|fire|soul_fire|magma_block|cactus|sweet_berry_bush|wither_rose|powder_snow|campfire|soul_campfire)$/;


const KEEP = /(_ore|^obsidian|^bedrock|^magma_block|ice|^ancient_debris)$/;
const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]];




const PASSAGE = /_door$|_fence_gate$|^ladder$/;
const passage = block => PASSAGE.test(block.name) && block.name !== "iron_door";

const waterlogged = block => block?.getProperties?.().waterlogged === true;
const topOf = block => block?.shapes?.length ? block.position.y + Math.max(...block.shapes.map(shape => shape[4])) : null;
const solid = block => !!block && !SWIMMABLE.test(block.name) && block.name !== "lava" && block.shapes?.length > 0;

export const clearCell = block => !!block && !SWIMMABLE.test(block.name) && block.name !== "lava" && !waterlogged(block)
  && !block.shapes?.length && !HARMFUL.test(block.name);
export const bankDiggable = block => !!block && block.diggable !== false && isNaturalTerrain(block.name) && !KEEP.test(block.name);
const cell = (x, y, z) => ({ x, y, z });



export function waterSurface(bot, feet = bot.entity?.position) {
  if (!feet) return null;
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
  const x = Math.floor(feet.x), z = Math.floor(feet.z);
  let y = Math.floor(feet.y);

  if (!SWIMMABLE.test(at(x, y, z)?.name || "")) {
    if (feet.y - y > 0.25 || !SWIMMABLE.test(at(x, y - 1, z)?.name || "")) return null;
    y -= 1;
  }
  for (let i = 0; i < 64 && SWIMMABLE.test(at(x, y + 1, z)?.name || ""); i++) y++;
  if (!clearCell(at(x, y + 1, z))) return null;
  return { x, y, z, top: y + 1 };
}





export function restingCell(bot, { x, y, z }) {
  const at = (dx, dy, dz) => bot.blockAt(new Vec3(Math.floor(x) + dx, Math.floor(y) + dy, Math.floor(z) + dz));
  const feet = at(0, 0, 0);
  if (!feet || !SWIMMABLE.test(feet.name)) return true;
  if (feet.name === "bubble_column" || SWIMMABLE.test(at(0, 1, 0)?.name || "") || !solid(at(0, -1, 0))) return false;

  const still = block => block?.name !== "water" || Number(block.getProperties?.().level ?? 0) === 0;
  return still(feet) && DIRECTIONS.every(([dx, dz]) => still(at(dx, 0, dz)));
}








const RESTING_END = Symbol("restingEnd");
export function endWhereResting(bot, goal, onLand) {
  if (typeof goal?.isEnd !== "function" || goal[RESTING_END]) return goal;
  const isEnd = goal.isEnd;
  goal.isEnd = function (node) { return isEnd.call(this, node) && (restingCell(bot, node) || !onLand(this)); };
  goal[RESTING_END] = true;
  return goal;
}






export function surveyWaterExits(bot, { radius, policy, goal = null, goalReached = null, digTime = () => null, placeItem = null, placeCount = 1, keep = [] } = {}) {
  const surface = waterSurface(bot);
  const banks = { level: 0, one_above: 0, two_above: 0, higher: 0, open: 0, unknown: 0, passage: 0 };
  if (!surface) return { surface: null, reason: "no_open_water_surface", banks, candidates: [], unavailable: {}, swim_reaches_goal: false };
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
  const water = surface.y, top = surface.top, key = (x, z) => `${x},${z}`;
  const isSurface = (x, z) => SWIMMABLE.test(at(x, water, z)?.name || "") && clearCell(at(x, top, z));


  const wadingAt = (x, z) => { const floor = at(x, water - 1, z); return solid(floor) && topOf(floor) >= water - 1e-6; };
  const distance = new Map([[key(surface.x, surface.z), 0]]), queue = [[surface.x, surface.z]];

  let enclosed = true;
  for (let i = 0; i < queue.length; i++) {
    const [x, z] = queue[i], steps = distance.get(key(x, z));
    for (const [dx, dz] of DIRECTIONS) {
      const nx = x + dx, nz = z + dz;
      if (distance.has(key(nx, nz)) || !isSurface(nx, nz)) continue;
      if (Math.max(Math.abs(nx - surface.x), Math.abs(nz - surface.z)) > radius) { enclosed = false; continue; }
      distance.set(key(nx, nz), steps + 1); queue.push([nx, nz]);
    }
  }
  const swimReachesGoal = !!goalReached && queue.some(([x, z]) => goalReached(cell(x, water, z)));
  const toGoal = exit => goal ? Math.hypot(exit.x + 0.5 - goal.x, exit.z + 0.5 - goal.z) * policy.walk_seconds_per_goal_block : 0;
  const candidates = [], seen = new Set(), unavailable = { dig: null, place: placeItem ? null : "no_placeable_block" };



  const level = block => solid(block) && topOf(block) <= top + 1e-6;
  const topWithin = (block, low, high) => solid(block) && topOf(block) > low + 1e-6 && topOf(block) <= high + 1e-6;


  const digPlan = (blocks, steps) => {
    const timed = [];
    for (const [block, onGround] of blocks) {
      const kept = keep.some(c => c.x === block.position.x && c.y === block.position.y && c.z === block.position.z);
      const timing = bankDiggable(block) && !kept ? digTime(block, { onGround }) : null;
      const reason = kept ? "destination_support" : !bankDiggable(block) ? "not_natural_ground" : !timing ? "cannot_break" : null;
      if (reason) return refuse(reason, block, timing, steps);
      timed.push({ x: block.position.x, y: block.position.y, z: block.position.z, name: block.name, seconds: timing.seconds, tool: timing.tool });
    }
    const seconds = timed.reduce((sum, value) => sum + value.seconds, 0);
    if (seconds > policy.max_dig_seconds) return refuse("too_slow", blocks[0][0], { seconds: +seconds.toFixed(2), tool: timed[0].tool }, steps, blocks.length);
    return { blocks: timed, seconds };
  };
  const refuse = (reason, block, timing, steps, count = 1) => {
    if (!unavailable.dig || steps < unavailable.dig.swim_blocks) unavailable.dig = { reason, block: { position: block.position, name: block.name }, seconds: timing?.seconds ?? null, tool: timing?.tool ?? null, blocks: count, swim_blocks: steps };
    return null;
  };
  for (const [x, z] of queue) {
    const steps = distance.get(key(x, z));
    for (const [dx, dz] of DIRECTIONS) {
      const bx = x + dx, bz = z + dz;
      if (distance.has(key(bx, bz)) || isSurface(bx, bz)) continue;

      const c = [0, 1, 2, 3, 4].map(k => at(bx, water + k, bz));
      const bankKey = key(bx, bz), firstLook = !seen.has(bankKey); seen.add(bankKey);
      if (c.some(block => !block)) { if (firstLook) banks.unknown++; enclosed = false; continue; }


      if (clearCell(c[0])) { if (firstLook) banks.open++; enclosed = false; continue; }
      if (passage(c[0]) || passage(c[1])) { if (firstLook) banks.passage++; enclosed = false; continue; }
      const stand = cell(x, water, z), swim = steps * policy.swim_seconds_per_block, wading = wadingAt(x, z);
      const add = (method, exit, seconds, extra) => candidates.push({ method, stand, exit, bank: { x: bx, z: bz }, wading, swim_blocks: steps,
        ...extra, seconds, cost: seconds + (method === "climb" ? 0 : policy.world_change_penalty_seconds) + toGoal(exit) });

      if (level(c[0]) && clearCell(c[1]) && clearCell(c[2])) {
        if (firstLook) banks.level++;
        add("climb", cell(bx, top, bz), swim + policy.climb_seconds, {});
        continue;
      }
      const oneAbove = topWithin(c[1], top, top + 1) && clearCell(c[2]) && clearCell(c[3]);
      const twoAbove = !oneAbove && solid(c[1]) && Math.abs(topOf(c[1]) - top - 1) < 1e-6 && topWithin(c[2], top + 1, top + 2) && clearCell(c[3]) && clearCell(c[4]);
      if (!oneAbove && !twoAbove) { if (firstLook && (solid(c[1]) || solid(c[0]))) banks.higher++; continue; }
      if (firstLook) banks[oneAbove ? "one_above" : "two_above"]++;
      if (oneAbove && level(c[0])) {

        const plan = digPlan([[c[1], wading]], steps);
        if (plan) add("dig", cell(bx, top, bz), swim + policy.dig_overhead_seconds + plan.seconds + policy.climb_seconds, { dig: plan.blocks });
      }
      if (twoAbove && level(c[0])) {



        const ahead = [0, 1, 2, 3].map(k => at(bx + dx, top + k, bz + dz));
        if (ahead.some(block => !block) || !(solid(ahead[0]) && Math.abs(topOf(ahead[0]) - top - 1) < 1e-6) || !topWithin(ahead[1], top + 1, top + 2) || !clearCell(ahead[2]) || !clearCell(ahead[3]))
          refuse("no_flat_ground_behind", c[2], null, steps);
        else {
          const plan = digPlan([[c[2], wading], [c[1], wading], [ahead[1], true]], steps);
          if (plan) add("dig_steps", cell(bx + dx, top + 1, bz + dz), swim + 3 * policy.dig_overhead_seconds + plan.seconds + 2 * policy.climb_seconds,
            { dig: plan.blocks, notch: cell(bx, top, bz) });
        }
      }



      if (!placeItem) continue;
      if (twoAbove && placeCount < 2) { if (!unavailable.place) unavailable.place = "one_block_for_two_steps"; continue; }
      const support = [[0, -1, 0], ...DIRECTIONS.map(([ox, oz]) => [ox, 0, oz])].some(([ox, oy, oz]) => solid(at(x + ox, water + oy, z + oz)));
      const standing = DIRECTIONS.map(([ox, oz]) => [x + ox, z + oz]).filter(([sx, sz]) => distance.has(key(sx, sz)))
        .sort((a, b) => distance.get(key(...a)) - distance.get(key(...b)) || (a[0] === x - dx && a[1] === z - dz ? -1 : 1))[0];
      const room = [1, ...(twoAbove ? [2, 3] : [])].every(k => clearCell(at(x, top + k, z)));
      if (!support || !standing || !room) { if (!unavailable.place) unavailable.place = !support ? "no_face_to_place_against" : "no_room_beside_the_step"; continue; }
      const standSteps = distance.get(key(...standing)), standSwim = standSteps * policy.swim_seconds_per_block;
      const placing = { stand: cell(standing[0], water, standing[1]), wading: wadingAt(...standing), swim_blocks: standSteps, place: { x, y: water, z, item: placeItem }, step: cell(x, top, z) };
      if (oneAbove) add("place", cell(x, top, z), standSwim + policy.place_seconds + 2 * policy.climb_seconds, placing);
      else add("place_tower", cell(bx, top + 2, bz), standSwim + 2 * policy.place_seconds + 3 * policy.climb_seconds, placing);
    }
  }

  const order = { climb: 0, dig: 1, place: 2, dig_steps: 3, place_tower: 4 };
  candidates.sort((a, b) => a.cost - b.cost || order[a.method] - order[b.method]);
  const unique = [], used = new Set();
  for (const candidate of candidates) {
    const id = `${candidate.method}:${candidate.exit.x},${candidate.exit.z}:${(candidate.dig || []).map(block => `${block.x},${block.y},${block.z}`).join(";")}`;
    if (!used.has(id)) { used.add(id); unique.push(candidate); }
  }
  return { surface: { ...surface, wading: wadingAt(surface.x, surface.z) }, searched_blocks: radius, surface_cells: queue.length, enclosed, banks,
    candidates: unique, unavailable, swim_reaches_goal: swimReachesGoal };
}
