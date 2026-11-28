import { Vec3 } from "vec3";
import { BRIDGE_POLICY, MOVEMENT_POLICY } from "../gameplay-policy.js";









const AIR = /^(air|cave_air|void_air)$/;
const HARMFUL = new Set([...MOVEMENT_POLICY.harmful_blocks, ...MOVEMENT_POLICY.conditional_harmful_blocks]);
const solid = block => !!block && block.boundingBox === "block" && !HARMFUL.has(block.name);
const gap = block => !block || AIR.test(block.name) || /^(lava|water)$/.test(block.name);
const clear = block => !!block && block.boundingBox === "empty" && !HARMFUL.has(block.name) && !/lava|portal|end_gateway/.test(block.name);
const STEPS = { east: [1, 0], west: [-1, 0], south: [0, 1], north: [0, -1] };


export function bridgeDirection(feet, target) {
  const dx = target.x - feet.x, dz = target.z - feet.z;
  return Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? "east" : "west") : (dz >= 0 ? "south" : "north");
}


export function bridgePlan(blockAt, feet, target, { maxBlocks = BRIDGE_POLICY.max_blocks } = {}) {
  const direction = bridgeDirection(feet, target), [sx, sz] = STEPS[direction];
  const start = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) };
  const along = Math.abs(direction === "east" || direction === "west" ? Math.floor(target.x) - start.x : Math.floor(target.z) - start.z);
  const cells = [];
  for (let i = 1; i <= Math.min(along, maxBlocks + BRIDGE_POLICY.landing_blocks); i++) {
    const cell = { x: start.x + sx * i, y: start.y, z: start.z + sz * i }, below = { ...cell, y: cell.y - 1 };
    if (!clear(blockAt(cell)) || !clear(blockAt({ ...cell, y: cell.y + 1 }))) return { direction, cells, blocked: cell };
    const ground = solid(blockAt(below));
    cells.push({ cell, place: ground ? null : below, liquid: /lava|water/.test(blockAt(below)?.name || "") });

    if (ground && cells.some(step => step.place)) break;
  }
  return { direction, cells, blocked: null, places: cells.filter(step => step.place).length };
}

export function createBridge({ placeOne, ActionProblem, result }) {
  const blockAtOf = bot => c => bot.blockAt?.(new Vec3(c.x, c.y, c.z));
  return async function bridge(ctx, args) {
    const bot = ctx.bot, blockAt = blockAtOf(bot), target = args.toward;
    const items = () => bot.inventory?.items?.().filter(item => BRIDGE_POLICY.items.includes(item.name)) ?? [];
    const plan = bridgePlan(blockAt, bot.entity.position, target, { maxBlocks: args.max_blocks ?? BRIDGE_POLICY.max_blocks });
    if (!plan.cells.length) throw new ActionProblem(`Something stands right in front of me toward there${plan.blocked ? `, at (${plan.blocked.x}, ${plan.blocked.y}, ${plan.blocked.z})` : ""}.`, { reason: "blocked", plan });
    if (!plan.places) throw new ActionProblem("There is no gap to bridge on the way there; walk it with move instead.", { reason: "no_gap", plan });
    if (items().reduce((sum, item) => sum + item.count, 0) < plan.places)
      throw new ActionProblem(`The bridge needs ${plan.places} blocks and I carry ${items().reduce((sum, item) => sum + item.count, 0)}.`, { reason: "not_enough_blocks", needed: plan.places, plan });
    const startY = bot.entity.position.y, placed = [];
    const [sx, sz] = STEPS[plan.direction];
    const step = async cell => {


      const until = Date.now() + BRIDGE_POLICY.step_ms;
      await ctx.call(() => bot.lookAt(new Vec3(cell.x + .5 + sx, bot.entity.position.y + 1.6, cell.z + .5 + sz), true));
      bot.setControlState("sneak", true);
      bot.setControlState("forward", true);
      try {
        while (Date.now() < until && !(Math.floor(bot.entity.position.x) === cell.x && Math.floor(bot.entity.position.z) === cell.z
          && Math.abs(bot.entity.position.x - (cell.x + .5)) < .35 && Math.abs(bot.entity.position.z - (cell.z + .5)) < .35)) await ctx.sleep(50);
      } finally { bot.setControlState("forward", false); }
      if (bot.entity.position.y < startY - BRIDGE_POLICY.fall_blocks)
        throw new ActionProblem("I slipped off the bridge line, so I stopped.", { reason: "fell", placed, position: bot.entity.position }, "partial");
      return Math.floor(bot.entity.position.x) === cell.x && Math.floor(bot.entity.position.z) === cell.z;
    };
    try {
      bot.setControlState("sneak", true);
      for (const { cell, place } of plan.cells) {
        ctx.check();
        if (place && !solid(blockAt(place))) {
          const item = items()[0];
          if (!item) throw new ActionProblem(`I ran out of blocks after ${placed.length}.`, { reason: "out_of_blocks", placed }, "partial");



          let outcome = null;
          const behind = bot.blockAt(new Vec3(place.x - sx, place.y, place.z - sz));
          try {
            await ctx.call(() => bot.equip(item, "hand"));
            if (!solid(behind)) throw new Error("no block to place against");
            await ctx.call(() => bot.placeBlock(behind, new Vec3(sx, 0, sz)));
          } catch (error) {
            if (error instanceof ActionProblem) throw error;
            outcome = await placeOne(ctx, { position: place, item: item.name, properties: null, face: null, replace: true, timeout_ms: null });
          }
          for (let waited = 0; !solid(blockAt(place)) && waited < BRIDGE_POLICY.confirm_ms; waited += 50) await ctx.sleep(50);
          if (!solid(blockAt(place))) throw new ActionProblem("A block I placed for the bridge didn't stay.", { reason: "not_placed", placed, outcome }, "partial");
          placed.push({ ...place, item: item.name });
          ctx.emit({ kind: "bridge_block", position: place, item: item.name, count: placed.length });
        }
        if (!await step(cell)) throw new ActionProblem("I couldn't step onto the next block of the bridge.", { reason: "step_failed", placed, cell }, "partial");
      }
    } finally {
      bot.setControlState("forward", false);
      bot.setControlState("sneak", false);
    }
    const feet = bot.entity.position;
    return result("completed", `I bridged ${placed.length} block${placed.length === 1 ? "" : "s"} ${plan.direction} and I'm standing on the far side.`,
      { direction: plan.direction, placed, position: { x: +feet.x.toFixed(2), y: +feet.y.toFixed(2), z: +feet.z.toFixed(2) } });
  };
}
