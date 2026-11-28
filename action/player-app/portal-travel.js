import { Vec3 } from "vec3";
import { PORTAL_POLICY, MOVEMENT_POLICY } from "../gameplay-policy.js";
import { portalTouch } from "../../observation/player-app/portal-watch.js";
import { playerNamed, locatePlayer, playerIsHere } from "../../observation/player-app/player-locator.js";









export const dimensionName = value => typeof value === "string" ? value.replace(/^minecraft:/, "") : null;
const DIMENSION_WORDS = { overworld: "the Overworld", the_nether: "the Nether", the_end: "the End" };
export const dimensionWords = value => DIMENSION_WORDS[dimensionName(value)] || (dimensionName(value) ? dimensionName(value).replaceAll("_", " ") : "another dimension");
const PORTAL_WORDS = { nether_portal: "nether portal", end_portal: "End portal", end_gateway: "End gateway" };
export const portalWords = name => PORTAL_WORDS[name] || "portal";


export const crossesDimension = action => !!action && action.status !== "cancelling"
  && (action.name === "portal" || action.name === "follow" && typeof action.args?.player === "string");




export function playersHere(bot) {
  return Object.keys(bot?.players || {}).filter(name => name !== bot.username && playerIsHere(locatePlayer(bot, name)));
}
const nameList = names => names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;


export class PortalFollow extends Error {
  constructor(use) { super(`${use.player} went through a ${portalWords(use.portal)}.`); this.name = "PortalFollow"; this.use = use; }
}

const xyz = p => ({ x: p.x, y: p.y, z: p.z });
const key = p => `${p.x},${p.y},${p.z}`;
const NEIGHBORS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const HARMFUL = new Set([...MOVEMENT_POLICY.harmful_blocks, ...MOVEMENT_POLICY.conditional_harmful_blocks]);

export function portalCells(blockAt, start, name, limit = 512) {
  const cells = [], seen = new Set([key(start)]), queue = [start];
  while (queue.length && cells.length < limit) {
    const here = queue.shift();
    if (blockAt(here)?.name !== name) continue;
    cells.push(here);
    for (const [dx, dy, dz] of NEIGHBORS) {
      const next = { x: here.x + dx, y: here.y + dy, z: here.z + dz };
      if (!seen.has(key(next))) { seen.add(key(next)); queue.push(next); }
    }
  }
  return cells;
}
const passable = block => !!block && block.boundingBox === "empty" && !PORTAL_POLICY.blocks.includes(block.name) && !HARMFUL.has(block.name) && !/lava/.test(block.name);
const support = block => !!block && block.boundingBox === "block" && !HARMFUL.has(block.name) && !PORTAL_POLICY.blocks.includes(block.name);



export function stepOutSpots(blockAt, feet, portal, radius = PORTAL_POLICY.step_out_blocks, { players = [] } = {}) {
  const inside = new Set(portal.map(key)), spots = [], base = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) };
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (let dy = -2; dy <= 2; dy++) {
    const cell = { x: base.x + dx, y: base.y + dy, z: base.z + dz };
    if (inside.has(key(cell)) || inside.has(key({ ...cell, y: cell.y + 1 }))) continue;
    if (!support(blockAt({ ...cell, y: cell.y - 1 })) || !passable(blockAt(cell)) || !passable(blockAt({ ...cell, y: cell.y + 1 }))) continue;
    if (players.some(p => Math.hypot(p.x - (cell.x + .5), p.z - (cell.z + .5)) < PORTAL_POLICY.player_clearance_blocks && Math.abs(p.y - cell.y) < 2)) continue;
    spots.push({ cell, distance: Math.hypot(cell.x + .5 - feet.x, cell.y - feet.y, cell.z + .5 - feet.z) });
  }
  return spots.filter(spot => spot.distance >= 1).sort((a, b) => a.distance - b.distance).map(spot => spot.cell);
}

export function createPortalTravel({ goto, goals, ActionProblem, result }) {
  const blockAtOf = bot => position => bot.blockAt?.(new Vec3(position.x, position.y, position.z));
  const release = bot => {
    try { bot.pathfinder?.setGoal(null); } catch { /* nothing to stop */ }
    for (const control of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) try { bot.setControlState(control, false); } catch { /* no controls */ }
  };

  const changed = async (ctx, from, ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (dimensionName(ctx.bot.game?.dimension) !== from) return true;
      await ctx.sleep(100);
    }
    return dimensionName(ctx.bot.game?.dimension) !== from;
  };


  const arrive = async (ctx, before) => {
    const bot = ctx.bot, until = Date.now() + PORTAL_POLICY.arrival_chunks_ms;
    while (Date.now() < until && bot.entity?.position && before && bot.entity.position.distanceTo?.(before) < 1) await ctx.sleep(100);
    if (typeof bot.waitForChunksToLoad === "function")
      await ctx.call(() => Promise.race([bot.waitForChunksToLoad().catch(() => {}), new Promise(resolve => setTimeout(resolve, Math.max(0, until - Date.now())).unref?.())]));
    await ctx.sleep(PORTAL_POLICY.arrival_settle_ms);
  };

  const stepOut = async (ctx, arrival) => {
    const bot = ctx.bot, blockAt = blockAtOf(bot), cells = portalCells(blockAt, arrival.cell, arrival.name);
    const players = Object.values(bot.players || {}).map(player => player?.entity).filter(entity => entity?.position && entity !== bot.entity).map(entity => entity.position);
    for (const spot of stepOutSpots(blockAt, bot.entity.position, cells, PORTAL_POLICY.step_out_blocks, { players }).slice(0, 4)) {
      try { await goto(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z)); }
      catch (error) { if (error instanceof ActionProblem) continue; throw error; }
      if (!portalTouch(blockAt, bot.entity.position)) return { stepped_out: true, position: spot };
    }
    return { stepped_out: false };
  };

  async function crossPortal(ctx, portal) {
    const bot = ctx.bot, blockAt = blockAtOf(bot), from = dimensionName(bot.game?.dimension), began = Date.now();
    if (portal.dimension && dimensionName(portal.dimension) !== from)
      throw new ActionProblem(`That portal is in ${dimensionWords(portal.dimension)}, and I'm in ${dimensionWords(from)}.`, { reason: "portal_in_other_dimension", portal });
    let cell = { x: Math.floor(portal.cell.x), y: Math.floor(portal.cell.y), z: Math.floor(portal.cell.z) };
    const here = () => bot.entity.position;
    if (!blockAt(cell) || here().distanceTo(new Vec3(cell.x + .5, cell.y, cell.z + .5)) > 8)
      await goto(ctx, new goals.GoalNear(cell.x, cell.y, cell.z, 4));

    let found = blockAt(cell);
    if (!PORTAL_POLICY.blocks.includes(found?.name)) {
      const near = portalTouch(blockAt, { x: cell.x + .5, y: cell.y, z: cell.z + .5 }, { reach: 1.5 });
      if (near) { cell = near.cell; found = blockAt(cell); }
    }
    if (!PORTAL_POLICY.blocks.includes(found?.name))
      throw new ActionProblem(`There's no lit portal at (${cell.x}, ${cell.y}, ${cell.z})${found?.name ? `, only ${found.name.replaceAll("_", " ")}` : ""}.`,
        { reason: "no_portal", cell, block: found?.name ?? null });
    const name = found.name, label = portalWords(name);
    if (name === "end_gateway")
      throw new ActionProblem("I can't walk into an End gateway: it hangs in bedrock above the ground, and a player gets in by throwing an ender pearl into it.",
        { reason: "gateway_needs_pearl", cell });
    const cells = portalCells(blockAt, cell, name);
    ctx.emit({ kind: "portal_entering", portal: name, cell, dimension: from });
    const before = here().clone?.() ?? new Vec3(here().x, here().y, here().z);
    let crossed = false, attempts = 0;
    ctx.allowDimensionChange?.(true);
    ctx.enteringPortal = true;
    try {
      for (; attempts < PORTAL_POLICY.attempts && !crossed; attempts++) {
        if (attempts) {

          ctx.enteringPortal = false;
          await stepOut(ctx, { name, cell }).catch(error => { if (!(error instanceof ActionProblem)) throw error; });
          await ctx.sleep(PORTAL_POLICY.step_out_ms);
          ctx.enteringPortal = true;
        }
        if (name === "nether_portal") {

          const floor = cells.filter(c => support(blockAt({ ...c, y: c.y - 1 })));
          const entry = (floor.length ? floor : cells).sort((a, b) => here().distanceTo(new Vec3(a.x + .5, a.y, a.z + .5)) - here().distanceTo(new Vec3(b.x + .5, b.y, b.z + .5)))[0];
          await goto(ctx, new goals.GoalBlock(entry.x, entry.y, entry.z));
          release(bot);
          crossed = await changed(ctx, from, PORTAL_POLICY.wait_ms);
        } else {


          const center = cells.reduce((sum, c) => ({ x: sum.x + c.x + .5, y: sum.y + c.y, z: sum.z + c.z + .5 }), { x: 0, y: 0, z: 0 });
          const middle = new Vec3(center.x / cells.length, center.y / cells.length, center.z / cells.length);
          if (dimensionName(bot.game?.dimension) === from && !portalTouch(blockAt, here()))
            await goto(ctx, new goals.GoalNear(middle.x, middle.y + 1, middle.z, 2.5));
          release(bot);
          await ctx.call(() => bot.lookAt(middle, true));
          bot.setControlState("forward", true);
          try { crossed = await changed(ctx, from, PORTAL_POLICY.end_walk_ms); }
          finally { release(bot); }
          if (!crossed) crossed = await changed(ctx, from, PORTAL_POLICY.wait_ms - PORTAL_POLICY.end_walk_ms);
        }
      }
      if (!crossed)
        throw new ActionProblem(`I stood in the ${label} ${attempts} times for ${PORTAL_POLICY.wait_ms / 1000} seconds, but it didn't take me anywhere.`,
          { reason: "not_carried", portal: name, cell, attempts });
      await arrive(ctx, before);

      ctx.routes = [];
    } finally {
      ctx.enteringPortal = false;
      ctx.allowDimensionChange?.(false);
    }
    const to = dimensionName(bot.game?.dimension), arrival = portalTouch(blockAt, here(), { reach: 1 });
    const out = arrival ? await stepOut(ctx, arrival) : { stepped_out: null };
    const crossing = { kind: "portal_crossed", from: { dimension: from, name, cell }, to: { dimension: to, name: arrival?.name ?? null, cell: arrival?.cell ?? null },
      attempts, seconds: +((Date.now() - began) / 1000).toFixed(1), position: xyz(here()), stepped_out_of_arrival: out.stepped_out };
    ctx.emit(crossing);
    return crossing;
  }


  async function portalAction(ctx, args) {
    const bot = ctx.bot;
    if ((args.target == null) === (args.player == null))
      throw new ActionProblem("I need either one portal block or the name of a player whose portal I should take.");
    let portal;
    if (args.player != null) {
      const name = playerNamed(bot, args.player) ?? args.player, use = bot.companionPortals?.useFor(name);
      if (!use?.portal_cell)
        throw new ActionProblem(use ? `I know ${name} went to ${dimensionWords(use.likely_dimension)}, but I didn't see which portal they took.`
          : `I didn't see ${name} go through a portal.`, { reason: "portal_use_unknown", player: name, ...(use ? { last_portal: use } : {}) });
      portal = { name: use.portal, cell: use.portal_cell, dimension: use.portal_dimension };
    } else {
      const position = args.target.position ?? bot.entities?.[args.target.entity_id]?.position;
      if (!position) throw new ActionProblem("I need the position of a portal block.", { reason: "portal_position_missing" });
      portal = { name: null, cell: position, dimension: null };
    }



    const here = playersHere(bot);
    if (here.length && args.player_agreed !== true)
      throw new ActionProblem(`${nameList(here)} ${here.length === 1 ? "is" : "are"} here with me in ${dimensionWords(bot.game?.dimension)}, and going through alone would leave ${here.length === 1 ? "them" : "them all"} behind, so I didn't go. I'll ask first and go only if they agree.`,
        { reason: "ask_first", players_here: here });
    const crossing = await crossPortal(ctx, portal);
    const stuck = crossing.stepped_out_of_arrival === false ? " I couldn't step out of the portal I came out of, so it may take me back." : "";
    return result(crossing.stepped_out_of_arrival === false ? "partial" : "completed",
      `I went through the ${portalWords(crossing.from.name)} and I'm in ${dimensionWords(crossing.to.dimension)} now.${stuck}`, crossing);
  }
  return { crossPortal, portalAction };
}
