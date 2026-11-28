import { createTransferHandler } from "./transfer.js";
import { returnTransferCursor } from "./transfer-window.js";
import { furnaceLoadProblem } from "./furnace-slots.js";
import { createCreativeTakeHandler } from "./creative-take.js";
import { itemReference } from "./item-reference.js";
import { standingNodeY, standingTarget, trackPointGoalArrival, pointArrivalEvidence } from "./point-goal.js";
import { runPassage, passageBounds, passageSide, passageExit, passageBodyOverlaps, visiblePassageAim, doorwayAxis, sidewaysDoorMessage, gateBoundsAlong } from "./passage.js";
import { refinePointArrival } from './point-arrival.js';
import { createBlockOutputBoundary } from "./action-block-output.js";
import { knowledgeAvailable, knowledgeBlock, knowledgeBlocks, knowledgeTerrain } from "./block-knowledge.js";
import { watchTargetItemCollection } from "./move-collection.js";
import { supportInUse } from "./support-in-use.js";
import { Vec3 } from "vec3";
import { BatchItemReferences } from "./batch-items.js";
import pathfinderPackage from "mineflayer-pathfinder";
import prismarineItem from "prismarine-item";
import { SCHEMATIC_MAX_CELLS, folderSchematics, schematicCells } from "./litematic.js";
import { GAME_ACTION_CATALOG, validateActionRequest } from "../catalog.js";
import { roomProblems, roomSentence } from "./room-check.js";
import { expandBlueprint, buildPlanId, buildRank, isNaturalTerrain, isSoftObstacle, outsideRegion, redstonePhase, settledGround } from "./blueprint.js";
import { buildSearchCheckpoint, searchBuildFlight, buildSupportSearch } from './build-search.js';
import { planTilling, farmlandHydration, isHoe, isTillable, hoeIdleSentence } from "./tilling.js";
import { watchBedUse, bedUseOutcome, bedUseSettled } from "./bed-use.js";
import { runCombat, weaponScore } from "./combat.js";
import { runFlee } from "./flee.js";
import { SLEEP_POLICY, sleepTimeCheck, bedAt, bedsAround, chooseBed, choiceSentence, noBedSentence, ownBedSpots, bedLabel } from "./bed-choice.js";
import { FLEE_POLICY } from "../gameplay-policy.js";
import { craftPlan, planSentence, craftStationsFrom, furnacesFor } from "./recipe-plan.js";
import { installDoorWaypointCorrection, CLOSED_DOOR_STEP, closedHandDoor } from "./door-movements.js";
import { RouteMovements, FALLING, baseGuard, breakKind, probeRoute, installWaterEdgeCorrection, installEdgeBrake, footingNear, groundBelow, protectionReason } from "./route-movements.js";
import { columnTops, surfaceTarget, GoalSurface, shaftCost, shaftObstacle, stepWall, climbStep, ledgeBeside, gatherCells, gatherStands, dryAround } from "./surface.js";
import { surfaceLandings, surfaceEntries } from "./surface-destination.js";
import { digDownStep, digDownSentence, supportCell } from "./dig-down.js";
import { breakObstacle, obstacleSentence } from "./dig-rules.js";
import { threatAwareness } from "../../observation/threat-monitor.js";
import { SWIMMABLE, waterSurface, surveyWaterExits, endWhereResting } from "./water-exit.js";
import { WATER_EXIT_POLICY } from "../gameplay-policy.js";
import { selectVisibleDigAim } from "./dig-aim.js";
import { followGoal } from "./follow-goal.js";
import { placeWithReceipt, PlacementReceiptPending } from "./placement-receipt.js";
import { navigationInteractionEvidence, watchServerBlockState, serverConfirmedChange, awaitServerConfirmedChange } from "./navigation-interaction-evidence.js";
import { applyVanillaPlayerWidth } from "../../minecraft/player-app/mineflayer-physics.js";
import { PORTAL_POLICY } from "../gameplay-policy.js";
import { createPortalTravel, PortalFollow, portalWords, dimensionWords } from "./portal-travel.js";
import { createBedBlast } from "./bed-blast.js";
import { createBridge } from "./bridge.js";
import { aimArrow, shootingSpot } from "./ballistics.js";
import { createDeflect } from "./deflect.js";
import { breathStepCost } from "./breath-avoid.js";
import { SELF_PRESERVATION_POLICY } from "../gameplay-policy.js";
import { EYE_HEIGHT, airRoute, carriedDigSeconds, carriedPocket, digOption, eyesSubmerged, isWater, passable, pocketOption } from "./breath-escape.js";
import { droppedItemInfo, isDroppedItemEntity } from "../../observation/player-app/dropped-item.js";
import { entityBabyState } from "../../observation/player-app/entity-observation.js";
import { entityTraits, passengersOf, ridingInfo } from "../../observation/player-app/entity-traits.js";
import { entityNameMatches, findMissHelp, waterAboveBlocks } from "./find-results.js";
import { compassDirection } from "../../observation/player-app/entity-observation.js";
import { locatePlayer, playerIsHere, playerLocationView, playerNamed } from "../../observation/player-app/player-locator.js";
import { PLAYER_TRAVEL_POLICY, ROUTE_WALK_POLICY } from "../gameplay-policy.js";
import { planRouteWalk, legTarget, resumeIndex, routeTarget } from "./route-walk.js";
import { createRequire } from "node:module";
import { AsyncLocalStorage } from "node:async_hooks";
import { applyNavigationScheduling } from "./navigation-scheduling.js";
import { MOVEMENT_POLICY, ACTION_EXECUTION_POLICY, COLLECT_POLICY, COMBAT_LOOT_POLICY, POINT_ARRIVAL_POLICY, SURFACE_POLICY, DIG_DOWN_POLICY, OWN_ITEM_POLICY, PROGRESS_TIMEOUT_POLICY, actionTimeoutMs } from "../gameplay-policy.js";

const { pathfinder, goals } = pathfinderPackage;
const { getShapeFaceCenters } = createRequire(import.meta.url)("mineflayer-pathfinder/lib/shapes.js");
const CONTROL_NAMES = ["forward", "back", "left", "right", "jump", "sprint", "sneak"];
const FACES = { up: new Vec3(0, 1, 0), down: new Vec3(0, -1, 0), north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1), east: new Vec3(1, 0, 0), west: new Vec3(-1, 0, 0) };
const AIR = new Set(["air", "cave_air", "void_air"]);


const DIG_CONFIRMATION = { polls: 20, dig: true };



const REPLACEABLE = new Set([...AIR, "water", "lava", "short_grass", "grass", "tall_grass", "fern", "large_fern", "snow", "dead_bush", "vine"]);
const result = (status, message, details = {}) => ({ status, message, details });
const done = (message, details) => result("completed", message, details);
const xyz = p => p ? { x: p.x, y: p.y, z: p.z } : null;
const vec = p => new Vec3(p.x, p.y, p.z);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const cleanName = name => typeof name === "string" ? name.replace(/^minecraft:/, "") : name;

const spanWords = ms => ms >= 60000 ? `${Math.round(ms / 60000)} minute${Math.round(ms / 60000) === 1 ? "" : "s"}` : `${Math.round(ms / 1000)} second${Math.round(ms / 1000) === 1 ? "" : "s"}`;
const data = value => { try { return JSON.parse(JSON.stringify(value)); } catch { return null; } };
const blockProps = block => block?.getProperties?.() || {};
const hasFullCube = block => !!block?.shapes?.some(shape => shape[0] <= 0 && shape[1] <= 0 && shape[2] <= 0 && shape[3] >= 1 && shape[4] >= 1 && shape[5] >= 1);
const harmfulBlock = block => block && (MOVEMENT_POLICY.harmful_blocks.includes(block.name)
  || (MOVEMENT_POLICY.conditional_harmful_blocks.includes(block.name) && blockProps(block).lit !== false));
const shortBlock = block => block ? { position: xyz(block.position), name: block.name, properties: data(blockProps(block)) } : null;
function footprintCells(bot, feet, half, low, high) {
  const values = [];
  for (let x = Math.floor(feet.x - half + 1e-6); x <= Math.floor(feet.x + half - 1e-6); x++) {
    for (let z = Math.floor(feet.z - half + 1e-6); z <= Math.floor(feet.z + half - 1e-6); z++) {
      for (let y = low; y <= high; y++) values.push({ position: new Vec3(x, y, z), block: bot.blockAt(new Vec3(x, y, z)) });
    }
  }
  return values;
}
function bodyBlocks(bot, feet, margin = 0, below = 0) {
  const half = (bot.entity?.width || 0.6) / 2 + margin, height = bot.entity?.height || 1.8;
  return footprintCells(bot, feet, half, Math.floor(feet.y - below + 1e-6), Math.floor(feet.y + height - 1e-6));
}





const SURFACE_GAP = 1 / 16 + 1e-6;
function localFooting(bot, feet) {
  const half = (bot.entity?.width || 0.6) / 2, height = bot.entity?.height || 1.8;
  const underFootprint = (block, s) => block.position.x + s[0] < feet.x + half - 1e-5 && block.position.x + s[3] > feet.x - half + 1e-5 && block.position.z + s[2] < feet.z + half - 1e-5 && block.position.z + s[5] > feet.z - half + 1e-5;
  const cells = bodyBlocks(bot, feet), center = bot.blockAt(feet.offset(0, -1e-4, 0).floored());
  const intersections = cells.filter(({ block }) => block?.shapes?.some(s => underFootprint(block, s) && block.position.y + s[1] < feet.y + height - 1e-5 && block.position.y + s[4] > feet.y + 1e-5));

  const low = Math.floor(feet.y - SURFACE_GAP), ground = footprintCells(bot, feet, half, low - 1, Math.floor(feet.y - 1e-4)), floor = ground.filter(cell => cell.position.y >= low);
  const fromCenter = block => Math.hypot(block.position.x + 0.5 - feet.x, block.position.z + 0.5 - feet.z);
  const held = ground.flatMap(({ block }) => (block?.shapes || []).filter(s => underFootprint(block, s)).map(s => ({ block, top: block.position.y + s[4] })))
    .filter(({ top }) => top >= feet.y - SURFACE_GAP && top <= feet.y + 0.06).sort((a, b) => b.top - a.top || fromCenter(a.block) - fromCenter(b.block))[0];
  const centerTop = center?.shapes?.filter(s => feet.x >= center.position.x + s[0] && feet.x <= center.position.x + s[3] && feet.z >= center.position.z + s[2] && feet.z <= center.position.z + s[5]).reduce((max, s) => Math.max(max, center.position.y + s[4]), -Infinity);
  const support = held?.block ?? center, top = held?.top ?? centerTop;
  const unknown = cells.filter(cell => !cell.block).length + floor.filter(cell => !cell.block).length;
  const lava = cells.some(({ block }) => block?.name === "lava"), water = cells.some(({ block }) => block?.name === "water" || blockProps(block).waterlogged === true);
  const hazards = [...new Map([...cells.map(cell => cell.block), center, held?.block].filter(harmfulBlock).map(block => [JSON.stringify(xyz(block.position)), shortBlock(block)])).values()];
  const supported = held ? true : floor.some(cell => !cell.block) ? null : false;
  return { feet_position: xyz(feet), medium: lava ? "lava" : water ? "water" : "air", supported, support: shortBlock(support), support_top_y: Number.isFinite(top) ? top : null, body_clear: unknown ? null : !intersections.length, body_obstructions: intersections.slice(0, 4).map(cell => shortBlock(cell.block)), known_hazards: hazards, unknown_cells: unknown, locally_clear_standing_position: unknown ? null : supported && !intersections.length && !water && !lava && !hazards.length };
}
function movementHazards(bot, feet, margin = MOVEMENT_POLICY.body_margin_blocks) {
  return bodyBlocks(bot, feet, margin, MOVEMENT_POLICY.below_feet_margin_blocks).map(cell => cell.block).filter(harmfulBlock).map(shortBlock);
}
function searchCoverage(bot, center, radius) {
  let columns = 0, loaded = 0;
  const known = typeof bot.world?.getColumn === "function";
  for (let x = Math.floor((center.x - radius) / 16); x <= Math.floor((center.x + radius) / 16); x++) {
    for (let z = Math.floor((center.z - radius) / 16); z <= Math.floor((center.z + radius) / 16); z++) {
      const dx = Math.max(x * 16 - center.x, 0, center.x - (x + 1) * 16), dz = Math.max(z * 16 - center.z, 0, center.z - (z + 1) * 16);
      if (dx * dx + dz * dz > radius * radius) continue;
      columns++; if (known && bot.world.getColumn(x, z)) loaded++;
    }
  }
  return { search_shape: "3d_sphere", column_status_known: known, intersecting_chunk_columns: columns, loaded_chunk_columns: known ? loaded : null, unloaded_chunk_columns: known ? columns - loaded : null, all_intersecting_columns_loaded: known ? loaded === columns : null };
}
async function inspectTerrain(ctx, args) {
  const snapshot = await ctx.prepareBlockKnowledge();
  const details = knowledgeTerrain(snapshot, { dimension: ctx.bot.game?.dimension,
    center: args.target?.position || xyz(ctx.bot.entity.position), radius: args.radius || 8,
    limit: args.limit || 25, registry: ctx.bot.registry });
  return done("I described the blocks I can see or remember in that area. Surface heights are candidate standing spots; moving there shows whether the footing and route work.", details);
}

function diggingView(bot, block) {
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0), center = block.position.offset(0.5, 0.5, 0.5), blockers = new Map(), visible = [];
  if (typeof bot.world?.raycast !== "function") return { eye_position: xyz(eye), distance_to_center: distance(eye, center), raycast_available: false, visible_faces: [], blocking_blocks: [] };
  for (const axis of ["y", "x", "z"]) {
    const delta = eye[axis] - center[axis]; if (Math.abs(delta) <= 0.5) continue;
    const face = new Vec3(0, 0, 0); face[axis] = Math.sign(delta);
    const aim = center.plus(face.scaled(0.5)), ray = bot.world.raycast(eye, aim.minus(eye).normalize(), 5);
    if (!ray) continue;
    if (ray.position.equals(block.position)) {
      const actualFace = [FACES.down, FACES.up, FACES.north, FACES.south, FACES.west, FACES.east][ray.face];
      if (actualFace && !visible.some(value => value.x === actualFace.x && value.y === actualFace.y && value.z === actualFace.z)) visible.push(xyz(actualFace));
    }
    else if (ray.intersect && distance(eye, ray.intersect) <= distance(eye, aim) + 1e-6) blockers.set(JSON.stringify(xyz(ray.position)), shortBlock(ray));
  }
  return { eye_position: xyz(eye), distance_to_center: distance(eye, center), raycast_available: true, raycast_basis: "collision_shapes", visible_faces: visible, blocking_blocks: [...blockers.values()], selected_aim: digAimInfo(selectVisibleDigAim(bot, block)) };
}
function digAimInfo(selected) {
  return selected ? { point: xyz(selected.aim), intersection: xyz(selected.intersection), face: selected.face, distance: selected.distance, raycast_basis: selected.basis || "collision_shapes" } : null;
}
function diggingProblem(ctx, block, error) {
  const bot = ctx.bot;
  if (!/block not in view/i.test(error?.message || "")) return error;
  const view = diggingView(bot, block), obstruction = !view.visible_faces.length && view.blocking_blocks[0];
  const name = ctx.blockOutput.label(blockInfo(block), "block");
  return new ActionProblem(obstruction ? `I can't see a clear face of that ${name}; ${ctx.blockOutput.label(obstruction, "another block")} at (${obstruction.position.x}, ${obstruction.position.y}, ${obstruction.position.z}) is in the way. I need another angle.` : `I couldn't get a clear digging angle on that ${name} from here. I need another angle or a closer position.`, { target: blockInfo(block), digging_view: view, diagnostics: { name: error.name, message: error.message } });
}
function oxygenPoints(bot) {
  const key = bot.registry?.entitiesByName?.player?.metadataKeys?.indexOf("air_supply");
  const air = key >= 0 ? bot.entity?.metadata?.[key] : null;
  if (Number.isFinite(air)) return Math.max(0, Math.min(20, Math.round(air / 15)));
  if (bot.supportFeature?.("mcDataHasEntityMetadata")) return null;
  return Number.isFinite(bot.oxygenLevel) && bot.oxygenLevel >= 0 && bot.oxygenLevel <= 20 ? bot.oxygenLevel : null;
}
const itemInfo = item => item ? { item_ref: itemReference(item), slot: item.slot, name: item.name, type: item.type, count: item.count, metadata: item.metadata, display_name: item.displayName, enchants: data(item.enchants || []), components: data(item.components || []), nbt: data(item.nbt) } : null;
const blockInfo = block => block ? { position: xyz(block.position), name: block.name, type: block.type, state_id: block.stateId, properties: data(blockProps(block)), diggable: block.diggable, bounding_box: block.boundingBox, sign_text: block.signText ?? null } : null;
function standingProbe(bot, feet) {
  const read = position => {
    const block = bot.blockAt(position);
    return block ? { ...blockInfo(block), shapes: data(block.shapes || []), loaded: true } : { position: xyz(position), loaded: false };
  };
  return { requested_feet: xyz(feet), feet: read(feet.floored()), head: read(feet.offset(0, 1.8 - 1e-6, 0).floored()), support: read(feet.offset(0, -1e-6, 0).floored()), fractional_feet_y: !Number.isInteger(feet.y), check: "standing_full_cubes_only" };
}



const entityInfo = (entity, bot, { raw = true } = {}) => {
  if (!entity) return null;
  const traits = entityTraits(entity, bot), riding = ridingInfo(entity, bot), passengers = passengersOf(entity, bot);
  return { entity_id: entity.id, uuid: entity.uuid ?? null, name: entity.name ?? entity.username ?? null, username: entity.username ?? null, ...(entity.name === "item" ? { dropped_item: droppedItemInfo(entity) } : {}),
    ...(traits ? { traits } : {}), ...(riding ? { riding } : {}), ...(passengers ? { passengers } : {}),
    position: xyz(entity.position), velocity: xyz(entity.velocity), height: entity.height, width: entity.width, health: entity.health ?? null, baby: entityBabyState(entity, bot?.registry),
    ...(raw ? { metadata: data(entity.metadata), equipment: entity.equipment?.map(itemInfo), passenger_ids: entity.passengers?.map(value => value.id ?? value) }
      : equipped(entity).length ? { equipment: equipped(entity) } : {}) };
};

const equipped = entity => (entity.equipment || []).map(item => item?.name).filter(name => typeof name === "string" && name !== "air");
const inventoryItems = bot => bot.inventory?.items?.() || (bot.inventory?.slots || []).filter(Boolean);
const inventoryCounts = bot => Object.fromEntries((bot.inventory?.slots ? bot.inventory.slots.slice(5, 46).filter(Boolean) : inventoryItems(bot)).reduce((counts, item) => counts.set(item.name, (counts.get(item.name) || 0) + item.count), new Map()));
const inventoryDelta = (before, bot) => {
  const after = inventoryCounts(bot);
  return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].map(name => [name, (after[name] || 0) - (before[name] || 0)]).filter(([, count]) => count));
};

class ActionProblem extends Error {
  constructor(message, details = {}, status = "failed") { super(message); this.details = details; this.status = status; }
}
class ActionInterrupted extends Error {}

const INTERACTION_PACKETS = new Set(["window_click", "block_place", "use_item", "use_entity", "held_item_slot", "enchant_item", "select_trade", "name_item", "update_sign", "edit_book", "arm_animation", "vehicle_move", "steer_vehicle"]);


function callSite(error) {
  return (error?.stack || "").split("\n").slice(2, 6).map(line => line.trim().replace(/^at /, "")
    .replace(/\(?[^\s()]*[\\/]([^\\/\s()]+):(\d+):\d+\)?/, "$1:$2")).filter(Boolean);
}


const CALL_OWNER = new AsyncLocalStorage();
function installCancellationGuard(bot, token) {
  const restorers = [], guardedWindows = new WeakSet();
  const blocked = () => token.controller.signal.aborted && (!token.abandoned || CALL_OWNER.getStore() === token);
  if (bot._client?.write) {
    const client = bot._client, original = client.write;
    const write = function (name, packet, ...rest) {
      if (blocked()) {
        const cancellation = name === "block_dig" && [1, 5].includes(packet?.status);
        const safeSlotChange = name === "held_item_slot" && token.cancellingUse;
        if (!cancellation && !safeSlotChange && (INTERACTION_PACKETS.has(name) || name === "block_dig")) {
          token.blockedPackets.push(name);



          return;
        }
      }
      return original.call(this, name, packet, ...rest);
    };
    client.write = write;
    restorers.push(() => { if (client.write === write) client.write = original; });
  }
  if (typeof bot.clickWindow === "function") {
    const original = bot.clickWindow;
    const click = function (...args) { if (blocked()) throw new ActionInterrupted("A delayed inventory click was cancelled."); return original.apply(this, args); };
    bot.clickWindow = click;
    restorers.push(() => { if (bot.clickWindow === click) bot.clickWindow = original; });
  }
  const guardWindow = window => {
    if (!window || guardedWindows.has(window) || typeof window.acceptClick !== "function") return;
    guardedWindows.add(window);
    const original = window.acceptClick;




    const accept = function (...args) { return blocked() ? [] : original.apply(this, args); };
    window.acceptClick = accept;
    restorers.push(() => { if (window.acceptClick === accept) window.acceptClick = original; });
  };
  guardWindow(bot.inventory); guardWindow(bot.currentWindow);
  bot.on?.("windowOpen", guardWindow);


  const openWindow = async activate => {
    let timer, onOpen, onAbort, onEnd;
    const opened = new Promise((resolve, reject) => {
      onOpen = window => resolve(window);
      onAbort = () => reject(new ActionInterrupted("Opening the window was stopped."));
      onEnd = () => reject(new ActionProblem("I lost the connection before that window opened."));
      bot.on("windowOpen", onOpen);
      bot.on("end", onEnd);
      token.controller.signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => reject(new ActionProblem("I couldn't open that container or workstation from here during this attempt.")), Math.min(5000, token.timeoutMs || 5000));
      if (blocked()) onAbort();
    });
    opened.catch(() => {});
    try {
      if (blocked()) throw new ActionInterrupted("Opening the window was stopped.");
      await activate(); // Keep this pending until an internal delayed look ends.
      return await opened;
    } finally {
      clearTimeout(timer); bot.removeListener("windowOpen", onOpen); bot.removeListener("end", onEnd);
      token.controller.signal.removeEventListener("abort", onAbort);
    }
  };
  for (const [name, activate] of [["openBlock", (block, direction, cursor) => bot.activateBlock(block, direction, cursor)], ["openEntity", entity => bot.activateEntity(entity)]]) {
    if (typeof bot[name] !== "function") continue;
    const original = bot[name];
    const open = (...args) => openWindow(() => activate(...args));
    bot[name] = open;
    restorers.push(() => { if (bot[name] === open) bot[name] = original; });
  }
  return () => { bot.removeListener?.("windowOpen", guardWindow); restorers.reverse().forEach(restore => restore()); };
}

/**
 * A single actor owns the bot's movement, look, hands and GUI until it settles.
 * Mineflayer does not expose cancellation for every GUI API. Aborted calls are
 * cleaned up immediately, and a still-pending API quarantines this adapter from
 * new actions until it settles. No delayed executor step may run after abort.
 */


export function createActionAdapter({ getBot, getScope = () => null, getBlockKnowledge = () => null, prepareBlockKnowledge = null, recordBlockInteraction = null, placedBy = () => null, ownBuild = () => false, schematicsDirectory = undefined, schematics = folderSchematics(schematicsDirectory), progressTimeout = PROGRESS_TIMEOUT_POLICY, settleAbandonMs = ACTION_EXECUTION_POLICY.settle_abandon_ms } = {}) {
  if (typeof getBot !== "function") throw new TypeError("getBot is required");
  let active = null;
  let batchItems = null;

  let lastAbandoned = null;
  const idleWaiters = new Set();
  const clearActive = token => {
    if (active !== token) return;
    active = null;
    for (const wake of [...idleWaiters]) wake();
  };



  const abandon = async token => {
    if (active !== token || !token.pending.size) return;
    const pending = [...token.pending];
    token.abandoned = true;
    await cleanup(token.bot, token);
    lastAbandoned = { action: token.action, pending_calls: pending.length, waited_ms: Date.now() - token.finishedAt,
      calls: pending.map(promise => callSite(token.sites.get(promise))) };
    clearActive(token);
  };
  const whenIdle = async ({ signal } = {}) => {
    while (active) {
      if (signal?.aborted) throw new ActionInterrupted("Waiting for the previous action was stopped.");
      await new Promise((resolve, reject) => {
        const wake = () => { idleWaiters.delete(wake); signal?.removeEventListener("abort", abort); resolve(); };
        const abort = () => { idleWaiters.delete(wake); reject(new ActionInterrupted("Waiting for the previous action was stopped.")); };
        idleWaiters.add(wake);
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
  };
  const cleanup = async (bot, token) => {
    if (bot.usingHeldItem && (token?.controller.signal.aborted || token?.cancelCharge) && /^(bow|crossbow|trident|fishing_rod)$/.test(bot.heldItem?.name || "")) {


      if (typeof bot.setQuickBarSlot === "function" && Number.isInteger(bot.quickBarSlot)) {
        token.cancellingUse = true;
        try { bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9); token.cancelledCharge = true; }
        catch { token.chargeMayContinue = true; }
        finally { token.cancellingUse = false; }
      } else token.chargeMayContinue = true;
    }
    const attempts = [
      () => bot.pathfinder?.setGoal(null),
      () => bot.pathfinder?.stop(),
      () => bot.stopDigging?.(),
      () => bot.usingHeldItem && !token?.chargeMayContinue && bot.deactivateItem?.(),
      () => bot.look?.(bot.entity?.yaw || 0, bot.entity?.pitch || 0, true),
      ...CONTROL_NAMES.map(name => () => bot.setControlState?.(name, false)),


      () => bot.currentWindow && !bot.currentWindow.selectedItem && (bot.currentWindow.close ? bot.currentWindow.close() : bot.closeWindow?.(bot.currentWindow)),
    ];
    await Promise.allSettled(attempts.map(async attempt => attempt()));
  };





  const storeHeldCursor = async bot => {

    if (getBot() !== bot || !(bot.currentWindow || bot.inventory)?.selectedItem || typeof bot.clickWindow !== "function") return null;






    await settledCursor(bot);
    if (typeof bot._syncWindow === "function" && (bot.currentWindow || bot.inventory)?.selectedItem) {
      const window = bot.currentWindow || bot.inventory;
      await Promise.race([bot._syncWindow(window).catch(() => {}), new Promise(resolve => setTimeout(resolve, CURSOR_SETTLE.sync_ms))]);
      await settledCursor(bot);
    }
    const window = bot.currentWindow || bot.inventory, held = window?.selectedItem;
    if (!held) return null;
    const item = { name: held.name, count: held.count };
    let stored = false;
    try { stored = await returnTransferCursor({ bot, check() {}, call: fn => fn() }, window, [window.inventoryStart ?? 9, window.inventoryEnd ?? 45], null) && !window.selectedItem; }
    catch { stored = false; }
    if (stored && bot.currentWindow === window) {
      try { await (window.close ? window.close() : bot.closeWindow?.(window)); }
      catch { /* The item is stored; a window that won't close is no worse than before. */ }
    }
    return { ...item, returned_to_inventory: stored };
  };
  const release = async () => {
    if (!active) return { settled: true };
    const token = active;
    token.controller.abort(new ActionInterrupted("Stopped by a new decision."));
    await cleanup(token.bot, token);
    return { settled: !!token.settled };
  };
  const execute = async (request, { signal, report = () => {}, batch = null, origin = null, routes = null } = {}) => {
    try { validateActionRequest(request); }
    catch (error) { return result("failed", "I need a clearer action before I can do that.", { diagnostics: { message: error.message } }); }
    const bot = getBot();


    if (active && active.bot !== bot) { const abandoned = active; abandoned.controller.abort(); clearActive(abandoned); }
    if (active) return result("failed", "I'm still finishing the previous movement or interaction.", { busy: true, pending_calls: active.pending.size });
    if (!bot?.entity?.position) return result("failed", "I'm not connected to the world yet.");
    if (signal?.aborted) return result("interrupted", "I stopped before starting that action.");
    applyVanillaPlayerWidth(bot);
    const controller = new AbortController();



    let scopeValue = getScope(), scope = JSON.stringify(scopeValue), crossingDimension = false;
    const sameScope = () => {
      const current = getScope();
      return JSON.stringify(crossingDimension && current && typeof current === "object" ? { ...current, dimension: scopeValue?.dimension } : current) === scope;
    };
    if (!batch?.id || !Number.isInteger(batch.index) || batch.index < 0) batchItems = null;
    else if (!batchItems || batchItems.id !== batch.id || batchItems.bot !== bot || batchItems.scope !== scope || batch.index !== batchItems.index + 1) {
      batchItems = { id: batch.id, index: batch.index - 1, bot, scope, refs: new BatchItemReferences(bot) };
    }
    if (batchItems) { batchItems.index = batch.index; batchItems.refs.beginAction(); }
    const inventoryBefore = inventoryCounts(bot);
    const token = { bot, controller, pending: new Set(), sites: new WeakMap(), action: request.name, finished: false, settled: false, blockedPackets: [] };
    token.restoreGuard = installCancellationGuard(bot, token);
    active = token;
    lastAbandoned = null;
    const finishToken = async () => {
      if (!token.finished) return;

      if (token.pending.size) {
        if (!token.abandoned && !token.abandonTimer) {
          token.finishedAt ??= Date.now();
          token.abandonTimer = setTimeout(() => void abandon(token), settleAbandonMs);
        }
        return;
      }
      clearTimeout(token.abandonTimer);

      if (token.abandoned) { token.restoreGuard(); return; }
      if (!token.finishing) token.finishing = (async () => {


        await cleanup(bot, token);
        token.restoreGuard();

        token.cursor = await storeHeldCursor(bot);
        token.settled = true; clearActive(token);
      })();
      await token.finishing;
    };
    const progress = [];
    const check = () => {
      if (controller.signal.aborted) throw new ActionInterrupted("The action was stopped.");
      if (getBot() !== bot || !sameScope()) {
        controller.abort();
        throw new ActionInterrupted("The world or connection changed.");
      }
    };
    const wait = async (promise, site = null) => {

      const pending = Promise.resolve(promise);
      token.pending.add(pending);
      if (site) token.sites.set(pending, site);
      pending.then(() => { token.pending.delete(pending); void finishToken(); }, () => { token.pending.delete(pending); void finishToken(); });
      check();
      let onAbort;
      try {
        return await Promise.race([pending, new Promise((_, reject) => {
          onAbort = () => reject(new ActionInterrupted("The action was stopped."));
          controller.signal.addEventListener("abort", onAbort, { once: true });
        })]);
      } finally { controller.signal.removeEventListener("abort", onAbort); }
    };


    const call = async fn => { check(); const site = new Error(); const value = await wait(CALL_OWNER.run(token, fn), site); check(); return value; };
    const sleep = ms => call(() => new Promise(resolve => { const timer = setTimeout(finish, ms); const cancel = () => finish(); function finish() { clearTimeout(timer); controller.signal.removeEventListener("abort", cancel); resolve(); } controller.signal.addEventListener("abort", cancel, { once: true }); }));
    let blockOutput;



    let changeReports = 0;
    const emit = update => { check(); update = blockOutput.project(update);
      if (["block_placed", "block_broken", "block_effect"].includes(update?.kind) && update.changed === true)
        update = { ...update, change_index: changeReports++ };
      progress.push(update); if (progress.length > 128) progress.shift(); try { report(update); } catch { /* Reporting cannot change a game action. */ } };
    const ctx = { bot, check, call, sleep, emit, signal: controller.signal, progress, batchItems: batchItems?.refs, origin, schematics, action: request.name };




    ctx.cancelCharge = () => { token.cancelCharge = true; };
    ctx.status = update => { check(); try { report(update); } catch { /* Reporting cannot change a game action. */ } };



    ctx.policy = event => {
      try { report({ kind: "action_policy_applied", policy_id: "action.movement_safety", thresholds: MOVEMENT_POLICY, ...event }); }
      catch { /* Operator telemetry cannot change an action. */ }
    };


    const recordInteraction = recordBlockInteraction && ((block, info = {}) => recordBlockInteraction(block,
      { ...info, built: info.basis === "block_change_after_placement" && !!ctx.buildPlanCells?.has(`${block.position.x},${block.position.y},${block.position.z}`) }));
    blockOutput = createBlockOutputBoundary(() => ctx.getBlockKnowledge?.(), () => bot.game?.dimension, { recordBlockInteraction: recordInteraction });
    ctx.blockOutput = blockOutput;
    ctx.getBlockKnowledge = () => getBlockKnowledge();

    ctx.placedBy = position => placedBy(position);

    ctx.ownBuild = position => ownBuild(position) === true;


    ctx.routes = Array.isArray(routes) ? routes : [];
    ctx.allowDimensionChange = on => {
      crossingDimension = !!on;
      if (!on) { scopeValue = getScope(); scope = JSON.stringify(scopeValue); }
    };
    ctx.routeWalks = [];
    ctx.prepareBlockKnowledge = async () => {
      if (typeof prepareBlockKnowledge === "function") await call(() => prepareBlockKnowledge({ signal: controller.signal }));
      check();
      const snapshot = getBlockKnowledge();
      if (!knowledgeAvailable(snapshot, bot.game?.dimension)) throw new ActionProblem("I can't confirm what I can see or remember about those blocks yet.", { knowledge_unavailable: true });
      return snapshot;
    };
    ctx.watchMovement = () => {
      if (token.movementMonitor) return;
      const restoreDoors = installDoorWaypointCorrection(bot), restoreEdges = installWaterEdgeCorrection(bot);
      const restoreBrake = installEdgeBrake(bot, { onBrake: condition => ctx.policy({ reason: "edge_step_braked", condition,
        after: condition.kind === "walk" ? { sprint: false } : condition.kind === "stop" ? { forward: false, sprint: false } : { velocity_toward_drop: 0 } }) });
      token.restoreWaypoints = () => { restoreDoors(); restoreEdges(); restoreBrake(); };
      let leavingExistingHazard = movementHazards(bot, bot.entity.position, 0).length > 0;
      ctx.policy({ reason: "movement_monitor_started", condition: { initial_hazard_contact: leavingExistingHazard },
        before: { position: xyz(bot.entity.position), monitor_active: false },
        after: { monitor_active: true, initial_contact_escape_exemption: leavingExistingHazard } });
      const monitor = () => {
        if (controller.signal.aborted || getBot() !== bot || !bot.entity?.position) return;
        const feet = bot.entity.position, velocity = bot.entity.velocity || new Vec3(0, 0, 0);

        if (creativeMode(bot)) return;


        if (leavingExistingHazard) {
          if (movementHazards(bot, feet, 0).length) return;
          leavingExistingHazard = false;
        }
        const horizontalProjection = value => Math.max(-MOVEMENT_POLICY.projected_horizontal_limit_blocks,
          Math.min(MOVEMENT_POLICY.projected_horizontal_limit_blocks, (value || 0) * MOVEMENT_POLICY.horizontal_velocity_multiplier));
        const projected = feet.offset(horizontalProjection(velocity.x), Math.max(-MOVEMENT_POLICY.projected_down_limit_blocks,
          Math.min(MOVEMENT_POLICY.projected_up_limit_blocks, (velocity.y || 0) * MOVEMENT_POLICY.vertical_velocity_multiplier)), horizontalProjection(velocity.z));
        const hazards = new Map();
        for (let i = 0; i <= MOVEMENT_POLICY.projected_segments; i++) {
          const sample = feet.plus(projected.minus(feet).scaled(i / MOVEMENT_POLICY.projected_segments));
          for (const hazard of movementHazards(bot, sample)) hazards.set(JSON.stringify(hazard.position), hazard);
        }



        if (ctx.origin === "self_preservation") for (const [key, hazard] of hazards)
          if (!((hazard.position.x + 0.5 - feet.x) * velocity.x + (hazard.position.z + 0.5 - feet.z) * velocity.z > 0)) hazards.delete(key);
        if (!hazards.size) return;
        token.safetyStop = { position: xyz(feet), projected_feet: xyz(projected), hazards: [...hazards.values()], response: "stopped_inputs_and_navigation", continuing_physics_possible: true };
        const update = blockOutput.project({ kind: "movement_safety_stop", ...token.safetyStop });
        progress.push(update); try { report(update); } catch { /* Reporting cannot control the reflex. */ }
        const before = { position: xyz(feet), velocity: xyz(velocity), projected_feet: xyz(projected),
          aborted: controller.signal.aborted, controls: data(bot.controlState) };
        controller.abort(new ActionInterrupted("Movement stopped before a known hazard."));
        ctx.policy({ reason: "projected_hazard_contact", condition: { initial_contact_escape_exemption: leavingExistingHazard,
          hazards: update.hazards, samples: MOVEMENT_POLICY.projected_segments + 1 }, before,
          after: { aborted: controller.signal.aborted, controls: data(bot.controlState), cleanup_requested: true,
            continuing_physics_possible: true, replacement_goal_selected: false } });
      };
      token.movementMonitor = monitor;



      bot.on("physicsTick", monitor);
      token.movementTimer = setInterval(monitor, MOVEMENT_POLICY.monitor_interval_ms);
      monitor();
    };




    ctx.endMovementWatch = () => {
      clearInterval(token.movementTimer);
      if (token.movementMonitor) bot.removeListener("physicsTick", token.movementMonitor);
      token.movementMonitor = null;
      token.restoreWaypoints?.();
      token.restoreWaypoints = null;
    };
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });


    const progressDeadline = request.args.timeout_ms == null && progressTimeout.actions.includes(request.name);
    const progressMade = { count: 0, last_at: null };
    let timeoutMs = progressDeadline ? progressTimeout.no_progress_ms : actionTimeoutMs(request);
    token.timeoutMs = timeoutMs;
    let timedOut = false;
    ctx.policy({ policy_id: "action.execution_bounds", thresholds: ACTION_EXECUTION_POLICY,
      reason: request.args.timeout_ms == null ? progressDeadline ? "progress_action_timeout" : "default_action_timeout" : "explicit_action_timeout",
      before: { requested_timeout_ms: request.args.timeout_ms ?? null, duration_ms: request.args.duration_ms ?? null, action: request.name },
      after: { effective_timeout_ms: timeoutMs, ...(progressDeadline ? { progress_deadline: progressTimeout } : {}) } });
    const startedAt = Date.now();
    const onTimeout = () => {
      timedOut = true;
      ctx.policy({ policy_id: "action.execution_bounds", thresholds: ACTION_EXECUTION_POLICY, reason: "action_timeout_elapsed",
        before: { effective_timeout_ms: timeoutMs, aborted: controller.signal.aborted,
          ...(progressDeadline ? { progress_deadline: { blocks: progressMade.count, last_progress_ms_ago: Date.now() - (progressMade.last_at ?? startedAt) } } : {}) },
        after: { abort_requested: true } });
      controller.abort();
    };
    let timer = setTimeout(onTimeout, timeoutMs);


    ctx.progressed = () => {
      if (!progressDeadline || timedOut) return;
      progressMade.count++; progressMade.last_at = Date.now();
      const deadline = Math.min(progressMade.last_at + progressTimeout.no_progress_ms, startedAt + progressTimeout.max_total_ms);
      if (deadline <= startedAt + timeoutMs) return;
      clearTimeout(timer);
      timeoutMs = deadline - startedAt;
      token.timeoutMs = timeoutMs;
      timer = setTimeout(onTimeout, Math.max(0, deadline - Date.now()));
    };
    const timeoutSentence = () => !progressDeadline ? "I stopped because that took longer than the time I had."
      : timeoutMs >= progressTimeout.max_total_ms ? `I stopped because one ${request.name} action runs for at most ${spanWords(progressTimeout.max_total_ms)}.`
        : `I stopped because I went ${spanWords(progressTimeout.no_progress_ms)} without breaking ${progressMade.count ? "another" : "a"} block I was after.`;


    ctx.extendTimeout = extraMs => {
      if (request.args.timeout_ms != null || timedOut || !(extraMs > 0)) return 0;
      clearTimeout(timer);
      timeoutMs += Math.round(extraMs);
      token.timeoutMs = timeoutMs;
      timer = setTimeout(onTimeout, Math.max(0, startedAt + timeoutMs - Date.now()));
      ctx.policy({ policy_id: "action.execution_bounds", thresholds: ACTION_EXECUTION_POLICY, reason: "action_timeout_extended",
        before: { extra_ms: Math.round(extraMs) }, after: { effective_timeout_ms: timeoutMs } });
      return extraMs;
    };
    const scopeTimer = setInterval(() => { if (getBot() !== bot || !sameScope()) controller.abort(); }, 100);
    const onAbort = () => { void cleanup(bot, token); };
    controller.signal.addEventListener("abort", onAbort, { once: true });
    let outcome;
    try {
      outcome = await handlers[request.name](ctx, request.args);
      check();
    } catch (error) {
      if (error instanceof ActionInterrupted || controller.signal.aborted) {

        const note = ctx.interruptNote?.() ?? null;
        outcome = result("interrupted", `${token.safetyStop ? `I stopped moving because ${blockOutput.label(token.safetyStop.hazards[0], "a hazard")} was in or immediately beside my next steps. I may still be falling or sliding.` : timedOut ? timeoutSentence() : "I stopped what I was doing."}${note?.sentence ? ` ${note.sentence}` : ""}`,
          { progress, timed_out: timedOut, ...(note?.details || {}), ...(token.safetyStop ? { movement_safety_stop: token.safetyStop } : {}) });
      }
      else if (error instanceof ActionProblem) outcome = result(error.status === "failed" && progress.length ? "partial" : error.status, error.message, { ...error.details, progress });
      else outcome = result(progress.length ? "partial" : "failed", "I couldn't finish that interaction. I may need a different position or the world may have changed.", { progress, diagnostics: { name: error.name, message: error.message } });
    } finally {
      clearTimeout(timer);
      clearInterval(scopeTimer);
      clearInterval(token.movementTimer);
      if (token.movementMonitor) bot.removeListener("physicsTick", token.movementMonitor);
      token.restoreWaypoints?.();
      signal?.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", onAbort);
      await cleanup(bot, token);
      token.finished = true;
      await finishToken();
    }
    if (token.pending.size) outcome.details = { ...outcome.details, settling: true, pending_calls: token.pending.size };
    if (token.cursor) outcome.details = { ...outcome.details, cursor_after_action: token.cursor };
    if (token.blockedPackets.length) outcome.details = { ...outcome.details, blocked_delayed_interactions: [...new Set(token.blockedPackets)] };
    if (token.cancelledCharge) outcome.details = { ...outcome.details, charged_use_cancelled_by_slot_change: true };
    if (token.chargeMayContinue) outcome.details = { ...outcome.details, held_use_may_continue: true };
    if (ctx.verifiedBuildBlocks) outcome.details = { ...outcome.details, verified_blocks: ctx.verifiedBuildBlocks };
    if (ctx.itemSlotRemaps?.length) outcome.details = { ...outcome.details, item_slot_remaps: ctx.itemSlotRemaps };

    if (ctx.routeWalks.length) {
      outcome.details = { ...outcome.details, route: ctx.routeWalks.at(-1), ...(ctx.routeWalks.length > 1 ? { route_walks: ctx.routeWalks } : {}) };
      outcome.message += ctx.routeWalks.map(routeSentence).join("");
    }
    if (ctx.passageReceipt) {
      outcome.details = { ...outcome.details, passage: ctx.passageReceipt };
      if (ctx.passageReceipt.close_after && ctx.passageReceipt.closing.status !== "closed"
        && !outcome.message.includes("haven't confirmed closing")) outcome.message += " I haven't confirmed closing the passage.";
    }
    outcome.details = { ...outcome.details, final_position: xyz(bot.entity?.position), actual_inventory_changes: inventoryDelta(inventoryBefore, bot), scope: scope === undefined ? null : JSON.parse(scope) };
    if (outcome.status !== "completed" || batch?.index === batch?.size - 1) batchItems = null;
    return blockOutput.project(outcome, { action: request.name });
  };


  const schematicSummaries = () => schematics.summaries?.(getBot()?.registry ?? null) ?? null;
  return { catalog: GAME_ACTION_CATALOG, execute, release, whenIdle, schematicSummaries, abandonedCalls: () => lastAbandoned, get busy() { return !!active; } };
}

function requireTarget(target, kind) {
  if (!target || (target.entity_id === null || target.entity_id === undefined) === !target.position) throw new ActionProblem("I need one exact entity or block location to act on.");
  if (kind === "entity" && target.entity_id == null) throw new ActionProblem("I need the exact creature or player to act on.");
  if (kind === "block" && !target.position) throw new ActionProblem("I need the block's exact location.");
}
function entityAt(ctx, target) {
  ctx.check(); requireTarget(target, "entity");
  const entity = ctx.bot.entities?.[target.entity_id];
  if (!entity?.position || entity.isValid === false) throw new ActionProblem("I can't see that creature or player anymore.", { target });
  if (target.expected_name && ![entity.name, entity.username].includes(cleanName(target.expected_name))) throw new ActionProblem("That target has changed, so I stopped to avoid interacting with someone else.", { target, actual: entityInfo(entity, ctx.bot) });


  if (target.uuid && entity.uuid !== target.uuid) throw new ActionProblem(`That is no longer the same target I was asked to interact with: entity ${target.entity_id} is now ${entity.username || entity.name || "an entity"} with uuid ${entity.uuid ?? "unknown"}, not ${target.uuid}.`,
    { target, reason: "uuid_mismatch", actual: entityInfo(entity, ctx.bot) });
  return entity;
}



const UNATTACKABLE = new Set(["item", "experience_orb", "arrow", "spectral_arrow", "trident"]);
function checkNemesisAttack(ctx, entity, { melee = true, equipWeapon = false } = {}) {
  const { bot } = ctx;
  if (!bot.nemesis || entity?.type !== "player") return;
  const player = bot.players?.[entity.username];
  if (player?.uuid?.toLowerCase() !== bot.nemesis.opponent || player.entity !== entity
      || bot.entities?.[entity.id] !== entity || entity.isValid === false || bot.nemesis.dead.has(entity)
      || player.gamemode === 1 || player.gamemode === 3) {
    throw new ActionProblem("I can only attack the living Survival player who invited me.", { reason: "not_nemesis_opponent" });
  }
  if (melee && weaponScore(bot.heldItem) <= 0 && !(equipWeapon && bot.inventory?.items?.().some(item => weaponScore(item) > 0))) {
    throw new ActionProblem("I need to equip a weapon before fighting my opponent.", { reason: "no_weapon" });
  }
}
function attackableEntityAt(ctx, target) {
  const entity = entityAt(ctx, target);
  if (entity === ctx.bot.entity || UNATTACKABLE.has(entity.name))
    throw new ActionProblem("I can't hit that. The game disconnects anyone who attacks a dropped item, an experience orb, an arrow or trident, or themselves.", { target, actual: entityInfo(entity, ctx.bot), reason: "not_attackable" });
  return entity;
}
function blockAt(ctx, target) {
  ctx.check(); requireTarget(target, "block");
  const position = vec(target.position);
  if (![position.x, position.y, position.z].every(Number.isInteger)) throw new ActionProblem("I need whole block coordinates for that interaction.");
  const block = ctx.bot.blockAt(position);
  if (!block) throw new ActionProblem("That part of the world isn't loaded around me yet.", { position: xyz(position), unloaded: true });
  if (target.expected_name && block.name !== cleanName(target.expected_name)) throw new ActionProblem(ctx.blockOutput.current(blockInfo(block)) ? "The block there has changed, so I stopped before touching it." : "I could not confirm the expected block there, so I stopped before touching it.", { expected: target.expected_name, actual: blockInfo(block) });
  return block;
}
function positionOf(ctx, target, aim = false) {
  requireTarget(target);
  if (target.entity_id != null) {
    const entity = entityAt(ctx, target);
    return entity.position.offset(0, aim ? Math.max(0.1, (entity.height || 1) * 0.7) : 0, 0);
  }
  if (target.expected_name) blockAt(ctx, target);
  return vec(target.position);
}
function exactBlock(position, expected_name = null) { return { position: xyz(position), entity_id: null, expected_name, uuid: null }; }
function pickItem(ctx, selector, slots = ctx.bot.inventory?.slots || [], range = [0, slots.length]) {
  if (!selector || (selector.slot == null && !selector.name)) throw new ActionProblem("I need to know which item to use.");
  const originalSelector = selector;
  if (slots === ctx.bot.inventory?.slots && selector.slot != null && ctx.batchItems) {
    selector = ctx.batchItems.resolve(selector);
    if (!selector) throw new ActionProblem("The item I moved earlier in this sequence has changed. I need to check it again before using it.", { selector: originalSelector });
    if (selector.slot !== originalSelector.slot) (ctx.itemSlotRemaps ||= []).push({ requested_slot: originalSelector.slot, resolved_slot: selector.slot, name: slots[selector.slot]?.name ?? null, reason: "verified_equip_move_in_same_batch" });
  }
  const selected = selector.slot != null ? slots[selector.slot] : slots.slice(range[0], range[1]).find(item => item?.name === cleanName(selector.name));
  if (!selected || (selector.slot != null && (selector.slot < range[0] || selector.slot >= range[1])) || (selector.name && selected.name !== cleanName(selector.name))) throw missingItem(selector, slots, range, slots === ctx.bot.inventory?.slots ? ctx.bot.inventory : null);
  return selected;
}




function missingItem(selector, slots, range, inventory = null) {
  const name = selector.name ? cleanName(selector.name) : null;
  const carried = name ? slots.flatMap((item, slot) => item?.name === name && slot >= range[0] && slot < range[1] ? [slot] : []) : [];
  if (selector.slot == null || !carried.length && !slots[selector.slot]) {
    if (!name) return new ActionProblem("I don't have that item in the expected slot.", { selector, reason: "slot_empty" });
    const start = inventory?.inventoryStart, end = inventory?.inventoryEnd;
    const full = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= slots.length
      && !slots.some(item => item?.name === name) && Array.from({ length: end - start }, (_, index) => slots[start + index]).every(Boolean);
    const pickup = full ? "My inventory is full, so I need to drop or store something to free a slot before walking over the item to pick it up."
      : "If it is on the ground, I need to walk onto it to pick it up first.";
    return new ActionProblem(`I don't carry any ${name.replace(/_/g, " ")}. ${pickup}`, { selector, reason: "not_carried", ...(full ? { inventory_full: true, free_inventory_slots: 0 } : {}) });
  }
  const held = slots[selector.slot]?.name ?? null;
  if (held && held === name) return new ActionProblem(`I can't use slot ${selector.slot} for this.`, { selector, reason: "slot_out_of_range" });
  return new ActionProblem(held ? `Slot ${selector.slot} now holds ${held.replace(/_/g, " ")}${name ? `, not ${name.replace(/_/g, " ")}` : ""}.${carried.length ? ` I have it in slot ${carried.join(", ")}.` : ""}`
    : `Slot ${selector.slot} is empty now.${carried.length ? ` I have it in slot ${carried.join(", ")}.` : ""}`,
  { selector, reason: "slot_changed", slot_holds: held, found_in_slots: carried });
}


const creativeMode = bot => bot.game?.gameMode === "creative";
async function creativeSupply(ctx, name) {
  const bot = ctx.bot, wanted = cleanName(name), id = bot.registry.itemsByName[wanted]?.id;
  if (!creativeMode(bot) || !Number.isInteger(id) || inventoryItems(bot).some(item => item.name === wanted)) return false;
  const slots = bot.inventory.slots, held = 36 + (bot.quickBarSlot || 0);
  const slot = [36, 37, 38, 39, 40, 41, 42, 43, 44].find(index => index !== held && !slots[index]) ?? 36 + ((bot.quickBarSlot + 1) % 9);
  const Item = prismarineItem(bot.registry);
  await ctx.call(() => bot.creative.setInventorySlot(slot, new Item(id, Math.min(64, bot.registry.items[id]?.stackSize || 64))));
  return true;
}
async function equip(ctx, selector, destination = "hand") {
  const item = pickItem(ctx, selector);
  const oldSlot = item.slot, before = ctx.batchItems?.beforeEquip();
  await ctx.call(() => ctx.bot.equip(item, destination));
  if (destination !== "hand" || oldSlot < 36 || oldSlot > 44) await syncInventory(ctx);
  const destinationSlot = destination === "hand" ? 36 + ctx.bot.quickBarSlot : ctx.bot.getEquipmentDestSlot?.(destination);
  if (before && Number.isInteger(destinationSlot)) ctx.batchItems.afterEquip(before, oldSlot, destinationSlot);
  return item;
}
async function syncInventory(ctx, window = ctx.bot.currentWindow || ctx.bot.inventory) {
  if (typeof ctx.bot._syncWindow === "function") await ctx.call(() => ctx.bot._syncWindow(window));
}
function waitForPlacementRotation(ctx, ticks) {



  return ctx.call(() => new Promise((resolve, reject) => {
    let remaining = ticks, timer;
    const finish = error => {
      clearTimeout(timer);
      ctx.bot.removeListener("physicsTick", tick);
      ctx.bot.removeListener("end", ended);
      ctx.signal.removeEventListener("abort", aborted);
      if (error) reject(error); else resolve();
    };
    const tick = () => { if (--remaining <= 0) finish(); };
    const aborted = () => finish(new ActionInterrupted("The placement was stopped."));
    const ended = () => finish(new ActionInterrupted("The game connection ended."));
    ctx.bot.on("physicsTick", tick); ctx.bot.on("end", ended);
    ctx.signal.addEventListener("abort", aborted, { once: true });
    timer = setTimeout(() => finish(new ActionProblem("I couldn't finish turning toward the placement direction.")), ticks * 50 + 5000);
    if (ctx.signal.aborted) aborted();
  }));
}
const craftingRemainder = bot => ({ grid: (bot.inventory?.slots || []).slice(0, 5).map(itemInfo), cursor: itemInfo(bot.inventory?.selectedItem) });
const hasCraftingInputs = bot => !!bot.inventory?.selectedItem || (bot.inventory?.slots || []).slice(1, 5).some(Boolean);
async function settleCraftingInventory(ctx) {



  const began = Date.now(); let changedAt = began, updates = 0;
  const signature = () => JSON.stringify({ slots: (ctx.bot.inventory?.slots || []).map(itemInfo), cursor: itemInfo(ctx.bot.inventory?.selectedItem) });
  let previous = signature();
  const updated = packet => {
    if (packet?.windowId != null && ![0, -1, -2, ctx.bot.currentWindow?.id].includes(packet.windowId)) return;
    changedAt = Date.now(); updates++;
  };
  const events = ["window_items", "set_slot", "set_player_inventory", "set_cursor_item"];
  for (const name of events) ctx.bot._client?.on?.(name, updated);
  try {
    await syncInventory(ctx);
    do {
      await ctx.sleep(25);
      const current = signature();
      if (current !== previous) { previous = current; changedAt = Date.now(); }
      if (Date.now() - began >= 150 && Date.now() - changedAt >= 120) return { stable: true, observed_ms: Date.now() - began, server_updates: updates };
    } while (Date.now() - began < 1500);
    return { stable: false, observed_ms: Date.now() - began, server_updates: updates };
  } finally { for (const name of events) ctx.bot._client?.removeListener?.(name, updated); }
}
async function returnCraftingInputs(ctx) {
  if (!hasCraftingInputs(ctx.bot)) return { complete: true, moved_stacks: 0 };
  const window = ctx.bot.inventory;
  if (ctx.bot.currentWindow || typeof ctx.bot.clickWindow !== "function") return { complete: false, reason: "crafting_input_transfer_unavailable", ...craftingRemainder(ctx.bot) };
  let moved = 0;
  const finish = (complete, reason) => ({ complete, moved_stacks: moved, ...(reason ? { reason } : {}), ...craftingRemainder(ctx.bot) });
  const storageSlot = held => {
    const start = window.inventoryStart ?? 9, end = window.inventoryEnd ?? 45;
    let destination = -1;
    for (let slot = start; slot < end; slot++) if (!window.slots[slot]) { destination = slot; break; }
    if (destination < 0) destination = window.slots.findIndex((item, slot) => slot >= start && slot < end && item?.type === held.type && item.metadata === held.metadata && JSON.stringify(item.nbt ?? null) === JSON.stringify(held.nbt ?? null) && JSON.stringify(item.components ?? []) === JSON.stringify(held.components ?? []) && item.count + held.count <= (item.stackSize || ctx.bot.registry.items[item.type]?.stackSize || 64));
    return destination;
  };
  const storeCursor = async () => {
    const held = window.selectedItem;
    if (!held) return true;
    const destination = storageSlot(held);
    if (destination < 0) return false; // No outside click that could drop material.
    await ctx.call(() => ctx.bot.clickWindow(destination, 0, 0));
    const settled = await settleCraftingInventory(ctx);
    if (!settled.stable || window.selectedItem) return false;
    moved++; return true;
  };
  if (!await storeCursor()) return finish(false, "cursor_material_not_confirmed_stored");
  for (let slot = 1; slot <= 4; slot++) {
    if (!window.slots[slot]) continue;
    if (storageSlot(window.slots[slot]) < 0) return finish(false, "no_space_for_crafting_input");

    await ctx.call(() => ctx.bot.clickWindow(slot, 0, 0));
    const settled = await settleCraftingInventory(ctx);
    if (!settled.stable || window.slots[slot]) return finish(false, "crafting_input_not_confirmed_withdrawn");
    if (!await storeCursor()) return finish(false, "crafting_input_not_confirmed_stored");
  }
  return finish(!hasCraftingInputs(ctx.bot));
}





function routeOptions(ctx, { dig = "natural", allow_place = false, max_drop = null, may_break = null, ...rest } = {}) {

  return { ...rest, dig, allow_place, max_drop: max_drop ?? ctx.routeDefaults?.max_drop ?? MOVEMENT_POLICY.default_max_drop_blocks,
    may_break: may_break ?? ctx.routeDefaults?.may_break ?? null };
}





const SPRINT_ACTIONS = new Set(["flee", "combat"]);
function sprintAllowed(ctx) {
  const food = ctx.bot?.food;
  return !(Number.isFinite(food) && food <= MOVEMENT_POLICY.walk_at_hunger_points)
    || SPRINT_ACTIONS.has(ctx.action) || ["self_preservation", "defensive_combat"].includes(ctx.origin);
}
function routeMovements(ctx, { dig, allow_place, max_drop, may_break, liquid_cost = null, step_cost = null, break_cost = null, scaffold_items = null, place_cost = null, block_place_cost = null }, guard) {
  const movement = new RouteMovements(ctx.bot, { dig, placedBy: position => ctx.placedBy?.(position) ?? null, ownBuild: position => ctx.ownBuild?.(position) ?? false,
    mayBreak: (may_break || []).map(cell => ({ x: Math.floor(cell.x), y: Math.floor(cell.y), z: Math.floor(cell.z) })), nearBase: guard?.near });
  for (const door of ctx.sealedDoors || []) movement.sealedDoors.add(door);




  const breath = breathStepCost(ctx.bot);
  if (breath) movement.exclusionAreasStep.push(breath);
  if (!ctx.enteringPortal) for (const name of PORTAL_POLICY.blocks) {
    const id = ctx.bot.registry?.blocksByName?.[name]?.id;
    if (Number.isInteger(id)) movement.blocksToAvoid.add(id);
  }
  movement.allow1by1towers = allow_place;
  movement.maxDropDown = max_drop;
  movement.infiniteLiquidDropdownDistance = MOVEMENT_POLICY.infinite_liquid_drop;


  movement.allowParkour = MOVEMENT_POLICY.allow_parkour;

  Object.defineProperty(movement, "allowSprinting", { configurable: true, enumerable: true, get: () => sprintAllowed(ctx) });
  movement.liquidCost = liquid_cost ?? MOVEMENT_POLICY.route_liquid_cost;


  movement.swimSubmergedCost = MOVEMENT_POLICY.swim_submerged_cost;
  movement.exclusionAreasStep.push(block => block?.position && SWIMMABLE.test(block.name || "")
    && SWIMMABLE.test(ctx.bot.blockAt(block.position.offset(0, 1, 0))?.name || "") ? MOVEMENT_POLICY.swim_submerged_cost : 0);
  if (step_cost) movement.exclusionAreasStep.push(step_cost);
  if (break_cost) movement.exclusionAreasBreak.push(break_cost);
  movement.exclusionAreasStep.push(block => block?.position && movementHazards(ctx.bot, block.position.offset(0.5, 0, 0.5), MOVEMENT_POLICY.route_hazard_margin_blocks).length ? MOVEMENT_POLICY.route_hazard_cost : 0);

  movement.defaultScaffolding = [...movement.scafoldingBlocks];
  if (!allow_place) movement.scafoldingBlocks = [];
  else if (scaffold_items) movement.scafoldingBlocks = [...scaffold_items];



  else movement.scafoldingBlocks = THROWAWAY.map(name => ctx.bot.registry?.itemsByName?.[name]?.id).filter(Number.isInteger);
  if (allow_place && place_cost) movement.exclusionAreasPlace.push(place_cost);
  if (allow_place && block_place_cost != null) movement.placeCost = block_place_cost;
  return movement;
}
function navigation(ctx, options = {}) {
  if (!ctx.bot.pathfinder) {
    if (typeof ctx.bot.loadPlugin !== "function") throw new ActionProblem("I can't plan a walking route in this connection.");
    ctx.bot.loadPlugin(pathfinder);
  }
  const { dig, allow_place, max_drop, may_break, liquid_cost, step_cost, scaffold_items, search } = options = routeOptions(ctx, options);
  applyNavigationScheduling(ctx.bot.pathfinder, search);


  if (search) Object.assign(ctx.bot.pathfinder, search);
  const guard = dig === "none" ? null : baseGuard(ctx.bot, position => ctx.placedBy?.(position) ?? null, position => ctx.ownBuild?.(position) ?? false);
  const upstream = { maxDropDown: 4, infiniteLiquidDropdownDistance: true, allowParkour: true, canDig: true, allow1by1towers: true };
  const before = { max_drop_blocks: upstream.maxDropDown, infinite_liquid_drop: upstream.infiniteLiquidDropdownDistance,
    allow_parkour: upstream.allowParkour, path_shortcut: ctx.bot.pathfinder.enablePathShortcut,
    can_dig: upstream.canDig, allow_towers: upstream.allow1by1towers };
  const movement = routeMovements(ctx, options, guard);
  ctx.bot.pathfinder.enablePathShortcut = MOVEMENT_POLICY.enable_path_shortcut;



  ctx.bot.pathfinder.runInteraction = (name, ...args) => navigationInteractionEvidence(ctx, name, args,
    () => ctx.call(() => name === "placeBlock" && typeof ctx.bot._genericPlace === "function"
    ? placeWithReceipt(ctx.bot, args[0], args[1], { swingArm: "right" }, ctx.signal)
    : ctx.bot[name](...args)), blockInfo);
  ctx.bot.pathfinder.setMovements(movement);
  ctx.policy({ reason: "navigation_constraints_applied",
    condition: { requested: { dig, allow_place, max_drop, may_break: may_break?.length ?? 0, base_blocks_near: guard?.anchors.length ?? null, liquid_cost, custom_step_cost: !!step_cost, ...(scaffold_items ? { scaffold_items: scaffold_items.length } : {}), ...(search ? { search } : {}) } }, before,
    after: { max_drop_blocks: movement.maxDropDown, infinite_liquid_drop: movement.infiniteLiquidDropdownDistance,
      allow_parkour: movement.allowParkour, path_shortcut: ctx.bot.pathfinder.enablePathShortcut,
      can_dig: movement.canDig, allow_towers: movement.allow1by1towers,
      scaffolding_enabled: allow_place, hazard_step_cost: MOVEMENT_POLICY.route_hazard_cost } });
  ctx.watchMovement();
  return ctx.bot.pathfinder;
}






class DoorOnRoute extends Error {
  constructor(step) { super("A closed door is next on the route."); this.name = "DoorOnRoute"; this.step = step; }
}
async function goto(ctx, goal, options) {


  restOnLand(ctx.bot, goal);
  await rememberedRouteFirst(ctx, goal, options);


  const trapped = waterExitBeforeRoute(ctx, goal);
  let exitTried = !!trapped, exitProblem = null;


  if (trapped && !trapped.candidates.length) await leaveWater(ctx, trapped, "enclosed_without_exit");
  if (trapped) {
    try { await leaveWater(ctx, trapped, "no_level_bank_nearby"); }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; exitProblem = error; }
  }
  for (let crossed = 0; ; crossed++) {
    try { return await walkRoute(ctx, goal, options); }
    catch (error) {
      if (error instanceof ActionProblem && !ctx.leavingWater && waterExitNeeded(ctx, goal)) {

        if (exitProblem) { exitProblem.details = { ...exitProblem.details, route: error.details }; throw exitProblem; }
        if (!exitTried) {
          exitTried = true;
          const survey = surveyWaterExit(ctx, goal, "route_failed", { climbLast: error.details?.diagnostics?.name === "NoPath" });

          if (!survey.surface && !SWIMMABLE.test(ctx.bot.blockAt(ctx.bot.entity.position.floored())?.name || "")) throw error;
          await leaveWater(ctx, survey, "route_failed_in_water", error);
          continue;
        }
      }
      if (!(error instanceof DoorOnRoute)) {
        if (options?.probe && error instanceof ActionProblem && ["NoPath", "Timeout"].includes(error.details?.diagnostics?.name)) await explainNoRoute(ctx, goal, options, error);
        throw error;
      }


      if (ctx.approachingPassage)
        throw new ActionProblem("The only way I found to a spot where I can reach that door goes through another closed door.", { door: error.step, reason: "approach_through_door" });
      if (crossed >= MOVEMENT_POLICY.route_door_limit)
        throw new ActionProblem(`I met more than ${MOVEMENT_POLICY.route_door_limit} closed doors on this route, so I stopped.`, { door: error.step });
      await crossRouteDoor(ctx, error.step);
    }
  }
}





const explainsNoRoute = (ctx, args) => args.dig !== "none" && !["self_preservation", "defensive_combat"].includes(ctx.origin);
async function explainNoRoute(ctx, goal, options, error) {
  const settings = routeOptions(ctx, options), guard = settings.dig === "none" ? null : baseGuard(ctx.bot, position => ctx.placedBy?.(position) ?? null, position => ctx.ownBuild?.(position) ?? false);
  const make = () => routeMovements(ctx, settings, guard);
  const carried = make();
  carried.scafoldingBlocks = carried.defaultScaffolding;

  const point = options.target?.entity_id == null ? options.target?.position : null;
  let ground = null;
  if (point && !footingNear(ctx.bot, point, options.range ?? 0)) {
    ground = groundBelow(ctx.bot, point);
    if (!ground) {
      error.message = `${error.message} Nothing near that point has room to stand on, and I found no ground under it.`;
      return;
    }
    goal = new goals.GoalNear(ground.x + 0.5, ground.y, ground.z + 0.5, Math.max(1, options.range ?? 0));
  }
  let report;
  try {
    report = await probeRoute(ctx.bot, goal, make, { maxDrop: settings.max_drop, canProbeBreak: settings.dig !== "none",
      canPlace: !settings.allow_place && carried.countScaffoldingItems() > 0, yieldTurn: () => ctx.sleep(0) });
  } catch (caught) { if (caught instanceof ActionInterrupted) throw caught; return; }
  const hp = ctx.bot.health, label = block => ctx.blockOutput.label(blockInfo(block), "a block");
  const why = { placed_by_player: "placed by a player", placed_leaves: "placed leaves", made_block: "a made block", near_base: "near a base", built_by_me: "part of something I built" };
  const sentences = ground ? [`That point is in the air: nothing within reach of it has room to stand on. The ground under it is at height ${ground.y}; checked toward there instead.`] : [];
  const ironDoors = new Map();
  for (const probe of report.probes) {
    if (probe.found === null) { sentences.push(`I couldn't finish checking whether ${{ max_drop: "a longer fall", allow_place: "placing blocks", may_break: "breaking protected blocks", all: "all of those together" }[probe.relaxation]} would help.`); continue; }
    if (!probe.found) continue;


    const doorOf = block => block.name === "iron_door" ? block.position.offset(0, blockProps(block).half === "upper" ? -1 : 0, 0).toString() : null;
    for (const p of probe.protected || []) if (doorOf(p.block) && seenAsIs(ctx, p.block)) ironDoors.set(doorOf(p.block), p.block);
    const broken = probe.protected?.filter(p => !ironDoors.has(doorOf(p.block)));
    if (probe.protected?.length && !broken.length) continue;
    const fall = probe.fall_damage > 0 ? ` Its longest fall is ${probe.longest_fall.blocks} blocks${probe.longest_fall.into_water ? ", into water" : ""}, about ${probe.fall_damage} HP of fall damage in all${Number.isFinite(hp) ? ` (you have ${Math.round(hp)})` : ""}.` : "";
    const placed = probe.placed ? ` It places ${probe.placed} block${probe.placed === 1 ? "" : "s"} you carry.` : "";
    const kept = broken?.length ? ` It breaks ${broken.slice(0, 6).map(p => `${label(p.block)} at ${["x", "y", "z"].map(k => p.block.position[k]).join(", ")} (${why[p.reason]})`).join("; ")}${broken.length > 6 ? ` and ${broken.length - 6} more` : ""}; ask a player before naming them in may_break.` : "";
    const lead = { max_drop: `With max_drop ${probe.longest_fall?.blocks ?? "higher"} a route gets there.`, allow_place: "With allow_place a route gets there.",
      may_break: "A route gets there only by breaking blocks routes keep.", all: "Only a route that combines a longer fall, placing blocks and breaking protected blocks gets there." }[probe.relaxation];
    sentences.push(`${lead}${fall}${placed}${kept}`);
  }
  for (const door of ironDoors.values()) sentences.push(ironDoorSentence(ctx, door, true));
  if (report.probes.length && report.probes.every(probe => probe.found === false)) sentences.push("Neither a longer fall, placing blocks nor breaking protected blocks would get there from here.");
  if (report.nearest) sentences.push(`The nearest I can get with these settings is ${["x", "y", "z"].map(k => report.nearest.position[k]).join(", ")}.`);
  error.message = [error.message, ...sentences].join(" ");
  error.details = { ...error.details, route_check: { ...(ground ? { target_in_air: true, ground_below: { x: ground.x, y: ground.y, z: ground.z } } : {}), probes: report.probes.map(probe => ({ ...probe,
    ...(probe.protected ? { protected: probe.protected.map(p => ({ block: blockInfo(p.block), reason: p.reason })) } : {}) })), nearest: report.nearest } };
  ctx.policy({ reason: "route_failure_checked", condition: { max_drop: settings.max_drop, allow_place: settings.allow_place, dig: settings.dig },
    after: { probes: report.probes.map(probe => ({ relaxation: probe.relaxation, found: probe.found })), nearest: report.nearest } });
}



const inWaterNow = bot => !!bot.entity?.isInWater || (bot.entity?.onGround !== true && !!waterSurface(bot));
function landGoal(bot, goal) {
  if (!goal || goal instanceof goals.GoalInvert) return null;
  let point = null;
  if (goal.entity?.position) point = goal.entity.position.floored();
  else if ([goal.x, goal.y, goal.z].every(Number.isFinite)) point = new Vec3(Math.floor(goal.x), Math.floor(goal.y), Math.floor(goal.z));
  else if ([goal.x, goal.z].every(Number.isFinite)) {

    const x = Math.floor(goal.x), z = Math.floor(goal.z), from = Math.floor(bot.entity.position.y);
    for (let y = from + 24; y >= from - 24 && !point; y--) {
      const block = bot.blockAt(new Vec3(x, y, z));
      if (block && (SWIMMABLE.test(block.name) || block.shapes?.length)) point = new Vec3(x, y + 1, z);
    }
  }
  const feet = point && bot.blockAt(point), below = point && bot.blockAt(point.offset(0, -1, 0));
  if (!feet || SWIMMABLE.test(feet.name) || SWIMMABLE.test(below?.name || "")) return null;
  return point;
}
const restOnLand = (bot, goal) => endWhereResting(bot, goal, current => !!landGoal(bot, current));





const CANOPY = /_leaves$|_log$|_wood$|^(vine|lily_pad|cocoa|bee_nest)$/;
function columnTop(bot, x, z) {
  const cx = Math.floor(x), cz = Math.floor(z), from = Math.floor(bot.entity?.position?.y ?? 64);
  for (let y = from + 24; y >= from - 24; y--) {
    const block = bot.blockAt(new Vec3(cx, y, cz));
    if (!block || CANOPY.test(block.name)) continue;
    if (SWIMMABLE.test(block.name)) return { x: cx, y, z: cz, water: true };
    if (block.shapes?.length && block.boundingBox === "block") return { x: cx, y, z: cz, water: false };
  }
  return null;
}




function shoreFor(bot, x, z, range) {
  const top = columnTop(bot, x, z);
  if (!top?.water) return null;
  const feet = bot.entity.position;
  if (range > 0 && !bot.entity.isInWater && Math.hypot(feet.x - x, feet.z - z) <= range) return null;
  const radius = MOVEMENT_POLICY.xz_shore_search_blocks, cx = Math.floor(x), cz = Math.floor(z);
  const dry = column => {
    const ground = columnTop(bot, column.x, column.z);
    if (!ground || ground.water) return false;
    const feet = bot.blockAt(new Vec3(ground.x, ground.y + 1, ground.z)), head = bot.blockAt(new Vec3(ground.x, ground.y + 2, ground.z));
    return !!feet && !!head && feet.boundingBox === "empty" && head.boundingBox === "empty" && !SWIMMABLE.test(feet.name) && feet.name !== "lava" && head.name !== "lava";
  };
  let best = null;
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) {
    const d = Math.hypot(cx + 0.5 - x + dx, cz + 0.5 - z + dz);
    if (d > radius || best && d >= best.distance || !dry({ x: cx + dx, z: cz + dz })) continue;
    best = { x: cx + dx, z: cz + dz, distance: +d.toFixed(1), requested: { x, z } };
  }
  return best;
}
const atGoal = (bot, goal) => { const p = bot.entity.position.floored(); try { return goal.isEnd(p) || goal.isEnd(p.offset(0, 1, 0)); } catch { return false; } };
const waterExitNeeded = (ctx, goal) => inWaterNow(ctx.bot) && !!landGoal(ctx.bot, goal) && !atGoal(ctx.bot, goal);


function waterExitDigTime(bot, block, { onGround }) {
  const time = item => block.digTime(item?.type ?? null, false, false, !onGround, item?.enchants || [], bot.entity?.effects || {});
  const best = inventoryItems(bot).filter(item => !block.canHarvest || block.canHarvest(item.type)).map(item => ({ item, ms: time(item) }))
    .filter(value => Number.isFinite(value.ms)).sort((a, b) => a.ms - b.ms)[0] || { item: bot.heldItem || null, ms: time(bot.heldItem || null) };
  const tool = /_(pickaxe|shovel|axe|hoe|sword)$|^shears$/.test(best.item?.name || "") ? best.item.name : null;
  return Number.isFinite(best.ms) ? { seconds: +(best.ms / 1000).toFixed(2), tool } : null;
}
function surveyWaterExit(ctx, goal, trigger, { climbLast = false } = {}) {
  const bot = ctx.bot, target = landGoal(bot, goal), placeItem = scaffoldChoice(bot, inventoryCounts(bot), {})?.names[0] ?? null;
  const survey = surveyWaterExits(bot, { radius: WATER_EXIT_POLICY.search_blocks, policy: WATER_EXIT_POLICY,
    goal: target && { x: target.x + 0.5, z: target.z + 0.5 },
    goalReached: node => { try { return goal.isEnd(new Vec3(node.x, node.y, node.z)); } catch { return false; } },
    digTime: (block, options) => waterExitDigTime(bot, block, options),
    placeItem, placeCount: placeItem ? inventoryCounts(bot)[placeItem] || 0 : 0,

    keep: target ? [{ x: target.x, y: target.y - 1, z: target.z }] : [] });





  if (climbLast) survey.candidates.sort((a, b) => (a.method === "climb") - (b.method === "climb"));



  const exitFirst = trigger === "before_route" && !!survey.surface && !survey.swim_reaches_goal && !survey.candidates.some(exit => exit.method === "climb")
    && !survey.banks.passage && (survey.candidates.length > 0 || survey.enclosed === true);
  ctx.policy({ policy_id: "action.water_exit", thresholds: WATER_EXIT_POLICY, reason: "water_exit_survey",
    condition: { trigger, position: xyz(bot.entity.position), goal: target && xyz(target), ...(climbLast ? { level_banks_last: "route_found_no_path" } : {}) },
    after: { ...waterSurveySummary(survey), enclosed: survey.enclosed ?? null, exit_before_route: trigger === "before_route" ? exitFirst : null } });
  survey.exit_first = exitFirst;
  return survey;
}
function waterExitBeforeRoute(ctx, goal) {
  if (ctx.leavingWater || !waterExitNeeded(ctx, goal)) return null;
  const survey = surveyWaterExit(ctx, goal, "before_route");
  return survey.exit_first ? survey : null;
}
const waterExitSummary = exit => exit && { method: exit.method, stand: exit.stand, exit: exit.exit, bank: exit.bank, swim_blocks: exit.swim_blocks,
  seconds: +exit.seconds.toFixed(2), cost: +exit.cost.toFixed(2), ...(exit.dig ? { dig: exit.dig } : {}), ...(exit.place ? { place: exit.place } : {}) };
const waterSurveySummary = survey => ({ surface: survey.surface, reason: survey.reason ?? null, searched_blocks: survey.searched_blocks ?? null,
  surface_cells: survey.surface_cells ?? 0, banks: survey.banks, swim_reaches_goal: survey.swim_reaches_goal, unavailable: survey.unavailable,
  candidate_count: survey.candidates.length, candidates: survey.candidates.slice(0, 5).map(waterExitSummary) });
async function leaveWater(ctx, survey, trigger, routeError = null) {
  const bot = ctx.bot, attempts = [];
  ctx.leavingWater = true;
  try {
    for (const exit of survey.candidates.slice(0, WATER_EXIT_POLICY.exit_attempts)) {
      const attempt = await attemptWaterExit(ctx, exit);
      attempts.push(attempt);
      if (!attempt.out_of_water) continue;
      ctx.policy({ policy_id: "action.water_exit", thresholds: WATER_EXIT_POLICY, reason: "water_exit_finished", condition: { trigger },
        after: { out_of_water: true, exit: waterExitSummary(exit), attempts } });
      return { trigger, exit, attempts };
    }
  } finally { ctx.leavingWater = false; }
  ctx.policy({ policy_id: "action.water_exit", thresholds: WATER_EXIT_POLICY, reason: attempts.length ? "water_exit_failed" : "water_exit_unavailable",
    condition: { trigger }, after: { out_of_water: !inWaterNow(bot), attempts, ...waterSurveySummary(survey) } });

  const dig = survey.unavailable?.dig;
  throw new ActionProblem(waterExitMessage(ctx, survey, attempts), { water_exit: { trigger, surface_top_y: survey.surface?.top ?? null,
    searched_blocks: survey.searched_blocks ?? null, banks: survey.banks, attempts,
    place: survey.unavailable?.place ?? "available", dig: dig ? { reason: dig.reason, block: blockInfo(bot.blockAt(vec(dig.block.position))), blocks: dig.blocks, seconds: dig.seconds, tool: dig.tool } : null },
    position: xyz(bot.entity.position), ...(routeError ? { route: routeError.details } : {}) }, routeError?.status ?? "failed");
}
function waterExitMessage(ctx, survey, attempts) {
  if (!survey.surface) return "I'm in the water, but I couldn't find open water above me to climb out from here.";
  const { banks, unavailable } = survey, radius = survey.searched_blocks;
  const tried = { climb: "climbing a level bank", dig: "breaking the bank block above the water", place: "placing a block as a step",
    dig_steps: "cutting steps into the bank", place_tower: "placing blocks as steps" };
  if (attempts.length) return `I tried ${[...new Set(attempts.map(attempt => tried[attempt.method]))].join(" and ")} to get out of the water, but it didn't work. ${attempts.at(-1).stopped_because || "I didn't reach dry ground."} I'm still in the water.`;
  const low = banks.one_above ? "one block" : banks.two_above ? "two blocks" : null;
  const parts = [low ? `Within ${radius} blocks no bank is level with the water's top; the lowest are ${low} above it, and I can't climb that from the water.`
    : banks.higher ? `Within ${radius} blocks every bank is three or more blocks above the water, too high to climb from the water.`
    : `I found no bank I could reach within ${radius} blocks.`];
  if (low) {
    parts.push({ no_placeable_block: "I have no block to place as a step.", one_block_for_two_steps: "I carry only one block to place, and that bank needs two steps." }[unavailable.place]
      ?? (unavailable.place ? "I found no spot to place a step block." : ""));
    const dig = unavailable.dig, name = dig && ctx.blockOutput.label(blockInfo(ctx.bot.blockAt(vec(dig.block.position))), "the bank block");
    if (dig?.reason === "too_slow") parts.push(`${dig.blocks > 1 ? `Cutting steps into ${name} (${dig.blocks} blocks)` : `Breaking ${name}`} with ${dig.tool ? dig.tool.replaceAll("_", " ") : "my hands"} would take about ${Math.round(dig.seconds)} seconds while swimming, longer than the ${WATER_EXIT_POLICY.max_dig_seconds} I allow.`);
    else if (dig?.reason === "destination_support") parts.push(`I won't break ${name}: the spot I'm heading for stands on it.`);
    else if (dig?.reason === "no_flat_ground_behind") parts.push("The ground behind that bank rises further, so cutting two steps into it wouldn't get me out.");
    else if (dig) parts.push(`I don't break ${name} to get out.`);
  }
  return `${parts.filter(Boolean).join(" ")} I'm still in the water.`;
}
const WATER_EXIT_STEP = { climb: "I'm swimming to a bank level with the water to climb out.",
  dig: "I'm breaking the bank block above the water to make a step out.", place: "I'm placing a block in the water as a step out.",
  dig_steps: "I'm cutting steps into the bank to climb out of the water.", place_tower: "I'm placing blocks in the water as steps out." };
async function attemptWaterExit(ctx, exit) {
  const bot = ctx.bot, started = Date.now();
  let problem = null;
  const local = { dig: "none", search: { searchRadius: WATER_EXIT_POLICY.search_blocks + 4, thinkTimeout: WATER_EXIT_POLICY.route_think_ms } };
  const blocks = (exit.dig || []).map(cell => blockInfo(bot.blockAt(vec(cell))));
  const to = cell => new goals.GoalBlock(cell.x, cell.y, cell.z);
  ctx.emit({ kind: "water_exit", phase: "started", method: exit.method, message: WATER_EXIT_STEP[exit.method], stand: exit.stand, exit: exit.exit,
    ...(blocks.length ? { blocks } : {}), ...(exit.place ? { position: { x: exit.place.x, y: exit.place.y, z: exit.place.z }, item: exit.place.item } : {}) });
  try {
    if (exit.method !== "climb") {
      const feet = bot.entity.position;
      if (Math.floor(feet.x) !== exit.stand.x || Math.floor(feet.z) !== exit.stand.z || !waterSurface(bot)) await walkRoute(ctx, to(exit.stand), local);
      if (exit.method === "dig") await digWaterExitStep(ctx, exit, exit.dig);
      if (exit.method === "dig_steps") {

        await digWaterExitStep(ctx, exit, exit.dig.slice(0, 2));
        await walkRoute(ctx, to(exit.notch), local);
        await digWaterExitStep(ctx, { ...exit, wading: true }, exit.dig.slice(2));
      }
      if (exit.method === "place" || exit.method === "place_tower") await placeWaterExitStep(ctx, exit);
      if (exit.method === "place_tower") {


        await walkRoute(ctx, to(exit.step), local);
        const item = bot.registry.itemsByName[exit.place.item]?.id;
        await walkRoute(ctx, to(exit.exit), { ...local, allow_place: true, scaffold_items: Number.isInteger(item) ? [item] : null });
      }
    }
    await walkRoute(ctx, to(exit.exit), local);
  } catch (error) {
    if (error instanceof ActionInterrupted || ctx.signal.aborted || !(error instanceof ActionProblem || error instanceof DoorOnRoute)) throw error;
    problem = error;
  } finally { if (!ctx.signal.aborted) for (const name of ["jump", "sneak"]) bot.setControlState(name, false); }

  for (let i = 0; i < 10 && bot.entity.onGround === false && !bot.entity.isInWater; i++) await ctx.sleep(50);
  const attempt = { method: exit.method, out_of_water: !inWaterNow(bot), seconds: +((Date.now() - started) / 1000).toFixed(2), position: xyz(bot.entity.position),
    ...(problem ? { stopped_because: problem.message, ...(problem.details?.reason ? { reason: problem.details.reason } : {}) } : {}) };
  ctx.emit({ kind: "water_exit", phase: attempt.out_of_water ? "out_of_water" : "still_in_water", method: exit.method, position: attempt.position,
    ...(problem ? { reason: problem.message } : {}) });
  return attempt;
}
async function digWaterExitStep(ctx, exit, cells) {
  const bot = ctx.bot;




  await surfaceForWaterExit(ctx, exit);
  for (const cell of cells) {
    const block = bot.blockAt(vec(cell));
    if (!block || block.name !== cell.name) throw new ActionProblem("The bank changed before I could break it.", { reason: "bank_changed", block: blockInfo(block) });
    let lowAir = false;
    const guard = setInterval(() => { const points = oxygenPoints(bot); if (points != null && points < WATER_EXIT_POLICY.min_dig_oxygen_points) { lowAir = true; bot.stopDigging?.(); } }, 100);
    let change;
    try { change = await digOne(ctx, exactBlock(cell, block.name), { approach: false, equip_best_tool: true }); }
    catch (error) { if (lowAir && !(error instanceof ActionInterrupted)) throw new ActionProblem("My air ran low while breaking the bank, so I stopped.", { reason: "low_air" }); throw error; }
    finally { clearInterval(guard); }
    if (!change.changed) throw new ActionProblem("The server didn't confirm that the bank block broke.", { reason: "dig_unconfirmed" });
  }
}


async function surfaceForWaterExit(ctx, exit) {
  const bot = ctx.bot, eyesWet = () => SWIMMABLE.test(bot.blockAt(bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0))?.name || "");


  const ready = () => { const air = oxygenPoints(bot); return !eyesWet() && (air == null || air >= WATER_EXIT_POLICY.min_dig_oxygen_points) && (!exit.wading || bot.entity.onGround === true); };
  ctx.check(); bot.setControlState("jump", !exit.wading);
  for (let waited = 0; waited < WATER_EXIT_POLICY.surface_wait_ms && !ready(); waited += 50) await ctx.sleep(50);
  if (!ready()) throw new ActionProblem("I couldn't keep my head above the water long enough to make a step out.", { reason: "head_under_water", oxygen: oxygenPoints(bot) });
}
async function placeWaterExitStep(ctx, exit) {
  await surfaceForWaterExit(ctx, exit);
  const placed = await placeOne(ctx, { position: { x: exit.place.x, y: exit.place.y, z: exit.place.z }, item: exit.place.item, properties: [], face: null, replace: false });
  if (!placed.changed && !placed.matches && !placed.already_matches) throw new ActionProblem("The step block didn't end up in the water.", { reason: "step_not_placed" });
}



async function clearSidewaysDoorway(ctx, step) {
  const lower = ctx.bot.blockAt(new Vec3(step.x, step.y, step.z));
  if (!/_door$/.test(lower?.name || "") || blockProps(lower).open !== true) return; // Already clear or removed meanwhile: replan.
  const parts = [lower, ctx.bot.blockAt(lower.position.offset(0, 1, 0))].filter(block => block?.name === lower.name);
  const aim = visiblePassageAim(ctx.bot, parts);
  if (!aim) throw new ActionProblem("A door turned sideways for its doorway blocks the gap on my route, and I can't reach it from here to swing it out of the way.", { door: { x: step.x, y: step.y, z: step.z, name: lower.name } });
  await ctx.call(() => ctx.bot.lookAt(aim.aim, true));
  ctx.bot.setControlState("sneak", false);
  const face = Object.values(FACES).find(v => (v.y === -1 ? 0 : v.y === 1 ? 1 : v.z === -1 ? 2 : v.z === 1 ? 3 : v.x === -1 ? 4 : 5) === aim.face);
  await ctx.call(() => ctx.bot.activateBlock(aim.block, face, aim.aim.minus(aim.block.position)));
  let clear = false;
  for (let i = 0; i < 8 && !clear; i++) { await ctx.sleep(75); clear = blockProps(ctx.bot.blockAt(lower.position)).open === false; }
  ctx.policy({ reason: "route_sideways_door_swung_aside", condition: { door: { x: step.x, y: step.y, z: step.z, name: lower.name, way_through: step.axis } }, after: { gap_clear: clear } });
  if (!clear) throw new ActionProblem("I clicked the sideways door blocking the gap on my route, but it still stands across the gap.", { door: { x: step.x, y: step.y, z: step.z, name: lower.name } });
}







function doorBetween(bot, door, bounds, startSide, destination, half, requested) {
  const axis = bounds.axis, dir = -startSide, last = Math.floor(destination[axis]);
  for (let at = door.position[axis] + dir; dir > 0 ? at <= last : at >= last; at += dir) {
    const cell = door.position.clone(); cell[axis] = at; cell.y = bounds.lower_y;
    const other = [0, 1].map(dy => bot.blockAt(cell.offset(0, dy, 0))).find(closedHandDoor);
    const panel = other && gateBoundsAlong(passageBounds(other), other, axis);
    if (panel?.axis !== axis) continue;
    if ((destination[axis] - panel.center) * dir <= 0 || at - dir === door.position[axis]) return null;

    const margin = half + .05;
    const lo =Math.max(dir > 0 ? bounds.high + margin : panel.high + margin, at - dir), hi = Math.min(dir > 0 ? panel.low - margin : bounds.low - margin, at - dir + 1);
    const room = Math.floor((hi - lo) / 2 * 1000) / 1000;
    const stop = { x: door.position.x + .5, y: bounds.lower_y, z: door.position.z + .5 }; stop[axis] = (lo + hi) / 2;
    if (room < .1 || !plainStand(bot, stop)) return null;
    return { door: { x: other.position.x, y: panel.lower_y, z: other.position.z, name: other.name }, stop, range: Math.min(room, requested) };
  }
  return null;
}





const REDSTONE_SWITCH = /(_button|_pressure_plate|^lever)$/;





function seenAsIs(ctx, block) {
  const known = ctx.blockOutput.block(blockInfo(block));
  if (["current_view", "interaction_confirmed"].includes(known?.knowledge?.kind) || known?.knowledge?.kind === "last_seen" && known.last_seen?.name === block.name) return true;
  const eye = ctx.bot.entity.position.offset(0, ctx.bot.entity.eyeHeight || 1.62, 0), toward = block.position.offset(.5, .5, .5).minus(eye), reach = toward.norm();
  if (reach > 6 || reach < 1e-6 || typeof ctx.bot.world?.raycast !== "function") return false;
  return !!blockVisibilityWorld(ctx.bot.world, block).raycast(eye, toward.normalize(), reach + .5)?.position?.equals(block.position);
}
function ironDoorDetails(ctx, door) {
  const lower = door.position.offset(0, blockProps(door).half === "upper" ? -1 : 0, 0), switches = [];
  for (let dx = -2; dx <= 2; dx++) for (let dy = -1; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++) {
    const block = ctx.bot.blockAt(lower.offset(dx, dy, dz));
    if (REDSTONE_SWITCH.test(block?.name || "") && seenAsIs(ctx, block)) switches.push(block);
  }
  switches.sort((a, b) => a.position.distanceTo(lower) - b.position.distanceTo(lower));
  return { position: xyz(lower), open: blockProps(door).open === true, switches_seen: switches.slice(0, 4).map(block => ({ name: block.name, position: xyz(block.position) })) };
}
function ironDoorSentence(ctx, door, inTheWay = false) {
  const { position, open, switches_seen } = ironDoorDetails(ctx, door), at = p => `${p.x}, ${p.y}, ${p.z}`;
  return `${inTheWay ? `The way there goes through the closed iron door at ${at(position)}.` : `The iron door at ${at(position)} is ${open ? "open" : "closed"}.`} Iron doors open only with redstone power, such as a button, lever or pressure plate, not by hand. `
    + (switches_seen.length ? `I can see ${switches_seen.map(s => `a ${s.name.replace(/_/g, " ")} at ${at(s.position)}`).join(", ")} near it; use with item null presses a button or flips a lever.`
      : "I can't see a button, lever or pressure plate near it from here.");
}


function ironDoorBetween(ctx, door, bounds, startSide, destination) {
  const axis = bounds.axis, dir = -startSide, last = Math.floor(destination[axis]);
  for (let at = door.position[axis] + dir; dir > 0 ? at <= last : at >= last; at += dir) {
    const cell = door.position.clone(); cell[axis] = at; cell.y = bounds.lower_y;
    const iron = [0, 1].map(dy => ctx.bot.blockAt(cell.offset(0, dy, 0))).find(block => block?.name === "iron_door" && blockProps(block).open === false);
    const facing = iron && blockProps(iron).facing;
    if (!iron || (["north", "south"].includes(facing) ? "z" : "x") !== axis || ![0, 1].some(dy => seenAsIs(ctx, ctx.bot.blockAt(cell.offset(0, dy, 0))))) continue;

    const panel = at + (["south", "east"].includes(facing) ? .09375 : .90625);
    return (destination[axis] - panel) * dir > 0 ? iron : null;
  }
  return null;
}

function plainStand(bot, point) {
  const cell = new Vec3(Math.floor(point.x), point.y, Math.floor(point.z)), floor = bot.blockAt(cell.offset(0, -1, 0));
  return floor?.boundingBox === "block" && floor.shapes?.length === 1 && floor.shapes[0].join() === "0,0,0,1,1,1"
    && [0, 1].every(dy => AIR.has(bot.blockAt(cell.offset(0, dy, 0))?.name));
}
async function crossRouteDoor(ctx, step) {
  const crossing = ctx.crossingDoor;
  ctx.crossingDoor = true;
  try { return await crossDoorOnce(ctx, step); } finally { ctx.crossingDoor = crossing; }
}
async function crossDoorOnce(ctx, step) {
  if (step.swing_aside) return clearSidewaysDoorway(ctx, step);
  const door = ctx.bot.blockAt(new Vec3(step.x, step.y, step.z));
  if (!closedHandDoor(door)) return; // Opened or removed meanwhile: replan.


  const bounds = gateBoundsAlong(passageBounds(door), door, step.axis), half = (ctx.bot.entity.width || .6) / 2;
  const side = Math.sign(ctx.bot.entity.position[step.axis] - (bounds?.center ?? step[step.axis] + .5)) || 1;



  const other = step.axis === "x" ? "z" : "x", center = { x: step.x + .5, z: step.z + .5 };
  const planned = (step.exits || []).toReversed().find(cell => {
    const along = (cell[step.axis] - center[step.axis]) * -side;

    const occupied = [0, 1].some(dy => /_(door|fence_gate)$/.test(ctx.bot.blockAt(new Vec3(Math.floor(cell.x), cell.y + dy, Math.floor(cell.z)))?.name || ""));
    return along >= 1 && along <= 2 && Math.abs(cell[other] - center[other]) < .5 && !occupied;
  });
  const exit = planned || { x: step.x + .5, y: step.y, z: step.z + .5 }; if (!planned) exit[step.axis] -= side;




  const start = xyz(ctx.bot.entity.position);
  if (bounds && !passageSide(ctx.bot.entity.position, bounds, half)) {
    const back = { x: step.x, y: step.y, z: step.z }; back[step.axis] += 2 * side;

    const clear = setInterval(() => { if (passageSide(ctx.bot.entity.position, bounds, half + .1)) try { ctx.bot.pathfinder.setGoal(null); } catch { /* the route ends anyway */ } }, 50);
    try { await walkRoute(ctx, new goals.GoalBlock(back.x, back.y, back.z), { dig: "none", search: { searchRadius: 6, thinkTimeout: 1500 } }); }


    catch (error) { if (!(error instanceof ActionProblem || error instanceof DoorOnRoute)) throw error; }
    finally { clearInterval(clear); }
    ctx.policy({ reason: "route_door_step_back", condition: { door: { x: step.x, y: step.y, z: step.z, axis: step.axis }, position: start },
      after: { target: back, position: xyz(ctx.bot.entity.position), side_known: !!passageSide(ctx.bot.entity.position, bounds, half) } });
  }
  const condition = { door: { x: step.x, y: step.y, z: step.z, name: door.name, axis: step.axis }, position: start, side, exit };
  let result;
  try {
    result = await handlers.passage(ctx, { target: { entity_id: null, position: { x: step.x, y: step.y, z: step.z }, expected_name: door.name, uuid: null },
      destination: exit, range: .4, close_after: MOVEMENT_POLICY.close_route_doors, timeout_ms: 20000 });
  } catch (error) {

    if (error instanceof ActionProblem) ctx.policy({ reason: "route_door_refused", condition, after: { status: error.status, message: error.message } });
    throw error;
  }
  const passage = result?.details?.passage;
  ctx.policy({ reason: "route_door_crossing", condition,
    after: { status: result?.status ?? null, opening: passage?.opening?.status ?? null, movement: passage?.movement?.status ?? null, closing: passage?.closing?.status ?? null } });
  if (passage?.movement?.status !== "completed")
    throw new ActionProblem("I couldn't get through a closed door on my route.", { door: { x: step.x, y: step.y, z: step.z, name: door.name }, passage });
}
async function walkRoute(ctx, goal, options) {
  const searchBefore = options?.search && ctx.bot.pathfinder ? Object.fromEntries(Object.keys(options.search).map(name => [name, ctx.bot.pathfinder[name]])) : null;
  try { return await walkRouteOnce(ctx, goal, options); }
  finally { if (options?.search && ctx.bot.pathfinder) Object.assign(ctx.bot.pathfinder, searchBefore || { searchRadius: -1, thinkTimeout: 5000 }); }
}
async function walkRouteOnce(ctx, goal, options) {
  const nav = navigation(ctx, options);
  const before = xyz(ctx.bot.entity.position);
  let lastPath = null, emptyPartialSeen = false, unrelatedGoalSeen = false, terminalSettled = false, resolveTerminal, rejectTerminal;
  const terminal = new Promise((resolve, reject) => { resolveTerminal = resolve; rejectTerminal = reject; });


  terminal.catch(() => {});
  const finish = error => { if (terminalSettled) return; terminalSettled = true; if (error) rejectTerminal(error); else resolveTerminal(); };
  const pathError = (name, message) => { const error = new Error(message); error.name = name; return error; };
  let doorStep = null, doorAhead = null;
  const releaseWalkingWithoutRoute = () => {
    if (!options?.complete_search || ctx.signal.aborted || terminalSettled || nav.goal !== goal) return;


    for (const key of ["forward", "back", "left", "right", "sprint"])
      if (ctx.bot.controlState?.[key]) ctx.bot.setControlState(key, false);
  };
  const onPath = path => {


    if (options?.complete_search && path.status !== "success") { path.path = []; releaseWalkingWithoutRoute(); }
    const at = path.path?.findIndex(node => node[CLOSED_DOOR_STEP]) ?? -1;

    doorStep = at >= 0 ? { ...path.path[at][CLOSED_DOOR_STEP],
      exits: path.path.slice(at, at + 3).map(node => ({ x: Math.floor(node.x) + .5, y: Math.floor(node.y + 1e-6), z: Math.floor(node.z) + .5 })) } : null;
    if (path.status === "partial" && path.path?.length === 0) emptyPartialSeen = true;
    lastPath = { status: path.status, path_length: path.path?.length ?? null, empty_partial_seen: emptyPartialSeen };
    if (["noPath", "timeout"].includes(path.status)) finish(pathError(path.status === "timeout" ? "Timeout" : "NoPath", "The path search ended without a route."));
  };
  const onReached = reached => { if (reached === goal) finish(); else unrelatedGoalSeen = true; };
  const onChanged = replacement => { if (replacement !== goal) finish(pathError("GoalChanged", "The movement goal changed before arrival.")); };
  const onStopped = () => finish(pathError("PathStopped", "The walking route stopped before arrival."));
  const onAbort = () => finish(new ActionInterrupted("The action was stopped."));


  const resets = {}, onReset = reason => { resets[reason] = (resets[reason] || 0) + 1; releaseWalkingWithoutRoute(); };
  const listeners = [["path_update", onPath], ["goal_reached", onReached], ["goal_updated", onChanged], ["path_stop", onStopped], ["path_reset", onReset]];
  for (const [event, listener] of listeners) ctx.bot.on(event, listener);
  ctx.signal.addEventListener("abort", onAbort, { once: true });
  const trail = [], stallMs = MOVEMENT_POLICY.stall_stop_seconds * 1000;
  let stalled = null;





  const digs = new Map();
  const stallTimer = setInterval(() => {
    const position = ctx.bot.entity?.position;
    if (!position) return;
    const now = Date.now(), dig = ctx.bot.targetDigBlock;
    for (const [key, started] of digs) if (ctx.bot.blockAt(started.position)?.name !== started.name) { digs.delete(key); trail.length = 0; }
    if (dig?.position) {
      const key = dig.position.toString();
      if (!digs.has(key)) digs.set(key, { at: now, position: dig.position.clone(), name: dig.name });
      let digMs = 0;
      try { digMs = ctx.bot.digTime?.(dig) ?? 0; } catch { /* unknown: the margin alone */ }
      if (!Number.isFinite(digMs)) digMs = 0;
      if (now - digs.get(key).at < digMs + MOVEMENT_POLICY.stall_dig_margin_ms) { trail.length = 0; return; }
    }
    trail.push({ at: now, position: position.clone() });
    while (trail.length && now - trail[0].at > stallMs) trail.shift();
    if (trail.length < 2 || now - trail[0].at < stallMs - 600) return;
    const start = trail[0].position, horizontal = Math.hypot(position.x - start.x, position.z - start.z);
    if (horizontal >= MOVEMENT_POLICY.stall_progress_blocks || Math.abs(position.y - start.y) >= MOVEMENT_POLICY.stall_progress_blocks) return;
    ctx.policy({ reason: "route_stalled", condition: { seconds: MOVEMENT_POLICY.stall_stop_seconds, horizontal_progress_blocks: +horizontal.toFixed(2),
      vertical_change_blocks: +(position.y - start.y).toFixed(2), navigation_resets: { ...resets } },
      before: { position: xyz(start) }, after: { position: xyz(position), route_stopped: true } });
    stalled = pathError("Stalled", "The route made no progress.");
    clearInterval(stallTimer);
    finish(stalled);

    try { ctx.bot.pathfinder.setGoal(null); } catch { /* the catch below reports the stall */ }
  }, 500);
  stallTimer.unref?.();

  const doorTimer = setInterval(() => {
    const position = ctx.bot.entity?.position;
    if (!doorStep || !position || terminalSettled) return;
    if (Math.hypot(position.x - (doorStep.x + .5), position.z - (doorStep.z + .5)) > MOVEMENT_POLICY.route_door_trigger_blocks || Math.abs(position.y - doorStep.y) > 1.5) return;
    doorAhead = new DoorOnRoute(doorStep);
    finish(doorAhead);
    try { ctx.bot.pathfinder.setGoal(null); } catch { /* the door crossing follows */ }
  }, 100);
  doorTimer.unref?.();
  try {
    await ctx.call(async () => {
      await nav.goto(goal);



      if (emptyPartialSeen || unrelatedGoalSeen) await terminal;
    });

    if (doorAhead) throw doorAhead;


    if (["noPath", "timeout"].includes(lastPath?.status)) { const error = new Error("The path search ended without a route."); error.name = lastPath.status === "timeout" ? "Timeout" : "NoPath"; throw error; }
  }
  catch (caught) {
    if (caught instanceof ActionInterrupted) throw caught;
    if (doorAhead) throw doorAhead;
    const error = stalled || caught;
    if (!["NoPath", "Timeout", "PathStopped", "GoalChanged", "Stalled"].includes(error.name)) throw error;


    if (options?.complete_search && ["NoPath", "Timeout"].includes(error.name)) { nav.setGoal(null); await ctx.sleep(0); }
    const source = goal.goal || goal;
    const target = source.entity ? { entity_id: source.entity.id, position: xyz(source.entity.position) } : source.pos ? { position: xyz(source.pos) } : { position: { x: source.x ?? null, y: source.y ?? null, z: source.z ?? null } };
    const moved = distance(before, ctx.bot.entity.position) > 0.2;
    throw new ActionProblem(error.name === "Stalled" ? `I was stuck for ${MOVEMENT_POLICY.stall_stop_seconds} seconds without getting closer on that route, so I stopped.`
      : error.name === "Timeout" ? "I couldn't find a walking route to that spot within this attempt." : "I couldn't find a walking route to that spot from here during this attempt.", { ...(Object.keys(resets).length ? { navigation_resets: { ...resets } } : {}), position: xyz(ctx.bot.entity.position), started_at: before, target, moved, path_result: lastPath, diagnostics: { name: error.name, message: error.message } }, moved ? "partial" : "failed");
  }
  finally { clearInterval(stallTimer); clearInterval(doorTimer); for (const [event, listener] of listeners) ctx.bot.removeListener(event, listener); ctx.signal.removeEventListener("abort", onAbort); }
}
function blockVisibilityWorld(world, target) {
  if (target.shapes?.length !== 0 || AIR.has(target.name)) return world;



  return { raycast: (from, direction, reach) => world.raycast(from, direction, reach, (candidate, iterator) => {
    const selected = candidate.position.equals(target.position) && candidate.name === target.name;
    const shapes = candidate.shapes?.length ? candidate.shapes : selected ? [[0, 0, 0, 1, 1, 1]] : [];
    const hit = iterator.intersect(shapes, candidate.position);
    if (!hit || from.distanceTo(hit.pos) > reach + 1e-6) return false;
    candidate.face = hit.face; candidate.intersect = hit.pos;
    return true;
  }) };
}
async function approachBlock(ctx, target, { digging = false, avoidTop = false } = {}) {

  const onTop = (node, block) => avoidTop && Math.floor(node.x) === block.position.x && Math.floor(node.z) === block.position.z && Math.floor(node.y) === block.position.y + 1;
  const standingOn = block => avoidTop && bodyOverlapsCells(ctx.bot, ctx.bot.entity.position.offset(0, -0.2, 0), [block.position]);
  const reachDistance = block => {
    const selected = digging ? selectVisibleDigAim(ctx.bot, block, { reach: 4.5 }) : null;
    return selected?.distance ?? distance(ctx.bot.entity.position.offset(0, ctx.bot.entity.eyeHeight || 1.62, 0), block.position.offset(0.5, 0.5, 0.5));
  };
  const aimAtNode = (block, node, dx = 0, dz = 0) => selectVisibleDigAim({ world: ctx.bot.world, entity: {
    position: new Vec3(node.x + 0.5 + dx, node.y, node.z + 0.5 + dz), eyeHeight: ctx.bot.entity.eyeHeight || 1.62,
  } }, block, { reach: 4.25 });
  const nominalAim = block => {
    const node = ctx.bot.entity.position.floored();
    return aimAtNode(block, node) || aimAtNode(block, node.offset(0, 1, 0));
  };
  const makeGoal = (block, sampleTolerance = false) => {
    const goal = new goals.GoalLookAtBlock(block.position, blockVisibilityWorld(ctx.bot.world, block), { reach: 4.25 });
    if (digging) goal.isEnd = node => {
      if (onTop(node, block) || !aimAtNode(block, node)) return false;



      if (sampleTolerance) for (const dx of [-0.35, 0, 0.35]) for (const dz of [-0.35, 0, 0.35]) {
        if ((dx || dz) && !aimAtNode(block, node, dx, dz)) return false;
      }
      return true;
    };
    return goal;
  };
  const block = blockAt(ctx, target);
  let approached = false, refined = false;
  if (distance(ctx.bot.entity.position.offset(0, ctx.bot.entity.eyeHeight || 1.62, 0), block.position.offset(0.5, 0.5, 0.5)) > 4.25 || ctx.bot.canSeeBlock?.(block) === false || standingOn(block)) {
    if (typeof ctx.bot.world?.raycast !== "function") throw new ActionProblem("I can't inspect a walking route to that block until the world around me is loaded.");
    await goto(ctx, makeGoal(block));
    approached = true;
  }
  let actual = blockAt(ctx, target);



  const waitingForAim = block => digging && !selectVisibleDigAim(ctx.bot, block, { reach: 4.5 }) && nominalAim(block);
  for (let i = 0; approached && i < 10 && ctx.bot.entity.onGround === false && !ctx.bot.entity.isInWater && !ctx.bot.entity.isInLava && (reachDistance(actual) > 4.5 || waitingForAim(actual)); i++) {
    await ctx.sleep(50);
    actual = blockAt(ctx, target);
  }



  if (approached && waitingForAim(actual)) {
    ctx.emit({ kind: "dig_approach_refinement", reason: "actual_endpoint_cannot_aim", position: xyz(ctx.bot.entity.position), target: blockInfo(actual), sampled_horizontal_tolerance: 0.35 });
    refined = true;
    await goto(ctx, makeGoal(actual, true));
    actual = blockAt(ctx, target);
  }
  if (reachDistance(actual) > 4.5) throw new ActionProblem("I couldn't get that block within reach during this attempt.", { position: xyz(ctx.bot.entity.position), target: blockInfo(actual) }, "partial");
  if (refined && !selectVisibleDigAim(ctx.bot, actual, { reach: 4.5 })) throw new ActionProblem("I got closer, but still couldn't find a clear digging angle during this attempt.", { position: xyz(ctx.bot.entity.position), target: blockInfo(actual), digging_view: diggingView(ctx.bot, actual) }, "partial");
  return actual;
}
async function approachEntity(ctx, target, range = 2.5) {
  const entity = entityAt(ctx, target);
  if (distance(ctx.bot.entity.position, entity.position) > range) await goto(ctx, new goals.GoalFollow(entity, range));
  const actual = entityAt(ctx, target);
  if (distance(ctx.bot.entity.position, actual.position) > range + 0.5) throw new ActionProblem("I couldn't get close enough to that target during this attempt.", { position: xyz(ctx.bot.entity.position), target: entityInfo(actual, ctx.bot) }, "partial");
  return actual;
}
async function faceTarget(ctx, target, offset = null) {
  let point = positionOf(ctx, target, true);
  if (offset) point = point.plus(vec(offset));
  await ctx.call(() => ctx.bot.lookAt(point, true));
  return point;
}







const AIM_SEND_WAIT_MS = 250;
async function aimSent(ctx) {
  const { bot } = ctx;
  if (bot.registry?.version?.[">="]?.("1.21") !== false || typeof bot.on !== "function") return;
  await ctx.call(() => new Promise(resolve => {
    const finish = () => { clearTimeout(timer); bot.removeListener("physicsTick", finish); resolve(); };
    const timer = setTimeout(finish, AIM_SEND_WAIT_MS);
    bot.on("physicsTick", finish);
  }));
}
function applyControls(ctx, controls) { ctx.check(); for (const name of CONTROL_NAMES) ctx.bot.setControlState(name, !!controls?.[name]); if (["forward", "back", "left", "right", "jump"].some(name => controls?.[name])) ctx.watchMovement(); ctx.check(); }
async function openTarget(ctx, target, method = "openContainer") {
  if ((ctx.bot.currentWindow || ctx.bot.inventory)?.selectedItem)
    throw new ActionProblem("An item is still held on my inventory cursor. I need safe return space before opening another container.", { reason: "cursor_occupied" });
  const object = target?.entity_id != null ? await approachEntity(ctx, target) : await approachBlock(ctx, target);

  if (typeof method === "function") method = method(object);
  if (typeof ctx.bot[method] !== "function") throw new ActionProblem("I don't know how to open that kind of workstation here.");
  return ctx.call(() => ctx.bot[method](object));
}
async function closeWindow(ctx, window) {
  if (ctx.bot.currentWindow === window) await ctx.call(() => window.close ? window.close() : ctx.bot.closeWindow(window));
}

const CURSOR_SETTLE = Object.freeze({ quiet_ms: 150, max_ms: 1500, sync_ms: 1000 });
function settledCursor(bot) {
  const events = ["window_items", "set_slot", "set_cursor_item", "set_player_inventory"], began = Date.now();
  let last = began;
  const touch = () => { last = Date.now(); };
  for (const name of events) bot._client?.on?.(name, touch);
  return new Promise(resolve => {
    const check = () => {
      const now = Date.now();
      if (now - last < CURSOR_SETTLE.quiet_ms && now - began < CURSOR_SETTLE.max_ms) { setTimeout(check, 25); return; }
      for (const name of events) bot._client?.removeListener?.(name, touch);
      resolve();
    };
    check();
  });
}
const serialTrades = trades => (trades || []).map((trade, index) => ({ index, input: itemInfo(trade.inputItem1), second_input: itemInfo(trade.inputItem2), output: itemInfo(trade.outputItem), price: trade.realPrice, disabled: trade.tradeDisabled, uses: trade.nbTradeUses, max_uses: trade.maximumNbTradeUses }));
function recipes(ctx, itemName, station) {
  const item = ctx.bot.registry.itemsByName[cleanName(itemName)];
  if (!item) throw new ActionProblem("I don't recognize that item.", { item: itemName });
  const table = station ? blockAt(ctx, exactBlock(station, "crafting_table")) : null;



  return { item, table, all: ctx.bot.recipesAll(item.id, null, true), available: ctx.bot.recipesFor(item.id, null, 1, table), with_table: ctx.bot.recipesFor(item.id, null, 1, true) };
}
function craftingContext(found) {
  const tableRequired = found.all.length > 0 && found.all.every(recipe => recipe.requiresTable);
  return { grid: found.table ? "crafting_table_3x3" : "personal_2x2", selected_station: xyz(found.table?.position), station_auto_selected: false, table_required: tableRequired, ingredients_sufficient_with_table: found.with_table.length > 0, known_recipe_count: found.all.length, available_recipe_count: found.available.length, unavailable_reason: found.available.length ? null : !found.all.length ? "unknown_recipe" : tableRequired && !found.table ? "requires_explicit_crafting_table_station" : "missing_ingredients" };
}
function recipeInfo(ctx, recipe, index) {
  const material = item => item && item.id !== -1 ? { name: ctx.bot.registry.items[item.id]?.name, count: item.count || 1, metadata: item.metadata ?? null } : null;
  return { index, result: material(recipe.result), requires_table: recipe.requiresTable, ingredients: recipe.ingredients?.map(material) ?? null, shape: recipe.inShape?.map(row => row.map(material)) ?? null };
}


async function knownCraftStations(ctx) {
  let snapshot;
  try { snapshot = await ctx.prepareBlockKnowledge(); }
  catch (error) { if (error?.details?.knowledge_unavailable) return null; throw error; }
  return craftStationsFrom(snapshot, { dimension: ctx.bot.game?.dimension, origin: xyz(ctx.bot.entity.position) });
}


function stationCell(bot) {
  const feet = bot.entity.position.floored();
  const around = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
  for (const dy of [0, 1, -1]) for (const [dx, dz] of around) {
    const cell = feet.offset(dx, dy, dz), block = bot.blockAt(cell);
    if (!block || !AIR.has(block.name) && !["short_grass", "grass", "tall_grass", "fern", "snow", "dead_bush"].includes(block.name)) continue;
    if (!hasFullCube(bot.blockAt(cell.offset(0, -1, 0))) || bodyOverlapsCells(bot, bot.entity.position, [cell], 0.05) || entitiesInCells(bot, [cell]).length) continue;
    return cell;
  }
  return null;
}





async function chooseStation(ctx, names, label) {
  const origin = ctx.bot.entity.position, radius = OWN_ITEM_POLICY.reuse_blocks;
  const known = ((await knownCraftStations(ctx)) || []).filter(station => names.includes(station.name))
    .map(station => ({ ...station, distance: distance(origin, vec(station.position).offset(0.5, 0, 0.5)) }))
    .filter(station => station.distance <= radius).sort((a, b) => a.distance - b.distance);
  for (const station of known) {
    if (ctx.bot.blockAt(vec(station.position))?.name !== station.name) continue;
    return { use: ctx.placedBy?.(station.position) === "self" ? "own" : "known", name: station.name, position: xyz(station.position), distance: +station.distance.toFixed(1) };
  }
  const carried = names.find(name => inventoryItems(ctx.bot).some(item => item.name === name));
  if (!carried) throw new ActionProblem(`That needs ${label}. I don't know of one within ${radius} blocks and I'm not carrying one.`,
    { reason: "no_station", station_names: names, searched_radius_blocks: radius, known_out_of_range: known.length });
  const cell = stationCell(ctx.bot);
  if (!cell) throw new ActionProblem(`I'm carrying ${label}, but there's no free spot beside me to put it down.`, { reason: "no_station_cell", station_names: names });
  const placed = await placeOne(ctx, { position: xyz(cell), item: carried, properties: null, face: null, replace: false, timeout_ms: null });
  if (!placed.changed && !placed.already_matches) throw new ActionProblem(`I couldn't put down the ${carried.replaceAll("_", " ")} I carry.`, { reason: "station_not_placed", placement: placed });
  return { use: "placed_carried", name: carried, position: xyz(cell), distance: +distance(origin, cell.offset(0.5, 0, 0.5)).toFixed(1) };
}






function trackedPlayer(bot, name) {
  const entity = bot.players?.[name]?.entity;
  return entity?.position && entity.isValid !== false && entity !== bot.entity ? entity : null;
}

const pursueRange = range => range > 1 + PLAYER_TRAVEL_POLICY.pursue_margin_blocks ? range - PLAYER_TRAVEL_POLICY.pursue_margin_blocks : range;
function nearXZ(x, z, range) {
  const goal = new goals.GoalNearXZ(x, z, range);

  goal.x = x - .5; goal.z = z - .5;
  return goal;
}





async function holdFollow(ctx, resolve, range, durationMs, { reachBy = null } = {}) {
  let nav = navigation(ctx), pathStatus = null, doorStep = null, doors = 0, crossing = false, released = 0, reachedAt = null;




  const release = () => {
    if (crossing || ctx.bot.pathfinder?.isMoving?.() !== false) return;
    const held = ["forward", "back", "left", "right", "sprint"].filter(key => ctx.bot.controlState?.[key]);
    if (!held.length) return;
    for (const key of held) ctx.bot.setControlState(key, false);
    released++;
  };
  ctx.bot.on("physicsTick", release);
  const onPath = path => {
    pathStatus = path.status;
    const at = path.path?.findIndex(node => node[CLOSED_DOOR_STEP]) ?? -1;
    doorStep = at >= 0 ? { ...path.path[at][CLOSED_DOOR_STEP],
      exits: path.path.slice(at, at + 3).map(node => ({ x: Math.floor(node.x) + .5, y: Math.floor(node.y + 1e-6), z: Math.floor(node.z) + .5 })) } : null;
  };
  ctx.bot.on("path_update", onPath);
  try {
    nav.setGoal(restOnLand(ctx.bot, followGoal(ctx.bot, resolve(), pursueRange(range))), true);
    let until = reachBy === null ? Date.now() + durationMs : null;
    while (until === null ? Date.now() < reachBy : Date.now() < until) {
      const target = resolve();
      const at = ctx.bot.entity.position;
      if (until === null && distance(at, target.position) <= range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks) {
        reachedAt = Date.now(); until = reachedAt + durationMs;
      }
      if (doorStep && doors < MOVEMENT_POLICY.route_door_limit && Math.abs(at.y - doorStep.y) <= 1.5
        && Math.hypot(at.x - (doorStep.x + .5), at.z - (doorStep.z + .5)) <= MOVEMENT_POLICY.route_door_trigger_blocks) {
        const step = doorStep; doors++;
        nav.setGoal(null);
        crossing = true;
        try { await crossRouteDoor(ctx, step); } finally { crossing = false; }
        doorStep = null;
        nav = navigation(ctx);
        nav.setGoal(restOnLand(ctx.bot, followGoal(ctx.bot, resolve(), pursueRange(range))), true);
        continue;
      }
      await ctx.sleep(Math.max(1, Math.min(200, (until ?? reachBy) - Date.now())));
    }
  } finally { ctx.bot.removeListener("path_update", onPath); ctx.bot.removeListener("physicsTick", release); }
  return { path_status: pathStatus, doors_crossed: doors, keys_released_without_route: released,
    ...(reachBy !== null ? { reached: reachedAt !== null } : {}) };
}






async function travelWalk(ctx, name, goal, deadline, handoff = true, target = null) {
  const bot = ctx.bot;
  let ended = null;
  const watch = setInterval(() => {
    if (ended) return;
    const entity = trackedPlayer(bot, name), feet = bot.entity?.position;
    if (handoff && !ctx.walkingRoute && entity && feet && Math.hypot(entity.position.x - feet.x, entity.position.z - feet.z) <= PLAYER_TRAVEL_POLICY.handoff_blocks) ended = "player_in_range";
    else if (ctx.playerTravelDied) ended = "died";
    else if (!entity && portalUseToFollow(bot, name)) ended = "player_used_portal";
    else if (pastDeadline(ctx, deadline)) ended = "deadline";
    if (ended) try { bot.pathfinder?.setGoal(null); } catch { /* the route reports the stop */ }
  }, 250);
  watch.unref?.();
  try { await goto(ctx, goal, target ? { route_target: routeTarget(target) } : undefined); return { outcome: ctx.playerTravelDied ? "died" : "reached" }; }
  catch (error) {
    if (!(error instanceof ActionProblem)) throw error;
    if (ctx.playerTravelDied) ended = "died";
    return { outcome: ended || error.details?.diagnostics?.name || "route_failed", message: ended ? null : error.message };
  }
  finally { clearInterval(watch); }
}

const pastDeadline = (ctx, deadline) => Date.now() >= deadline + (ctx.routeExtraMs || 0);
async function travelToPlayer(ctx, name, range, deadline) {
  const bot = ctx.bot, policy = PLAYER_TRAVEL_POLICY, began = Date.now(), start = bot.entity.position.clone();
  const attempts = [], kinds = new Set();
  let stagnant = 0, lastKnown = null, pursuitFailed = false, tighten = 0, reachedCell = null;
  const summary = () => ({ walked_blocks: +distance(start, bot.entity.position).toFixed(1), seconds: +((Date.now() - began) / 1000).toFixed(1),
    attempts: attempts.length, recent_attempts: attempts.slice(-6), known_by: [...kinds], last_known_location: lastKnown });
  const stop = (reason, message) => {
    ctx.policy({ policy_id: "action.player_travel", thresholds: policy, reason: "travel_stopped", condition: { player: name, stop_reason: reason },
      after: { position: xyz(bot.entity.position), ...summary() } });
    return new ActionProblem(message, { player: name, stop_reason: reason, position: xyz(bot.entity.position), travel: summary() },
      distance(start, bot.entity.position) > 1 ? "partial" : "failed");
  };
  const where = () => {
    const found = locatePlayer(bot, name);
    if (found.known_by !== "unknown") { kinds.add(found.known_by); lastKnown = playerLocationView(found, bot.entity.position); }
    return found;
  };






  const record = attempt => {
    attempts.push(attempt);
    if (attempt.moved_blocks >= 1) ctx.emit({ kind: "player_travel", player: name, ...attempt, progress: travelProgress(attempt) });
    else {
      ctx.policy({ policy_id: "action.player_travel", thresholds: policy, reason: "travel_attempt_without_movement", condition: { player: name }, after: attempt });
      ctx.status?.({ kind: "player_travel_status", player: name, progress: travelProgress(attempt) });
    }
  };
  const travelProgress = attempt => {
    const entity = trackedPlayer(bot, name), above = entity ? Math.floor(entity.position.y - bot.entity.position.y) : null;
    let without = 0;
    for (let i = attempts.length - 1; i >= 0 && !(attempts[i].gain_blocks >= policy.progress_blocks) && attempts[i].outcome !== "player_in_range"; i--) without++;
    const { walked_blocks, seconds } = summary();
    return { player: name, distance_left_blocks: attempt.distance_left ?? null, walked_blocks, seconds, attempts: attempts.length,
      last_attempt: attempt.outcome, attempts_without_getting_closer: without,
      ...(above > policy.below_player_blocks ? { player_above_blocks: above } : {}) };
  };
  const lastSeen = () => lastKnown?.horizontal_distance != null ? ` The last I knew, they were about ${Math.round(lastKnown.horizontal_distance)} blocks ${lastKnown.direction_from_you}.`
    : lastKnown?.direction_from_you ? ` The last I knew, they were somewhere ${lastKnown.direction_from_you}.` : "";


  const climbHint = () => {
    const entity = trackedPlayer(bot, name), above = entity ? Math.floor(entity.position.y - bot.entity.position.y) : null;
    return above > policy.below_player_blocks ? ` They are ${above} blocks above me; the surface action can take me up to the ground first.` : "";
  };
  for (;;) {
    ctx.check();
    if (ctx.playerTravelDied) throw stop("died", `I died on the way to ${name}.`);
    if (!bot.players?.[name]) throw stop("player_left", `${name} left the game.`);
    const found = where(), here = bot.entity.position.clone();
    if (found.known_by === "tracked" && distance(here, found.entity.position) <= range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks) return { summary };



    if (!playerIsHere(found) && portalUseToFollow(bot, name)) throw new PortalFollow(portalUseToFollow(bot, name));
    if (found.other_dimension)
      throw stop("other_dimension", `${name} is in ${dimensionWords(found.other_dimension)}, and I didn't see which portal they took.`);
    if (found.known_by === "unknown")
      throw stop("location_unknown", `I can't tell where ${name} is. They're beyond the distance where I can see players, I didn't see them leave, and the locator bar shows nothing for them (it exists from Minecraft 1.21.6, and it hides players who sneak, are invisible or wear a carved pumpkin or mob head, players in another dimension, and everyone when it is turned off).${lastSeen()}`);
    if (pastDeadline(ctx, deadline)) throw stop("deadline", `I ran out of time on the way to ${name}.${lastSeen()}${climbHint()}`);


    let aim;
    if (found.direction) {
      const o = found.origin, d = found.direction, along = (here.x - o.x) * d.x + (here.z - o.z) * d.z + policy.segment_blocks;
      aim = { x: o.x + d.x * along, z: o.z + d.z * along };
    } else aim = { x: found.point.x, z: found.point.z };
    const gap = Math.hypot(aim.x - here.x, aim.z - here.z);




    const walkedThere = reachedCell && reachedCell.x === Math.floor(aim.x) && reachedCell.z === Math.floor(aim.z);
    reachedCell = null;
    if (found.known_by !== "tracked" && !found.direction && (gap <= policy.segment_arrival_blocks || walkedThere))
      throw stop("not_found_at_location", found.known_by === "last_seen" ? `I went to where I last saw ${name}, but they aren't here, and I can't tell where they went.`
        : found.known_by === "host_game" ? `I reached the spot where ${name} is, but I can't see them here; a player in spectator mode can't be seen.`
        : `I reached where the locator bar puts ${name}, but I can't see them here.`);
    const gapNow = () => found.known_by === "tracked" ? Math.hypot(found.entity.position.x - bot.entity.position.x, found.entity.position.z - bot.entity.position.z)
      : Math.hypot(aim.x - bot.entity.position.x, aim.z - bot.entity.position.z);
    const gapBefore = found.known_by === "tracked" ? gapNow() : gap;
    if (!attempts.length) ctx.status?.({ kind: "player_travel_status", player: name,
      progress: travelProgress({ distance_left: found.known_by === "locator_bar_direction" ? null : Math.round(gapBefore), outcome: null }) });
    let gain = 0, outcome;
    if (found.known_by === "tracked" && found.horizontal_distance <= policy.handoff_blocks && !pursuitFailed) {




      const goalRange = Math.max(policy.pursue_min_range_blocks, pursueRange(range) - tighten * policy.pursue_tighten_blocks);
      const from = bot.entity.position.clone(), walk = await travelWalk(ctx, name, followGoal(bot, found.entity, goalRange), deadline, false);
      gain = gapBefore - gapNow(); outcome = walk.outcome; pursuitFailed = walk.outcome !== "reached";
      const moved = distance(from, bot.entity.position);
      record({ mode: "pursuit", known_by: found.known_by, goal_range: goalRange, outcome, moved_blocks: +moved.toFixed(1), gain_blocks: +gain.toFixed(1), distance_left: Math.round(gapNow()) });
      if (outcome === "reached" && moved < 1 && distance(bot.entity.position, found.entity.position) > range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks) {
        if (goalRange <= policy.pursue_min_range_blocks) return { summary };
        tighten++;
      }
    } else if (gap < 1) {

      pursuitFailed = false; outcome = "no_horizontal_gap";
      record({ mode: "segment", known_by: found.known_by, outcome, moved_blocks: 0, gain_blocks: 0 });
    } else {
      pursuitFailed = false;
      const closeBy = found.known_by === "tracked" && found.horizontal_distance <= policy.handoff_blocks;
      const step = Math.min(policy.segment_blocks, gap), ux = (aim.x - here.x) / gap, uz = (aim.z - here.z) / gap;
      for (const turn of [0, ...policy.detour_turns_degrees]) {
        const angle = turn * Math.PI / 180, vx = ux * Math.cos(angle) - uz * Math.sin(angle), vz = ux * Math.sin(angle) + uz * Math.cos(angle);
        const point = { x: here.x + vx * step, z: here.z + vz * step }, from = bot.entity.position.clone();
        const walk = await travelWalk(ctx, name, nearXZ(point.x, point.z, policy.segment_arrival_blocks), deadline, !closeBy, found.point ?? { x: aim.x, z: aim.z });
        gain = gapBefore - gapNow(); outcome = walk.outcome;
        record({ mode: "segment", known_by: found.known_by, heading: compassDirection(vx, vz), turn_degrees: turn,
          target: { x: Math.round(point.x), z: Math.round(point.z) }, outcome, moved_blocks: +distance(from, bot.entity.position).toFixed(1), gain_blocks: +gain.toFixed(1),
          distance_left: found.known_by === "locator_bar_direction" ? null : Math.round(gapNow()) });

        if (outcome === "reached" && turn === 0 && step === gap && !found.direction) reachedCell = { x: Math.floor(aim.x), z: Math.floor(aim.z) };
        if (["reached", "player_in_range", "deadline", "died"].includes(outcome) || gain >= policy.progress_blocks) break;
      }
    }
    if (outcome === "deadline" || outcome === "died" || outcome === "player_used_portal") continue;
    stagnant = gain >= policy.progress_blocks || outcome === "player_in_range" || (outcome === "reached" && attempts.at(-1).mode === "pursuit") ? 0 : stagnant + 1;
    if (stagnant >= policy.no_progress_segments)
      throw stop("no_progress", `I couldn't find a way to get closer to ${name}; the routes I tried didn't get me nearer.${lastSeen()}${climbHint()}`);
  }
}



function portalUseToFollow(bot, name) {
  const use = bot.companionPortals?.useFor(name, { pending: true, maxAgeMs: PORTAL_POLICY.follow_use_ms });
  return use?.portal_cell && use.portal_dimension === bot.game?.dimension?.replace(/^minecraft:/, "") ? use : null;
}
async function followPlayer(ctx, args) {
  const bot = ctx.bot, began = Date.now(), name = playerNamed(bot, args.player);
  if (bot.nemesis && bot.players?.[name]?.uuid?.toLowerCase() === bot.nemesis.opponent) {
    ctx.routeDefaults = { ...ctx.routeDefaults, may_break: [] };
  }
  if (!name || name === bot.username)
    throw new ActionProblem(name ? "That's my own name; I need another player to follow." : `${args.player} isn't online right now.`,
      { player: args.player, online_players: Object.keys(bot.players || {}).filter(other => other !== bot.username) });
  const deadline = began + actionTimeoutMs({ name: "follow", args }) - PLAYER_TRAVEL_POLICY.finish_reserve_ms;



  const died = () => { ctx.playerTravelDied = true; try { bot.pathfinder?.setGoal(null); } catch { /* the route reports the stop */ } };
  bot.on("death", died);
  const start = bot.entity.position.clone(), crossings = [];
  let held = 0, travel = null;
  const crossed = message => crossings.length ? `I followed ${name} through ${crossings.length === 1 ? `the ${portalWords(crossings[0].from.name)}` : `${crossings.length} portals`} into ${dimensionWords(crossings.at(-1).to.dimension)}. ${message}` : message;
  try {
    for (;;) {
      let holdStarted = null;
      try {
        travel = await travelToPlayer(ctx, name, args.range, deadline);
        const caughtUp = (Date.now() - began) / 1000;
        ctx.policy({ policy_id: "action.player_travel", thresholds: PLAYER_TRAVEL_POLICY, reason: "caught_up", condition: { player: name },
          after: { position: xyz(bot.entity.position), ...travel.summary() } });
        const resolve = () => {
          ctx.check();
          if (ctx.playerTravelDied) throw new ActionProblem(`I died while following ${name}.`, { player: name, position: xyz(bot.entity.position), travel: travel.summary() }, "partial");
          const entity = trackedPlayer(bot, name);
          if (!entity && portalUseToFollow(bot, name)) throw new PortalFollow(portalUseToFollow(bot, name));
          if (!entity) throw new ActionProblem(`I reached ${name}, but lost track of them while following.`, { player: name, position: xyz(bot.entity.position), travel: travel.summary() }, "partial");
          return entity;
        };
        holdStarted = Date.now();
        const hold = await holdFollow(ctx, resolve, args.range, Math.max(0, Math.min(args.duration_ms - held, deadline + (ctx.routeExtraMs || 0) - Date.now())));
        const separation = distance(bot.entity.position, resolve().position);
        const inRange = separation <= args.range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks;
        return result(inRange ? "completed" : "partial", crossed(inRange ? `I reached ${name} and stayed within the requested following distance.`
          : `I reached ${name}, but couldn't stay within the requested distance afterwards.`),
        { player: name, position: xyz(bot.entity.position), distance: separation, moved: distance(start, bot.entity.position) > 0.2,
          caught_up_after_seconds: +caughtUp.toFixed(1), travel: travel.summary(), path_status: hold.path_status,
          ...(crossings.length ? { portal_crossings: crossings } : {}),
          ...(hold.doors_crossed ? { doors_crossed: hold.doors_crossed } : {}), ...(hold.keys_released_without_route ? { keys_released_without_route: hold.keys_released_without_route } : {}) });
      } catch (error) {
        if (!(error instanceof PortalFollow)) {
          if (error instanceof ActionProblem && crossings.length) { error.message = crossed(error.message); error.details = { ...error.details, portal_crossings: crossings }; }
          throw error;
        }
        if (holdStarted !== null) held += Date.now() - holdStarted;

        let use = error.use;
        for (const until = Date.now() + PORTAL_POLICY.confirm_ms * 2; use?.pending && Date.now() < until;) { await ctx.sleep(100); use = portalUseToFollow(bot, name); }
        if (!use || use.pending) {
          if (!bot.players?.[name]) throw new ActionProblem(crossed(`${name} left the game.`), { player: name, stop_reason: "player_left", portal_crossings: crossings }, "partial");
          throw new ActionProblem(crossed(`I lost track of ${name}; I don't think they went through the portal after all.`), { player: name, stop_reason: "location_unknown", portal_crossings: crossings }, "partial");
        }
        if (crossings.length >= PORTAL_POLICY.follow_crossings)
          throw new ActionProblem(crossed(`${name} went through another portal, and I've already followed them through ${crossings.length}.`), { player: name, stop_reason: "portal_limit", portal_crossings: crossings }, "partial");
        if (pastDeadline(ctx, deadline)) throw new ActionProblem(crossed(`${name} went through a ${portalWords(use.portal)}, but I ran out of time to follow.`), { player: name, stop_reason: "deadline", portal: use }, "partial");
        ctx.emit({ kind: "follow_through_portal", player: name, portal: use.portal, portal_cell: use.portal_cell, likely_dimension: use.likely_dimension });
        crossings.push(await portalTravel.crossPortal(ctx, { name: use.portal, cell: use.portal_cell, dimension: use.portal_dimension }));
      }
    }
  } finally { bot.removeListener("death", died); }
}











async function walkRememberedRoute(ctx, plan, args, goal) {
  const policy = ROUTE_WALK_POLICY, began = Date.now();
  const inside = plan.points.findIndex(point => { try { return goal.isEnd(point); } catch { return false; } });
  const points = inside < 0 ? plan.points : plan.points.slice(0, Math.max(1, inside));
  const receipt = { name: plan.name, status: "walking", points: points.length, along_blocks: +plan.along_blocks.toFixed(1),
    join_blocks: +plan.join_blocks.toFixed(1), entry: points[0], exit: points.at(-1), legs: 0, retries: 0, reached_index: -1 };
  ctx.routeExtraMs = (ctx.routeExtraMs || 0) + (ctx.extendTimeout?.(Math.min(policy.max_extra_ms, (plan.along_blocks + plan.join_blocks) * policy.ms_per_block)) || 0);
  ctx.emit({ kind: "route_walk", phase: "started", route: plan.name, entry: points[0], exit: points.at(-1), points: points.length });

  ctx.routeWalks?.push(receipt);
  const near = point => new goals.GoalNear(point.x, point.y, point.z, policy.leg_arrival_blocks);
  const legOptions = { ...args, probe: false, search: { searchRadius: policy.leg_search_blocks, thinkTimeout: policy.leg_think_ms } };
  let index = -1;
  const walking = ctx.walkingRoute;
  ctx.walkingRoute = true;
  try {
    const joins = points.slice(0, policy.join_points);
    await goto(ctx, new goals.GoalCompositeAny(joins.map(near)), { ...args, probe: false });
    index = resumeIndex(points, ctx.bot.entity.position, 0, joins.length - 1);
    while (index < points.length - 1) {
      const aimed = legTarget(points, index);
      try {
        await goto(ctx, near(points[aimed]), legOptions);
        index = aimed;
        receipt.legs++;
      } catch (error) {
        if (!(error instanceof ActionProblem) || ++receipt.retries > policy.leg_retries) throw error;
        const resumed = resumeIndex(points, ctx.bot.entity.position, index, aimed);
        ctx.policy({ reason: "route_walk_leg_retry", condition: { route: plan.name, reached_index: index, aimed_index: aimed, message: error.message },
          after: { resume_index: resumed, retries: receipt.retries, position: xyz(ctx.bot.entity.position) } });
        index = resumed;
      }
    }
    receipt.status = "walked";
  } catch (error) {
    receipt.reached_index = index;
    if (!(error instanceof ActionProblem)) throw error;
    receipt.status = "left_route";
    receipt.left_because = error.message;
  } finally { ctx.walkingRoute = walking; }
  receipt.reached_index = index;
  receipt.seconds = +((Date.now() - began) / 1000).toFixed(1);
  ctx.emit({ kind: "route_walk", phase: receipt.status, route: plan.name, position: xyz(ctx.bot.entity.position), reached_index: index, points: points.length });
  return receipt;
}







async function rememberedRouteFirst(ctx, goal, options = {}) {
  if (!ctx.routes?.length || ctx.walkingRoute || ctx.crossingDoor || ctx.approachingPassage || ctx.leavingWater || ctx.bot.entity?.isInWater) return null;
  if (ROUTE_WALK_POLICY.without_actions.includes(ctx.action) || ROUTE_WALK_POLICY.without_origins.includes(ctx.origin)) return null;
  const target = options.route_target ?? routeTarget(goal);
  if (!target) return null;
  const left = new Set(ctx.routeWalks.filter(walk => walk.status !== "walked").map(walk => walk.name));
  const plan = planRouteWalk(ctx.routes.filter(route => !left.has(route.name)), { start: ctx.bot.entity.position, target });
  if (!plan) return null;

  const { dig, allow_place, max_drop, may_break, scaffold_items } = options;
  return walkRememberedRoute(ctx, plan, { dig, allow_place, max_drop, may_break, scaffold_items }, goal);
}
function routeSentence(walk) {
  if (!walk) return "";
  if (walk.status === "walked") return ` I walked the remembered route ${walk.name} (${walk.points} points, ${walk.seconds} s).`;
  if (walk.status === "walking") return walk.reached_index < 0 ? ` I was on my way to the remembered route ${walk.name}.`
    : ` I was walking the remembered route ${walk.name}, past point ${walk.reached_index + 1} of ${walk.points}.`;
  return ` I started along the remembered route ${walk.name} but left it at point ${walk.reached_index + 1} of ${walk.points}: ${walk.left_because}`;
}

const handlers = {
  async inspect(ctx, args) {
    const { bot } = ctx;
    switch (args.kind) {
      case "self": return done("I checked how I'm doing.", { position: xyz(bot.entity.position), dimension: bot.game?.dimension, health: bot.health, food: bot.food, oxygen_bar: { filled: oxygenPoints(bot), capacity: 20 }, experience: data(bot.experience), sleeping: bot.isSleeping, vehicle: entityInfo(bot.vehicle, bot) });
      case "entity": return done("I took a closer look at that target.", { entity: entityInfo(entityAt(ctx, args.target), bot) });
      case "block": {
        requireTarget(args.target);
        const snapshot = await ctx.prepareBlockKnowledge();
        const known = knowledgeBlock(snapshot, args.target.position, { dimension: bot.game?.dimension });
        if (!known) return result("unknown", "I haven't seen that block from here or confirmed its location before.", { target_position: args.target.position, knowledge_unconfirmed: true });
        if (args.target.expected_name && known.name !== cleanName(args.target.expected_name)) return result("partial", "The block I can see or last saw there does not match the requested kind.", { block: known, expected_name: args.target.expected_name });
        if (known.knowledge.kind === "last_seen") return done("This is what I last saw there; I can't confirm its current state from here.", { block: known, historical: true });
        const block = bot.blockAt(vec(known.position));

        if (!block || block.name !== known.name || known.state_id != null && block.stateId !== known.state_id)
          return result("unknown", "My view changed before I could check that block again.", { block: { ...known, knowledge: { ...known.knowledge, kind: "last_seen" } }, historical: true });
        return done("I checked the block in my current view.", { block: known, digging_view: diggingView(bot, block) });
      }
      case "inventory": return done("I checked what I'm carrying.", { items: inventoryItems(bot).map(itemInfo), slots: (bot.inventory.slots || []).map(itemInfo), held: itemInfo(bot.heldItem), selected_slot: bot.quickBarSlot });
      case "area": {
        const center = args.target?.position || xyz(bot.entity.position);
        const found = await handlers.find(ctx, { kind: "block", names: args.names || [], center, radius: args.radius || 8, limit: args.limit || 64 });
        const entities = Object.values(bot.entities || {}).filter(entity => entity !== bot.entity && entity.position && distance(entity.position, center) <= (args.radius || 8)).sort((a, b) => distance(a.position, center) - distance(b.position, center));
        return done("I checked directly seen and remembered blocks around that point.", { ...found.details, entities: entities.slice(0, args.limit || 64).map(entity => entityInfo(entity, bot, { raw: false })), entity_results_saturated: entities.length > (args.limit || 64), entity_source: "currently_tracked_entities" });
      }
      case "terrain": return inspectTerrain(ctx, args);
      case "container": {


        const window = await openTarget(ctx, args.target, args.target?.entity_id != null ? "openContainer" : "openBlock");
        return done("I looked inside that container.", { type: window.type, items: window.slots.slice(0, window.inventoryStart).map(itemInfo), inventory_start: window.inventoryStart });
      }
      case "recipes": {
        const found = recipes(ctx, args.item, args.station);
        const context = craftingContext(found);
        const message = context.unavailable_reason === "requires_explicit_crafting_table_station" ? `I know the recipe, but it needs a crafting table. This request checked my personal 2-by-2 grid; crafting it with no station uses the nearest crafting table I know within ${OWN_ITEM_POLICY.reuse_blocks} blocks, or puts down one I carry.` : "I checked all the recipes I know and the ones I can make in the selected crafting grid now.";


        const plan = craftPlan({ registry: bot.registry, inventory: inventoryItems(bot), item: found.item.name, count: args.limit ?? 1,
          selectedTable: xyz(found.table?.position), knownStations: await knownCraftStations(ctx), origin: xyz(bot.entity.position) });
        return done(`${message} ${planSentence(plan)}`, { item: found.item.name, all: found.all.map((r, i) => recipeInfo(ctx, r, i)), available: found.available.map((r, i) => recipeInfo(ctx, r, i)), crafting_context: context, plan });
      }
      case "trades": {
        const window = await openTarget(ctx, args.target, "openVillager");
        return done("I checked the villager's current offers.", { trades: serialTrades(window.trades) });
      }
      default: throw new ActionProblem("I need to know what to inspect.");
    }
  },
  async find(ctx, args) {
    const center = vec(args.center || ctx.bot.entity.position);
    const names = args.names.map(cleanName);
    if (args.kind === "entity") {
      const found = Object.values(ctx.bot.entities || {}).filter(entity => entity.position && entity.isValid !== false && entity !== ctx.bot.entity && entityNameMatches(entity, names, ctx.bot) && distance(entity.position, center) <= args.radius).sort((a, b) => distance(a.position, center) - distance(b.position, center));
      const entities = found.slice(0, args.limit).map(entity => entityInfo(entity, ctx.bot, { raw: false }));
      const miss = entities.length ? null : findMissHelp(ctx.bot, names, center, args.radius);
      return done(entities.length ? "I found matching targets nearby." : `I couldn't find a matching target in the loaded area.${miss.sentence ? ` ${miss.sentence}` : ""}`, { entities, only_loaded: true, center: xyz(center), radius: args.radius, limit: args.limit, saturated: found.length > args.limit, ...(miss ? miss.details : {}), coverage: { ...searchCoverage(ctx.bot, center, args.radius), scope: "currently_tracked_entities", ordering: "nearest_first", returned: entities.length } });
    }
    if (names.some(name => !ctx.bot.registry.blocksByName[name])) throw new ActionProblem("I don't recognize one of those block names.", { names });
    const snapshot = await ctx.prepareBlockKnowledge();
    const found = knowledgeBlocks(snapshot, { dimension: ctx.bot.game?.dimension, center, radius: args.radius, names, limit: args.limit + 1 });

    const blocks = found.slice(0, args.limit).map(block => {
      const water = waterAboveBlocks(ctx.bot, block.position);
      return water > 0 ? { ...block, water_above_blocks: water } : block;
    }), saturated = found.length > args.limit;
    return done(blocks.length ? "I found matching blocks in my current view or direct observations I remember." : "I haven't seen matching blocks in that area.", { blocks, only_loaded: false, center: xyz(center), radius: args.radius, limit: args.limit, saturated,
      coverage: { search_shape: "3d_sphere", scope: "current_view_and_verified_history", ordering: "current_view_first_then_distance", returned: blocks.length, more_matches_exist: saturated,
        visible_now: blocks.filter(block => block.knowledge.kind === "current_view").length, remembered: blocks.filter(block => block.knowledge.kind === "last_seen").length, unseen_area_unknown: true, terrain_map: false } });
  },
  async passage(ctx, args) {
    const initial = blockAt(ctx, args.target);
    let bounds = passageBounds(initial);
    if (initial?.name === "iron_door" && seenAsIs(ctx, initial)) throw new ActionProblem(`${ironDoorSentence(ctx, initial)} I haven't touched it.`, { iron_door: ironDoorDetails(ctx, initial) });
    if (!bounds) throw new ActionProblem("I need a door or fence gate that I can open by hand. Iron doors and trapdoors need a different interaction.");
    const half = (ctx.bot.entity.width || .6) / 2;
    const way = doorwayAxis(position => ctx.bot.blockAt(position), new Vec3(initial.position.x, bounds.lower_y, initial.position.z), bounds.height > 1.5 ? 2 : 1);


    if (way && way !== bounds.axis && initial.name.endsWith("_door")) {
      const step = { x: initial.position.x, y: bounds.lower_y, z: initial.position.z, axis: way };
      const blocking = blockProps(initial).open === true;
      if (blocking) await clearSidewaysDoorway(ctx, step);
      const moved = await handlers.move(ctx, { target: { position: args.destination, entity_id: null, expected_name: null, uuid: null },
        range: args.range, dig: "none", allow_place: false });
      return { ...moved, message: `That ${initial.name.replace(/_/g, " ")} is turned sideways for its doorway. ${blocking ? "Its panel stood across the gap, so I swung it aside" : "Its gap was already clear"}, and I walked through beside the panel. ${moved.message}`,
        details: { ...moved.details, sideways_door: { door: step, doorway_axis: way, door_axis: bounds.axis, swung_aside: blocking } } };
    }
    const facingAxis = bounds.axis;
    bounds = gateBoundsAlong(bounds, initial, way);
    const startSide = passageSide(ctx.bot.entity.position, bounds, half);
    const exit = startSide ? passageExit(args.destination, bounds, startSide, half, args.range) : null;
    const nearby = distance(args.destination, initial.position.offset(.5, bounds.lower_y - initial.position.y, .5)) <= 4;
    if (nearby && exit?.range == null && exit?.clearance > 0)
      throw new ActionProblem(`That exit is too close to the closed door for my body to clear it. On that side I need to stop at ${bounds.axis} ${+exit.nearest.toFixed(2)} or farther from the door. I haven't opened it.`);
    if (!nearby || exit?.range == null) {
      throw new ActionProblem("I need a nearby exit on the other side of this passage, with room for my body beyond the closed door. I haven't opened it.");
    }


    const iron = ironDoorBetween(ctx, initial, bounds, startSide, args.destination);
    if (iron) throw new ActionProblem(`${ironDoorSentence(ctx, iron)} It stands between this ${initial.name.replace(/_/g, " ")} and that exit, so I haven't opened this one; an exit before the iron door works.`,
      { iron_door: ironDoorDetails(ctx, iron) });


    const between = args.close_after ? doorBetween(ctx.bot, initial, bounds, startSide, args.destination, half, args.range) : null;
    if (between) {
      const first = await handlers.passage(ctx, { ...args, destination: between.stop, range: between.range });
      const receipt = first.details.passage;
      if (receipt?.opening?.status !== "open") return first;


      let onward;
      try { onward = await handlers.move(ctx, { target: { position: args.destination, entity_id: null, expected_name: null, uuid: null }, range: args.range, dig: "none", allow_place: false }); }
      catch (error) { if (!(error instanceof ActionProblem)) throw error; onward = result(error.status, error.message, error.details); }

      const second = ctx.passageReceipt !== receipt ? ctx.passageReceipt : null;
      ctx.passageReceipt = receipt;
      const closed = receipt.closing?.status === "closed";
      return result(closed && onward.status === "completed" ? "completed" : "partial", `${closed ? "Another closed door stood between that door and the exit, so I closed the first door behind me before going on."
        : "Another closed door stood between that door and the exit. I couldn't stop between them, so I went on and haven't confirmed closing the first door."} ${onward.message}`,
        { ...onward.details, door_between: { door: between.door, stop: between.stop, second_passage: second } });
    }
    const identity = { ...blockProps(initial) }; delete identity.open; delete identity.powered;
    const samePassage = (block, paired = false) => block?.name === initial.name && Object.entries(identity).every(([key, value]) => {
      if (paired && key === "half") return true;


      if (key === "facing" && block.name.endsWith("_fence_gate")) return passageBounds(block)?.axis === facingAxis;
      return blockProps(block)[key] === value;
    });
    const doorKey = `${initial.position.x},${bounds.lower_y},${initial.position.z}`;
    const partsOf = block => {
      const parts = [block];
      if (block.name.endsWith("_door")) {
        const paired = ctx.bot.blockAt(block.position.offset(0, blockProps(block).half === "upper" ? -1 : 1, 0));
        if (samePassage(paired, true)) parts.push(paired);
      }
      return parts;
    };
    const state = async (open, attempt, approach = false) => {


      let block = blockAt(ctx, args.target);
      if (!samePassage(block)) return { ...attempt, status: "not_attempted", reason: "passage_unconfirmed" };




      if (approach && !visiblePassageAim(ctx.bot, partsOf(block))) {
        const sealed = ctx.sealedDoors, approaching = ctx.approachingPassage;
        ctx.sealedDoors = new Set([...(sealed || []), doorKey]); ctx.approachingPassage = true;
        try { block = await approachBlock(ctx, args.target); }
        finally { ctx.sealedDoors = sealed; ctx.approachingPassage = approaching; }
      }
      if (!samePassage(block))
        return { ...attempt, status: "not_attempted", reason: "passage_unconfirmed" };
      const parts = partsOf(block);
      const aim = visiblePassageAim(ctx.bot, parts);
      if (!aim) return { ...attempt, status: "not_attempted", reason: "outside_reach_or_obstructed" };

      if (!open && passageBodyOverlaps(ctx.bot.entity.position, block.position, bounds, half, ctx.bot.entity.height || 1.8))
        return { ...attempt, status: "not_attempted", reason: "body_in_passage" };
      const before = ctx.blockOutput.project(blockInfo(block));
      await ctx.call(() => ctx.bot.lookAt(aim.aim, true));
      ctx.check(); block = blockAt(ctx, args.target);
      if (!samePassage(block))
        return { ...attempt, status: "not_attempted", reason: "passage_unconfirmed" };
      if (blockProps(block).open === open) return { ...attempt, status: open ? "open" : "closed", reason: "already_in_requested_state", interaction_sent: false };
      if (blockProps(block).open !== open) {
        if (open) {
          const opens = ctx.doorOpens ??= new Map();
          if ((opens.get(doorKey) || 0) >= MOVEMENT_POLICY.door_opens_per_action)
            return { ...attempt, status: "not_attempted", reason: "door_open_limit", opens_this_action: opens.get(doorKey) };
          opens.set(doorKey, (opens.get(doorKey) || 0) + 1);
        }
        ctx.bot.setControlState("sneak", false);
        const face = Object.values(FACES).find(v => (v.y === -1 ? 0 : v.y === 1 ? 1 : v.z === -1 ? 2 : v.z === 1 ? 3 : v.x === -1 ? 4 : 5) === aim.face);
        attempt.interaction_sent = true;
        attempt.status = "unconfirmed";
        await ctx.call(() => ctx.bot.activateBlock(aim.block, face, aim.aim.minus(aim.block.position)));
      }
      for (let i = 0; i < 8; i++) {
        ctx.check();
        const actual = blockAt(ctx, args.target);
        if (samePassage(actual) && blockProps(actual).open === open) {
          ctx.blockOutput.confirmBlock(blockInfo(actual), "passage_state_after_click");
          ctx.emit({ kind: "passage_state", open, block_before: before, block_after: blockInfo(actual) });
          return { ...attempt, status: open ? "open" : "closed", reason: "state_confirmed_after_click" };
        }
        await ctx.sleep(75);
      }
      return { ...attempt, status: "unconfirmed", reason: "state_change_not_confirmed" };
    };


    let seenIron = null;
    const lookPast = async () => {
      try { await ctx.prepareBlockKnowledge(); } catch (error) { if (error instanceof ActionInterrupted || ctx.signal.aborted) throw error; }
      seenIron = ironDoorBetween(ctx, initial, bounds, startSide, args.destination);
    };
    const crossed = await runPassage(ctx, args, {
      open: attempt => state(true, attempt, true),
      move: async () => {
        let moved;
        try { moved = await handlers.move(ctx, { target: { position: args.destination, entity_id: null, expected_name: null, uuid: null },
          range: exit.range, dig: "none", allow_place: false }); }
        catch (error) { if (error instanceof ActionProblem) await lookPast(); throw error; }



        const at = ctx.bot.entity.position;
        if (moved.status !== "completed" && passageSide(at, bounds, half) === -startSide
          && Math.hypot(at.x - args.destination.x, at.z - args.destination.z) <= exit.range + .3)
          return { ...moved, status: "completed", message: "I crossed to the other side of the passage.", crossing: "body_beyond_panel", move_status: moved.status };
        if (moved.status !== "completed") await lookPast();
        return moved;
      },
      close: attempt => state(false, attempt),
      stopMovement: () => ctx.bot.pathfinder?.setGoal(null),
    }, exit.range < args.range ? { arrival_range: { requested: args.range, used: exit.range, reason: "body_clearance" } } : {});
    return seenIron && crossed.details.passage.movement.status !== "completed" ? { ...crossed, message: `${crossed.message} ${ironDoorSentence(ctx, seenIron)} It stood between this door and that exit.`, details: { ...crossed.details, iron_door: ironDoorDetails(ctx, seenIron) } } : crossed;
  },
  async move(ctx, args) {
    requireTarget(args.target);
    if (args.target.entity_id == null && (args.target.expected_name != null || args.target.uuid != null)) throw new ActionProblem("Those coordinates describe where my feet would go. I need to check a named block separately, or walk toward an identified creature or player.", { reason: "point_has_entity_or_block_identity_constraint", coordinate_kind: "feet", target: args.target });
    const point = positionOf(ctx, args.target);
    const requiredSupport = args.stand_on ? blockAt(ctx, exactBlock(args.stand_on.position)) : null;
    const supportMaterial = args.stand_on && cleanName(args.stand_on.expected_name);
    const buildSupport = requiredSupport && AIR.has(requiredSupport.name) && args.allow_place
      && scaffoldChoice(ctx.bot, inventoryCounts(ctx.bot), {})?.names.includes(supportMaterial);
    if (requiredSupport && !buildSupport) blockAt(ctx, exactBlock(args.stand_on.position, supportMaterial));
    if (requiredSupport && !buildSupport && (requiredSupport.boundingBox !== "block" || !requiredSupport.shapes?.length || harmfulBlock(requiredSupport)))
      throw new ActionProblem("That requested support is not a solid, harmless block I can stand on.", { reason: "invalid_stand_on", stand_on: args.stand_on });
    const requestedFooting = requiredSupport && !buildSupport ? localFooting(ctx.bot, point) : null;
    const pointOnSupport = requestedFooting?.locally_clear_standing_position === true
      && Math.floor(point.x) === requiredSupport.position.x && Math.floor(point.z) === requiredSupport.position.z
      && ["x", "y", "z"].every(key => requestedFooting.support?.position?.[key] === requiredSupport.position[key]);
    const supportPoint = requiredSupport ? pointOnSupport ? point : new Vec3(requiredSupport.position.x + .5,
      requiredSupport.position.y + (buildSupport ? 1 : Math.max(...requiredSupport.shapes.map(shape => shape[4]))), requiredSupport.position.z + .5) : null;
    if (supportPoint && (args.range === 0 ? Math.floor(point.x) !== requiredSupport.position.x || Math.floor(point.z) !== requiredSupport.position.z
      || Math.abs(point.y - supportPoint.y) > POINT_ARRIVAL_POLICY.zero_range_vertical_tolerance_blocks
      : distance(supportPoint, point) > args.range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks))
      throw new ActionProblem("The block I was asked to stand on is outside the requested arrival range. I need a target and support that agree.",
        { reason: "stand_on_outside_range", stand_on: args.stand_on, target_position: xyz(point), requested_range: args.range });
    if (args.target.entity_id == null && args.range === 0) {
      const destination = ctx.bot.blockAt(point.floored());
      const probe = standingProbe(ctx.bot, point);
      if (hasFullCube(destination)) throw new ActionProblem(`That point is inside ${ctx.blockOutput.label(blockInfo(destination), "a block")}; I need a spot to stand above a surface.`, { target_position: xyz(point), blocking_block: blockInfo(destination), coordinate_kind: "feet", destination_probe: probe });


      if (Number.isInteger(point.y) && hasFullCube(ctx.bot.blockAt(vec(probe.head.position)))) {
        const name = ctx.blockOutput.label(probe.head, "a block");
        const support = ctx.blockOutput.current(probe.support) ? ` There is ${ctx.blockOutput.label(probe.support)} below that spot.` : "";
        throw new ActionProblem(`I can't stand there: my head would run into ${name}.${support}`, { target_position: xyz(point), blocking_block: probe.head, blocked_region: "head", coordinate_kind: "feet", destination_probe: probe });
      }
    }
    const trackedEntity = args.target.entity_id != null ? entityAt(ctx, args.target) : null;

    const aim = supportPoint ?? (trackedEntity || !(args.range > 0) ? point : standingTarget(ctx.bot, point, args.range, localFooting) || point);
    const goalY = trackedEntity && !requiredSupport ? point.y : standingNodeY(ctx.bot, aim, localFooting);
    const goal = requiredSupport ? new goals.GoalBlock(aim.x, goalY, aim.z)
      : trackedEntity ? followGoal(ctx.bot, trackedEntity, args.range) : args.range === 0 ? new goals.GoalBlock(point.x, goalY, point.z) : new goals.GoalNear(aim.x, goalY, aim.z, args.range);
    const pointArrival = !trackedEntity && args.range > 0 ? trackPointGoalArrival(ctx.bot, goal, aim, { footing: localFooting }) : null;
    const started = xyz(ctx.bot.entity.position);
    const pickup = watchTargetItemCollection(ctx.bot, trackedEntity, {
      isActive: () => !ctx.signal.aborted,
      onCollected: () => ctx.bot.pathfinder.setGoal(null),
    });
    const collectedResult = () => {
      ctx.check();
      return done("I picked up the item I was moving toward.", { ...pickup.receipt,
        coordinate_satisfied: null, position: xyz(ctx.bot.entity.position), started_at: started,
        requested_range: args.range });
    };
    try {
      try { await goto(ctx, goal, { ...args, ...(buildSupport ? { scaffold_items: [ctx.bot.registry.itemsByName[supportMaterial].id] } : {}), probe: explainsNoRoute(ctx, args) }); }
      catch (error) {
        ctx.check();
        if (pickup.receipt) return collectedResult();
        if (error instanceof ActionProblem && args.target.entity_id == null) error.details = { ...error.details, destination_probe: standingProbe(ctx.bot, point) };
        throw error;
      }
      if (pointArrival?.receipt) ctx.emit({ kind: "point_route_arrival", ...pointArrival.receipt });


      for (let i = 0; i < 10 && ctx.bot.entity.onGround === false && !ctx.bot.entity.isInWater && !ctx.bot.entity.isInLava; i++) await ctx.sleep(50);
      if (pickup.receipt) return collectedResult();

      const finalApproach = trackedEntity && !requiredSupport ? null : await refinePointArrival(ctx, aim,
        requiredSupport ? Math.min(.2, Math.max(0, args.range - distance(aim, point))) : args.range - distance(aim, point), { footing: localFooting });
      const current = positionOf(ctx, args.target), feet = ctx.bot.entity.position;
      const separation = distance(feet, current), horizontal = Math.hypot(feet.x - current.x, feet.z - current.z), vertical = feet.y - current.y;


      const floating = args.range > 0 && ctx.bot.entity.isInWater && vertical > 0 && vertical <= 1 && /water|seagrass|kelp/.test(ctx.bot.blockAt(current.floored())?.name || "");
      const arrival = pointArrivalEvidence(args.range, floating ? horizontal : separation);
      const coordinateReached = args.range === 0 ? ["x", "z"].every(key => Math.floor(feet[key]) === Math.floor(current[key])) && Math.abs(vertical) <= POINT_ARRIVAL_POLICY.zero_range_vertical_tolerance_blocks : (floating ? horizontal : separation) <= arrival.effective_arrival_threshold;
      const distanceArrived = coordinateReached && (floating || !finalApproach?.attempted || finalApproach.reason === "within_effective_range");
      const moved = distance(started, ctx.bot.entity.position) > 0.2;
      const footing = localFooting(ctx.bot, feet), onGround = ctx.bot.entity.onGround ?? null;
      const arrivalState = footing.medium === "lava" || ctx.bot.entity.isInLava ? "in_lava" : footing.medium === "water" || ctx.bot.entity.isInWater ? "in_water" : onGround === false ? "airborne" : footing.locally_clear_standing_position === true ? "standing" : "unknown";
      const supportVerified = !requiredSupport || onGround === true && footing.locally_clear_standing_position === true
        && Math.floor(feet.x) === requiredSupport.position.x && Math.floor(feet.z) === requiredSupport.position.z
        && ["x", "y", "z"].every(key => footing.support?.position?.[key] === requiredSupport.position[key])
        && footing.support?.name === cleanName(args.stand_on.expected_name);
      const arrived = distanceArrived && supportVerified;
      const ending = arrivalState === "in_water" ? " I'm still in water." : arrivalState === "in_lava" ? " I'm in lava." : arrivalState === "airborne" ? " I'm still in the air, so I haven't confirmed a landing." : arrivalState === "standing" ? ` I'm standing on ${ctx.blockOutput.label(footing.support, "a solid surface")}.` : " I haven't confirmed solid footing.";
      const completion = args.range === 0 ? "My feet reached the requested block and height." : arrival.nominal_range_satisfied ? "My feet are within the requested distance." : "My feet are within the allowed arrival tolerance, but outside the requested distance.";
      ctx.policy({ policy_id: "action.point_arrival", thresholds: POINT_ARRIVAL_POLICY, reason: "final_distance_check",
        before: { requested_range: args.range, coordinate_kind: "feet" },
        after: { ...arrival, distance_to_target: separation, vertical_offset: vertical, floating_over_water: floating, coordinate_satisfied: arrived } });
      return result(arrived ? "completed" : "partial", (arrived ? completion + (requiredSupport ? " I landed on the exact block I was asked to stand on." : "")
        : requiredSupport && !supportVerified ? "I haven't landed on the block I was asked to stand on; being nearby or at its height is not that arrival."
          : coordinateReached ? "I reached the allowed arrival distance briefly, but haven't confirmed that I can remain there after stopping." : moved ? "I moved toward that spot, but my feet haven't reached the allowed arrival distance or height." : "I tried to reach that spot, but didn't make progress during this attempt.") + ending,
      { position: xyz(feet), started_at: started, target_position: xyz(current), ...arrival, coordinate_kind: "feet", coordinate_satisfied: arrived,
        ...(requiredSupport ? { stand_on: { ...args.stand_on, verified: supportVerified } } : {}),
        distance_to_target: separation, horizontal_distance: horizontal, vertical_offset: vertical, arrival_state: arrivalState, on_ground: onGround, footing, moved, ...(aim !== point ? { standing_point: xyz(aim) } : {}), ...(finalApproach?.attempted ? { arrival_refinement: finalApproach } : {}) });
    } finally { pickup.dispose(); pointArrival?.dispose(); }
  },
  async move_xz(ctx, args) {
    const started = xyz(ctx.bot.entity.position);



    const shore = shoreFor(ctx.bot, args.x, args.z, args.range);
    if (shore) {
      ctx.emit({ kind: "destination_moved_to_land", target_xz: { x: args.x, z: args.z }, chosen_xz: { x: shore.x + 0.5, z: shore.z + 0.5 }, distance: shore.distance });
      args = { ...args, x: shore.x + 0.5, z: shore.z + 0.5, range: 0 };
    }
    const goal = args.range === 0 ? new goals.GoalXZ(args.x, args.z) : new goals.GoalNearXZ(args.x, args.z, args.range);

    const waterTarget = !!columnTop(ctx.bot, args.x, args.z)?.water;
    if (shore || waterTarget) endWhereResting(ctx.bot, goal, () => true);
    const nearestCenterDistance = Math.hypot(Math.floor(args.x) + 0.5 - args.x, Math.floor(args.z) + 0.5 - args.z);
    if (args.range > 0 && nearestCenterDistance <= args.range) {





      goal.x = args.x - 0.5;
      goal.z = args.z - 0.5;
    }
    const alreadyInRange = args.range > 0 && Math.hypot(started.x - args.x, started.z - args.z) <= args.range;
    try {
      if (!alreadyInRange) {
        await goto(ctx, goal, { ...args, probe: explainsNoRoute(ctx, args) });




        const feet = ctx.bot.entity.position, interiorRange = args.range - Math.SQRT1_2;

        if (!waterTarget && args.range > 0 && Math.hypot(feet.x - args.x, feet.z - args.z) > args.range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks && interiorRange >= nearestCenterDistance) {
          const closer = new goals.GoalNearXZ(args.x, args.z, interiorRange);
          closer.x = args.x - 0.5; closer.z = args.z - 0.5;
          ctx.emit({ kind: "arrival_refinement", target_xz: { x: args.x, z: args.z }, position: xyz(feet), requested_range: args.range });
          await goto(ctx, closer, args);
        }
      }
    }
    catch (error) {
      if (error instanceof ActionProblem) error.details = { ...error.details, coordinate_kind: "horizontal_xz", target_xz: { x: args.x, z: args.z }, requested_range: args.range, footing: localFooting(ctx.bot, ctx.bot.entity.position) };
      throw error;
    }
    for (let i = 0; i < 10 && ctx.bot.entity.onGround === false && !ctx.bot.entity.isInWater && !ctx.bot.entity.isInLava; i++) await ctx.sleep(50);



    const overWater = !ctx.bot.entity.isInWater && waterTarget;
    const finalApproach = overWater ? null : await refinePointArrival(ctx, new Vec3(args.x, ctx.bot.entity.position.y, args.z), args.range, { footing: localFooting });
    const feet = ctx.bot.entity.position, horizontal = Math.hypot(feet.x - args.x, feet.z - args.z);
    const arrival = pointArrivalEvidence(args.range, horizontal);
    const coordinateReached = args.range === 0 ? Math.floor(feet.x) === Math.floor(args.x) && Math.floor(feet.z) === Math.floor(args.z) : horizontal <= arrival.effective_arrival_threshold;
    const arrived = coordinateReached && (!finalApproach?.attempted || finalApproach.reason === "within_effective_range");
    const moved = distance(started, feet) > 0.2, footing = localFooting(ctx.bot, feet), onGround = ctx.bot.entity.onGround ?? null;
    const arrivalState = footing.medium === "lava" || ctx.bot.entity.isInLava ? "in_lava" : footing.medium === "water" || ctx.bot.entity.isInWater ? "in_water" : onGround === false ? "airborne" : footing.locally_clear_standing_position === true ? "standing" : "unknown";
    const ending = arrivalState === "in_water" ? " I'm still in water." : arrivalState === "in_lava" ? " I'm in lava." : arrivalState === "airborne" ? " I'm still in the air, so I haven't confirmed a landing." : arrivalState === "standing" ? ` I'm standing on ${ctx.blockOutput.label(footing.support, "a solid surface")}.` : " I haven't confirmed solid footing.";
    const completion = args.range === 0 ? "My feet reached the requested X/Z column." : arrival.nominal_range_satisfied ? "My feet are within the requested horizontal distance." : "My feet are within the allowed arrival tolerance, but outside the requested horizontal distance.";
    const progress = arrived ? completion : coordinateReached ? "I reached the allowed horizontal arrival distance briefly, but haven't confirmed that I can remain there after stopping." : moved ? "I moved toward that X/Z destination, but haven't reached its allowed horizontal range." : "I tried to reach that X/Z destination, but didn't make progress during this attempt.";
    ctx.policy({ policy_id: "action.point_arrival", thresholds: POINT_ARRIVAL_POLICY, reason: "final_distance_check",
      before: { requested_range: args.range, coordinate_kind: "horizontal_xz" },
      after: { ...arrival, horizontal_distance: horizontal, coordinate_satisfied: arrived } });
    const moved_to_land = shore ? { requested_xz: { x: shore.requested.x, z: shore.requested.z }, chosen_xz: { x: args.x, z: args.z }, distance: shore.distance } : null;
    const landSentence = shore ? `That spot is in water, so I went to the nearest dry ground, ${shore.distance} blocks from it. ` : "";
    return result(arrived ? "completed" : "partial", `${landSentence}${progress} My feet are at height ${feet.y.toFixed(2)}.${ending}`, { coordinate_kind: "horizontal_xz", target_xz: { x: args.x, z: args.z }, ...(moved_to_land ? { moved_to_land } : {}), ...arrival, coordinate_satisfied: arrived, horizontal_distance: horizontal, position: xyz(feet), started_at: started, vertical_change: feet.y - started.y, arrival_state: arrivalState, on_ground: onGround, footing, moved, ...(finalApproach?.attempted ? { arrival_refinement: finalApproach } : {}) });
  },
  async surface(ctx, args) {
    if (args.target != null || args.player != null) return surfaceToDestination(ctx, args);




    const bot = ctx.bot, start = bot.entity.position.clone(), feet = start.floored(), height = args.to_y ?? null;
    if (height == null && /nether/.test(bot.game?.dimension || "")) throw new ActionProblem("The Nether has a bedrock ceiling, not a surface to climb up to.", { reason: "no_surface_in_dimension" });
    const minY = bot.game?.minY ?? -64, topOf = columnTops(position => bot.blockAt(position), { minY, maxY: minY + (bot.game?.height ?? 384) - 1 });
    const target = height != null ? { height, kind: "height" } : surfaceTarget(topOf, feet);
    if (!target) throw new ActionProblem("The world above me isn't loaded yet.", { position: xyz(start), unloaded: true });
    if (target.kind === "surface") return done("I'm already up: only sky is above me, and the ground around me is no higher.", { position: xyz(start), target_height: target.height, kind: target.kind });
    if (target.kind === "height" && height <= feet.y) return done(`My feet are already at height ${feet.y}, not below ${height}.`, { position: xyz(start), target_height: height, kind: target.kind });
    const toHeight = target.kind === "height", goalName = toHeight ? `height ${target.height}` : `the ground at height ${target.height}`;
    const initial = scaffoldChoice(bot, inventoryCounts(bot), {});
    const goal = new GoalSurface(topOf, target.height, feet), attempts = [];


    const guard = baseGuard(bot, position => ctx.placedBy?.(position) ?? null, position => ctx.ownBuild?.(position) ?? false);
    const movements = routeMovements(ctx, routeOptions(ctx, { dig: "natural", allow_place: false }), guard);
    const pillar = new Set(), own = block => pillar.has(`${block.position.x},${block.position.y},${block.position.z}`);
    const occupiedSupport = block => entitiesInCells(bot, [block.position.offset(0, 1, 0)]).length > 0;
    const reserved = block => ctx.surfaceLanding?.equals(block.position) || ctx.surfaceKeeps?.has(block.position.toString());
    const rules = { breakKind: block => occupiedSupport(block) ? "occupied" : own(block) || reserved(block) ? "keep" : movements.breakKind(block), canFall: block => movements.gravityBlocks.has(block.type) };


    const reached = () => {
      if (bot.entity.onGround === false || bot.entity.isInWater || bot.entity.isInLava) return false;
      const now = bot.entity.position.floored();
      if (now.y < target.height) return false;
      if (toHeight) return true;
      const top = columnTops(position => bot.blockAt(position), { minY, maxY: minY + (bot.game?.height ?? 384) - 1 })(now.x, now.z);
      return top === null || (top !== undefined && top < now.y);
    };
    const landed = async () => { for (let i = 0; i < 10 && bot.entity.onGround === false && !bot.entity.isInWater && !bot.entity.isInLava; i++) await ctx.sleep(50); };







    let problem = null, climb = null;
    const shafts = [];
    const shaftRoute = () => {
      const scaffold = scaffoldChoice(bot, inventoryCounts(bot), {}), here = bot.entity.position.floored(), wall = scaffold ? null : stepWall(position => bot.blockAt(position), here);
      shafts.push(here);
      return { dig: "natural", allow_place: !!scaffold, scaffold_items: scaffold?.ids ?? null, step_cost: shaftCost(here, wall ?? here),
        break_cost: block => own(block) || reserved(block) || occupiedSupport(block) ? 100 : 0, search: { thinkTimeout: SURFACE_POLICY.shaft_think_ms, tickTimeout: SURFACE_POLICY.shaft_tick_ms } };
    };
    const route = async (phase, options) => {
      ctx.check();
      const from = bot.entity.position.clone();
      try { await goto(ctx, goal, options); problem = null; }
      catch (error) {
        if (!(error instanceof ActionProblem)) throw error;
        problem = error;
        if (options.complete_search) {


          bot.pathfinder.setGoal(null);
          await ctx.sleep(0);
        }
      }
      await landed();
      attempts.push({ phase, outcome: reached() ? "reached" : problem ? problem.details?.diagnostics?.name ?? "failed" : "short", from: xyz(from), to: xyz(bot.entity.position) });
    };



    if (!toHeight) await route("open", { dig: "none", allow_place: false, search: { thinkTimeout: SURFACE_POLICY.walk_think_ms } });

    const base = bot.entity.position.floored(), gathered = [];



    for (let round = 0, tries = 0; !reached() && round < SURFACE_POLICY.climb_rounds; round++) {
      const stacking = !climb || climb.outcome === "no_blocks", here = bot.entity.position.floored();



      if (round === 0 && toHeight && !ctx.surfaceLanding && stackableCount(bot) > 0 && stackableCount(bot) < target.height - here.y) {
        const radius = SURFACE_POLICY.wall_search_blocks;
        const options = { dig: "natural", allow_place: true, max_drop: 1, complete_search: true,
          liquid_cost: SURFACE_POLICY.gather_liquid_cost,
          step_cost: block => block?.position && (Math.abs(block.position.x - here.x) > radius
            || Math.abs(block.position.z - here.z) > radius || block.position.y < here.y - 1) ? 100 : 0,
          break_cost: block => own(block) || occupiedSupport(block) ? 100 : 0,
          search: { thinkTimeout: SURFACE_POLICY.walk_think_ms, tickTimeout: 40 } };
        await route("approach", options);
        if (reached()) break;
        if (!bot.entity.position.floored().equals(here)) continue;
      }



      const need = target.height - here.y - stackableCount(bot);
      if (stacking && need > 0) {
        const onGround = here.y === base.y && !pillar.has(`${here.x},${here.y - 1},${here.z}`);
        const got = await gatherBlocks(ctx, { need, climb: base, level: onGround ? base.y : here.y, rules, walk: onGround });
        gathered.push(got);
        attempts.push({ phase: "gather", outcome: got.broken > 0 ? "gathered" : "none", from: xyz(here), to: xyz(bot.entity.position), ...got });
        await landed();
        if (got.back === false) throw new ActionProblem("I gathered blocks, but couldn't safely return to where I started climbing.",
          { position: xyz(bot.entity.position), started_at: xyz(start), target_height: target.height, attempts }, "partial");
      }
      const scaffold = scaffoldChoice(bot, inventoryCounts(bot), {});
      if (scaffold && stacking) {
        const from = bot.entity.position.clone();
        climb = await pillarUp(ctx, { reached, scaffold, rules });
        for (const cell of climb.cells) pillar.add(`${cell.x},${cell.y},${cell.z}`);
        attempts.push({ phase: "pillar", outcome: climb.outcome, from: xyz(from), to: xyz(bot.entity.position), placed: climb.placed, dug: climb.dug });
        if (reached()) break;
        if (climb.outcome === "no_blocks" && climb.placed > 0) continue;
      }




      const before = bot.entity.position.y;
      await route("shaft", shaftRoute());
      if (problem?.details?.diagnostics?.name === "Stalled" && tries++ < SURFACE_POLICY.stall_retries) continue;
      if (bot.entity.position.y < before + 1) break;
    }
    await landed();

    let ledge = null;
    if (toHeight && reached() && !ctx.surfaceLanding) ledge = await stepOntoLedge(ctx, climb?.cells);
    const end = bot.entity.position, details = { position: xyz(end), started_at: xyz(start), target_height: target.height, kind: target.kind,
      climbed_blocks: +(end.y - start.y).toFixed(2), carried_blocks: initial ? initial.names : [], attempts, ...(ledge ? { ledge } : {}) };
    if (reached()) {
      const sky = goal.isEnd(end.floored()) ? ", with only sky above me" : "";
      const off = !ledge ? "" : ledge.stepped ? ` I stepped off my pillar onto ${ledge.ground} beside it.`
        : ledge.position ? " I'm on top of my own pillar, but couldn't step safely onto the ground beside it."
          : " I'm on top of my own pillar: there is no ground at this height right beside it.";
      return done(`I'm up at height ${Math.floor(end.y)}${sky}.${off}`, details);
    }




    const level = Math.max(feet.y, Math.floor(end.y + 0.01));
    const obstacle = climb?.obstacle ?? [end.floored(), ...shafts, feet].reduce((found, column) => found
      ?? shaftObstacle(position => bot.blockAt(position), new Vec3(column.x, Math.max(column.y, level), column.z), target.height, rules), null);

    const stopped = obstacle && obstacleSentence(obstacle, { where: "Straight up", label: obstacle.block ? ctx.blockOutput.label(blockInfo(obstacle.block), "a block") : null,
      protection: obstacle.reason === "protected" ? protectionReason(obstacle.block, movements.rules) : null });
    const left = scaffoldChoice(bot, inventoryCounts(bot), {}), short = Math.max(1, target.height - Math.floor(end.y));
    const took = gathered.reduce((sum, got) => sum + got.broken, 0);
    const nearby = !gathered.length ? "" : took ? ` I broke ${took} blocks of ground nearby for more, and found no more I could safely take within ${SURFACE_POLICY.gather_radius_blocks} blocks.`
      : ` I found no natural ground within ${SURFACE_POLICY.gather_radius_blocks} blocks that I could safely break for more.`;
    const blocks = !initial && !took ? `I carry no dirt, cobblestone or similar blocks to stand on, so I can only dig steps.${nearby}`
      : !left ? `I ran out of blocks to stand on: about ${short} more would get me there.${nearby}` : "";
    const climbed = details.climbed_blocks >= 1 ? `I climbed ${Math.floor(details.climbed_blocks)} blocks, to height ${Math.floor(end.y)}, but haven't reached ${goalName}.` : `I haven't found a way up to ${goalName}.`;
    const why = stopped || (climb?.outcome === "place_refused" ? "The blocks I tried to place under me weren't accepted." : climb?.outcome === "not_standing" ? "I'm not standing on a full block I can build up from." : blocks && left == null ? "" : problem?.details?.diagnostics?.name === "Timeout" ? "No way up was found within this attempt." : "No way up was found from here.");
    throw new ActionProblem([climbed, why, blocks].filter(Boolean).join(" ").trim(),
      { ...details, ...(obstacle ? { obstacle: { reason: obstacle.reason, y: obstacle.y, block: obstacle.block ? blockInfo(obstacle.block) : null } } : {}), route: problem?.details ?? null, ...(left ? {} : { blocks_short: short }) },
      details.climbed_blocks >= 1 ? "partial" : "failed");
  },
  async follow(ctx, args) {
    if ((args.target == null) === (args.player == null)) throw new ActionProblem("I need either one exact entity or one online player's name to follow.");
    ctx.routeDefaults = { max_drop: args.max_drop ?? null, may_break: args.may_break ?? null };
    if (args.player != null) return followPlayer(ctx, args);
    entityAt(ctx, args.target);
    const start = xyz(ctx.bot.entity.position);


    const limit = actionTimeoutMs({ name: "follow", args });
    const reachBy = Date.now() + Math.max(0, limit - args.duration_ms - ACTION_EXECUTION_POLICY.duration_grace_ms);


    await rememberedRouteFirst(ctx, new goals.GoalFollow(entityAt(ctx, args.target), args.range));
    const hold = await holdFollow(ctx, () => entityAt(ctx, args.target), args.range, args.duration_ms, { reachBy: reachBy + (ctx.routeExtraMs || 0) });
    const separation = distance(ctx.bot.entity.position, entityAt(ctx, args.target).position);
    const inRange = hold.reached && separation <= args.range + POINT_ARRIVAL_POLICY.positive_range_tolerance_blocks;
    return result(inRange ? "completed" : "partial", inRange ? "I stayed within the requested following distance."
      : !hold.reached ? "I couldn't get within the requested distance of it in time." : "I reached it, but couldn't stay within the requested distance afterwards.", { position: xyz(ctx.bot.entity.position), distance: separation, reached: hold.reached, moved: distance(start, ctx.bot.entity.position) > 0.2, path_status: hold.path_status, ...(hold.doors_crossed ? { doors_crossed: hold.doors_crossed } : {}), ...(hold.keys_released_without_route ? { keys_released_without_route: hold.keys_released_without_route } : {}) });
  },
  async flee(ctx, args) {


    const limit = actionTimeoutMs({ name: "flee", args });
    const outcome = await runFlee(ctx, args, fleeDependencies(ctx, Date.now() + limit - Math.min(FLEE_POLICY.finish_reserve_ms, limit * 0.2)));
    if (outcome.status === "failed") throw new ActionProblem(outcome.message, outcome.details, "failed");
    return outcome;
  },
  async look(ctx, args) {
    if (args.target) await faceTarget(ctx, args.target);
    else if (args.yaw != null && args.pitch != null) await ctx.call(() => ctx.bot.look(args.yaw, args.pitch, true));
    else throw new ActionProblem("I need a target or both viewing angles to know where to look.");
    return done("I'm looking in that direction.", { yaw: ctx.bot.entity.yaw, pitch: ctx.bot.entity.pitch });
  },
  async control(ctx, args) {
    if (wantsBreathEscape(ctx, args)) return breathEscape(ctx, args);
    if ([!!args.attack, !!args.dig, args.use_item].filter(Boolean).length > 1) throw new ActionProblem("I can move while using one hand action, but I can't attack, dig and use an item with the same hand at once.");
    if (args.attack) checkNemesisAttack(ctx, attackableEntityAt(ctx, args.attack));
    const beganPosition = xyz(ctx.bot.entity.position);
    if (args.look_at) await faceTarget(ctx, args.look_at);
    if (args.look_at && args.use_item) await aimSent(ctx);
    if (args.dig && args.look_at) throw new ActionProblem("Digging needs my aim on the block, so I need a single look target for that.");
    let digPromise = null, digFinished = false, digError = null, oldBlock = null, original = null, server = null;
    let strikes = 0, nextAttack = 0, broke = false, dug = null;
    try {
      if (args.dig) {
        oldBlock = blockAt(ctx, args.dig);
        const unsafe = underFeetProblem(ctx, oldBlock);
        if (unsafe) throw unsafe;
        if (!ctx.bot.canDigBlock(oldBlock)) throw new ActionProblem("That block isn't within digging reach from here.", { block: blockInfo(oldBlock), digging_view: diggingView(ctx.bot, oldBlock) });
        const selected = selectVisibleDigAim(ctx.bot, oldBlock);
        if (selected) ctx.emit({ kind: "digging_aim", target: blockInfo(oldBlock), selected_aim: digAimInfo(selected) });

        original = { name: oldBlock.name, stateId: oldBlock.stateId };
        server = watchServerBlockState(ctx.bot, oldBlock.position);


        const inside = oldBlock.position.equals(ctx.bot.entity.position.offset(0, ctx.bot.entity.eyeHeight || EYE_HEIGHT, 0).floored());
        digPromise = ctx.call(() => ctx.bot.dig(oldBlock, false, selected?.vector ?? (inside ? new Vec3(0, 1, 0) : "raycast"))).then(() => { digFinished = true; }, error => { digError = diggingProblem(ctx, oldBlock, error); });
      }
      applyControls(ctx, args.controls);
      if (args.use_item) { if (!ctx.bot.heldItem) throw new ActionProblem("My hand is empty."); ctx.check(); ctx.bot.activateItem(); }
      const until = Date.now() + args.duration_ms;
      while (Date.now() < until) {
        ctx.check();
        if (digError) throw digError;
        if (digPromise && !digFinished) { const unsafe = underFeetProblem(ctx, oldBlock); if (unsafe) throw unsafe; }

        if (digFinished && !dug && serverConfirmedChange(ctx.bot, server, oldBlock.position, original, DIG_CONFIRMATION)) dug = blockInfo(ctx.bot.blockAt(oldBlock.position));
        if (args.attack && Date.now() >= nextAttack) {
          const target = attackableEntityAt(ctx, args.attack);
          if (distance(ctx.bot.entity.position, target.position) <= 3.2) {
            await faceTarget(ctx, args.attack);
            ctx.check(); checkNemesisAttack(ctx, target); ctx.bot.attack(target); strikes++;
          }
          nextAttack = Date.now() + (args.attack_interval_ms || 650);
        }
        await ctx.sleep(Math.min(50, until - Date.now()));
      }
      if (digPromise && !digFinished) { ctx.bot.stopDigging(); await digPromise; }
      if (dug) broke = true;
      else if (digFinished) {
        broke = await awaitServerConfirmedChange(ctx, server, oldBlock.position, original, DIG_CONFIRMATION);
        if (broke) dug = blockInfo(ctx.bot.blockAt(oldBlock.position));
      }
    } finally { server?.close(); }
    const actual = dug || (args.dig ? blockInfo(ctx.bot.blockAt(vec(args.dig.position))) : null);
    if (broke) ctx.blockOutput.confirmBlock(actual, "block_change_after_control_dig");
    const endedPosition = xyz(ctx.bot.entity.position);
    const displacement = distance(beganPosition, endedPosition);
    const horizontal = Math.hypot(endedPosition.x - beganPosition.x, endedPosition.z - beganPosition.z);
    const ending = displacement < 0.02 ? "I ended up in the same place." : displacement <= 0.2 ? "I ended up almost where I started." : horizontal <= 0.2 ? "I ended in almost the same horizontal spot, with a different height." : `I ended up ${displacement.toFixed(2)} blocks from where I started.`;
    return result(args.dig && broke === null ? "unknown" : args.dig && !broke ? "partial" : "completed", `I finished the short controls.${args.dig && broke === null ? " The server didn't confirm that the block broke." : ""} ${ending}`, { began_position: beganPosition, position: endedPosition, moved: displacement > 0.2, net_displacement: displacement, horizontal_displacement: horizontal, attempted_strikes: strikes, block_changed: broke, block: actual });
  },
};




function wantsBreathEscape(ctx, args) {
  const entity = ctx.bot.entity;
  return ctx.origin === "self_preservation" && !args.controls?.sprint && !args.attack && !args.use_item
    && entity?.isInWater === true && entity.isInLava !== true;
}









async function breathEscape(ctx, args) {
  const bot = ctx.bot, policy = SELF_PRESERVATION_POLICY, startedAt = Date.now(), until = startedAt + args.duration_ms;
  const blockAt = cell => bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
  const began = xyz(bot.entity.position), oxygenBefore = oxygenPoints(bot);
  const tactic = args.dig?.expected_name === "water" ? "make_air_pocket" : args.dig ? "dig_up" : args.controls?.forward ? "swim_to_air" : "swim_up";
  let phase = null, airAt = null, dug = null, pocket = null, route = null, routeCell = null, routeAt = 0, bestSeconds = Infinity;
  let progressAt = Date.now(), progressFrom = bot.entity.position.clone();
  const hold = (controls = {}) => { for (const name of CONTROL_NAMES) bot.setControlState(name, !!controls[name]); };
  const enter = (next, extra = {}) => {
    if (phase === next) return;
    phase = next;
    ctx.emit({ kind: "breath_escape", phase: next, tactic, position: xyz(bot.entity.position), oxygen: oxygenPoints(bot), ...extra });
  };
  const receipt = (extra = {}) => ({ tactic, began_position: began, position: xyz(bot.entity.position),
    oxygen_before: oxygenBefore, oxygen_after: oxygenPoints(bot), seconds: +((Date.now() - startedAt) / 1000).toFixed(2),
    seconds_to_air: airAt ? +((airAt - startedAt) / 1000).toFixed(2) : null, route_goal: route?.goal ?? null,
    block_changed: args.dig ? !!dug : null, block: dug, ...(pocket ? { pocket } : {}), ...extra });
  ctx.watchMovement();
  if (tactic === "make_air_pocket") ({ block: dug, pocket } = await makeAirPocket(ctx, args.dig, { hold, enter, until }));
  else if (args.dig) dug = await breakToAir(ctx, args.dig, { hold, enter, until });
  while (Date.now() < until) {
    ctx.check();
    const feet = bot.entity.position;
    if (!eyesSubmerged(blockAt, feet)) {
      airAt ??= Date.now();
      enter("breathing");
      hold({ jump: bot.entity.isInWater });
      const oxygen = oxygenPoints(bot);
      if (oxygen === 20 || Date.now() - airAt >= policy.breath_hold_ms)
        return done(oxygen === 20 ? "My head is above water and my air is full again." : "My head is above water and I'm breathing again.", receipt());
      await ctx.sleep(50);
      continue;
    }
    const cell = feet.floored();


    if (!routeCell || !routeCell.equals(cell) || Date.now() - routeAt >= 500) {
      route = airRoute(blockAt, feet); routeCell = cell; routeAt = Date.now();
      if (route && route.seconds < bestSeconds - 0.05) { bestSeconds = route.seconds; progressAt = Date.now(); progressFrom = feet.clone(); }
    }
    if (feet.distanceTo(progressFrom) >= 0.25) { progressAt = Date.now(); progressFrom = feet.clone(); }
    if (!route) { enter("no_route"); hold({ jump: true }); progressAt = Date.now(); await ctx.sleep(50); continue; }
    if (Date.now() - progressAt >= policy.breath_stall_ms)
      return result("partial", "I couldn't get any closer to air this way; I'm still under water.", receipt({ reason: "no_progress" }));
    const here = route.route[0], next = route.route[1] ?? here;
    const dx = next.x + 0.5 - feet.x, dz = next.z + 0.5 - feet.z, off = Math.hypot(dx, dz);
    const sideways = next.y === here.y && next !== here;
    if (off > 0.15) await ctx.call(() => bot.look(Math.atan2(-dx, -dz), 0, true));
    hold({ forward: sideways || off > 0.2, jump: next.y >= here.y });
    enter(sideways ? "swimming" : next.y < here.y ? "sinking" : "rising", { next: { x: next.x, y: next.y, z: next.z }, goal: route.goal });
    await ctx.sleep(50);
  }
  return result("partial", route ? "I ran out of time before reaching air." : "I couldn't find a way to air nearby; I'm still under water.",
    receipt({ reason: route ? "time_limit" : "no_route" }));
}


async function breakToAir(ctx, target, { hold, enter, until }) {
  const bot = ctx.bot, cellAt = cell => bot.blockAt(new Vec3(cell.x, cell.y, cell.z));
  if (passable(blockAt(ctx, target))) return null;
  const estimate = carriedDigSeconds(bot);
  const plan = digOption(cellAt, bot.entity.position, { onGround: bot.entity.onGround === true, digSeconds: estimate });
  if (plan?.stand_y != null && ["x", "y", "z"].every(axis => plan.position[axis] === target.position[axis])) await sinkTo(ctx, plan.stand_y, { hold, enter, until });
  return digAbove(ctx, blockAt(ctx, target), { estimate, hold, enter });
}
async function sinkTo(ctx, standY, { hold, enter, until }) {
  const bot = ctx.bot;
  enter("sinking", { stand_y: standY });
  hold();
  const deadline = Math.min(until, Date.now() + 1000 + 1500 * Math.max(0, bot.entity.position.y - standY) / SELF_PRESERVATION_POLICY.sink_blocks_per_second);
  while (!bot.entity.onGround && Date.now() < deadline) await ctx.sleep(50);
}




async function makeAirPocket(ctx, target, { hold, enter, until }) {
  const bot = ctx.bot, cellAt = cell => bot.blockAt(new Vec3(cell.x, cell.y, cell.z)), position = vec(target.position);
  const eyeCell = () => Math.floor(bot.entity.position.y + EYE_HEIGHT);
  const plan = pocketOption(cellAt, bot.entity.position, { onGround: bot.entity.onGround === true, ...carriedPocket(bot) });
  if (!plan || !["x", "y", "z"].every(axis => plan.position[axis] === position[axis]))
    throw new ActionProblem("I can't make a pocket of air above me from here anymore.", { position: xyz(position), reason: "no_pocket" });
  let changed = false;
  if (plan.method === "bucket") {
    enter("rising", { pocket: xyz(position) });
    hold({ jump: true });
    while (eyeCell() < position.y && Date.now() < until) await ctx.sleep(50);
    if (eyeCell() !== position.y) throw new ActionProblem("I couldn't get my head up into the water I meant to scoop.", { position: xyz(position), reason: "out_of_reach" });
    await equip(ctx, { name: "bucket", slot: null });
    await ctx.call(() => bot.look(bot.entity.yaw, Math.PI / 2, true));
    const water = bot.blockAt(position), original = { name: water.name, stateId: water.stateId }, server = watchServerBlockState(bot, position);
    enter("scooping", { pocket: xyz(position) });
    try { ctx.check(); bot.activateItem(); changed = await awaitServerConfirmedChange(ctx, server, position, original, { polls: 20 }) === true; }
    finally { server.close(); }
    if (changed) ctx.blockOutput.confirmBlock(blockInfo(bot.blockAt(position)), "block_change_after_bucket_scoop");
  } else {
    await sinkTo(ctx, plan.stand_y, { hold, enter, until });
    if (bot.entity.position.y + 1.8 > position.y) throw new ActionProblem("I couldn't get low enough to put a block in the water above me.", { position: xyz(position), reason: "no_room" });
    await equip(ctx, { name: plan.material, slot: null });
    const cap = bot.blockAt(position.offset(0, 1, 0)), face = new Vec3(0, -1, 0);
    enter("placing", { pocket: xyz(position), item: plan.material });

    hold({ sneak: true });
    try { await ctx.call(() => typeof bot._genericPlace === "function" ? placeWithReceipt(bot, cap, face, { swingArm: "right", forceLook: true }, ctx.signal) : bot.placeBlock(cap, face)); }
    catch (error) { if (error instanceof ActionInterrupted) throw error; throw new ActionProblem("I couldn't put a block in the water above me.", { position: xyz(position), reason: "placement_refused", diagnostics: { message: error?.message ?? String(error) } }); }
    finally { hold(); }
    const placed = bot.blockAt(position);
    if (!placed || passable(placed)) throw new ActionProblem("The block I put in the water above me didn't stay.", { position: xyz(position), block: blockInfo(placed), reason: "placement_refused" });
    ctx.blockOutput.confirmBlock(blockInfo(placed), "block_change_after_placement");
    ctx.emit({ kind: "block_placed", position: xyz(position), changed: true, actual: blockInfo(placed) });
    changed = !!await digAbove(ctx, placed, { estimate: carriedDigSeconds(bot), hold, enter });
  }
  const after = bot.blockAt(position);
  if (!changed || !after || isWater(after) || !passable(after))
    throw new ActionProblem("I tried to make a pocket of air above me, but that cell didn't end up dry.", { position: xyz(position), block: blockInfo(after), method: plan.method, reason: "pocket_not_dry" });
  return { block: blockInfo(after), pocket: { method: plan.method, material: plan.material } };
}


async function digAbove(ctx, block, { estimate, hold, enter }) {
  const bot = ctx.bot;
  if (passable(block)) return null;
  if (!bot.canDigBlock(block)) throw new ActionProblem("The block above me is out of my reach from here.", { block: blockInfo(block), reason: "out_of_reach" });
  const best = estimate(block, { onGround: bot.entity.onGround === true });
  const tool = best?.tool && inventoryItems(bot).find(item => item.slot === best.tool.slot);
  if (tool && bot.heldItem?.type !== tool.type) await ctx.call(() => bot.equip(tool, "hand"));
  enter("digging", { block: xyz(block.position), tool: best?.tool?.name ?? null, estimated_seconds: best ? +best.seconds.toFixed(2) : null, on_ground: bot.entity.onGround === true });
  hold(bot.entity.onGround ? {} : { jump: true });
  const before = ctx.blockOutput.project(blockInfo(block)), original = { name: block.name, stateId: block.stateId };
  const selected = selectVisibleDigAim(bot, block);
  const server = watchServerBlockState(bot, block.position);
  let changed;
  try {
    try { await ctx.call(() => bot.dig(block, true, selected?.vector ?? "raycast")); }
    catch (error) { throw diggingProblem(ctx, block, error); }
    changed = await awaitServerConfirmedChange(ctx, server, block.position, original, DIG_CONFIRMATION);
  } finally { server.close(); }
  if (!changed) throw new ActionProblem("I tried to break the block above me, but the server didn't confirm that it broke.", { block: blockInfo(block), reason: "dig_unconfirmed" });
  const after = blockInfo(bot.blockAt(block.position));
  ctx.blockOutput.confirmBlock(after, "block_change_after_dig");
  ctx.emit({ kind: "block_broken", changed: true, before, after });
  ctx.ownBreak?.(block.position, original.name, "dig");
  return after;
}







function underFeetProblem(ctx, block) {
  const bot = ctx.bot, support = supportCell(bot.entity.position), p = block.position;
  if (p.x !== support.x || p.y !== support.y || p.z !== support.z) return null;
  const step = digDownStep(position => bot.blockAt(position), support, { minY: bot.game?.minY ?? -64, harmful: harmfulBlock, canFall: value => FALLING.test(value.name), breakKind: () => "natural" });
  if (!step.reason || ["bedrock", "no_floor", "not_diggable"].includes(step.reason)) return null;
  const sentence = digDownSentence(step, { label: step.block ? ctx.blockOutput.label(blockInfo(step.block), "a block") : null, safeFall: MOVEMENT_POLICY.safe_fall_blocks });
  return new ActionProblem(`I didn't break the block I'm standing on. ${sentence}`, { block: blockInfo(block), reason: "unsafe_under_feet",
    obstacle: { reason: step.reason, y: step.y, ...(step.depth ? { depth: step.depth } : {}), block: step.block ? blockInfo(step.block) : null } });
}
async function surfaceToDestination(ctx, args) {
  if (args.to_y != null) throw new ActionProblem("Choose a destination or a height for this climb, not both.");
  if (args.player != null && args.target != null) throw new ActionProblem("Choose a player name or an exact target for this climb, not both.");
  const bot = ctx.bot, started = bot.entity.position.clone(), attempts = [], counts = inventoryCounts(bot);
  const name = args.player?.trim(), named = name ? trackedPlayer(bot, name) : null;
  if (args.player != null && !named) throw new ActionProblem("I can't confirm that player's loaded standing surface. I need to get close enough to track them before climbing to them.",
    { player: args.player, reason: "destination_player_untracked" });
  const target = named ? { entity_id: named.id, position: null, expected_name: name, uuid: named.uuid ?? null } : args.target;
  const entity = target.entity_id != null ? entityAt(ctx, target) : null;
  const block = entity ? null : blockAt(ctx, target), reference = entity ? entity.position.clone()
    : new Vec3(block.position.x + .5, block.position.y + Math.max(0, ...(block.shapes || []).map(shape => shape[4])), block.position.z + .5);
  if (block && (!block.shapes?.length || harmfulBlock(block))) throw new ActionProblem("That destination is not a solid, harmless support block.");
  if (entity === bot.entity) throw new ActionProblem("I need another player or a support block as the climb destination.");
  const destinationFooting = localFooting(bot, reference), anchor = destinationFooting.support?.position;
  if (!anchor || destinationFooting.locally_clear_standing_position !== true && entity)
    throw new ActionProblem("I can't confirm a loaded, safe surface at that destination.", { target });
  if (block && !vec(anchor).equals(block.position)) throw new ActionProblem("I couldn't confirm the named block as the destination's support.");
  if (reference.y < started.y - 1) throw new ActionProblem("That destination is below me; this action climbs up. I need a move to go down.");
  const occupied = position => entitiesInCells(bot, [position.floored(), position.floored().offset(0, 1, 0)]).length > 0;
  const movements = routeMovements(ctx, routeOptions(ctx), baseGuard(bot, position => ctx.placedBy?.(position) ?? null, position => ctx.ownBuild?.(position) ?? false));
  const inUse = value => supportInUse(bot, value.position, { includeSelf: false, traceColumn: false });
  const rules = { breakKind: value => inUse(value) ? "occupied" : movements.breakKind(value), canFall: value => movements.gravityBlocks.has(value.type) };
  const clearable = value => !!value && !harmfulBlock(value) && (value.boundingBox === "empty" && !/^(water|lava|bubble_column)$/.test(value.name)
    || !breakObstacle(position => bot.blockAt(position), value, rules));
  const snapshot = surfaceLandings(position => bot.blockAt(position), reference, vec(anchor), {
    footing: position => localFooting(bot, position), occupied, prune: clearable, exact: !entity,
  });



  const ownSurface = ctx.placedBy?.(vec(anchor)) === "self";
  let landings = snapshot.landings.filter(cell => !entity || ownSurface || ctx.placedBy?.(cell.support.position) !== "self")
    .sort((a, b) => a.position.distanceTo(started) - b.position.distanceTo(started)), selected = landings[0], last = null;
  if (!selected) throw new ActionProblem("I found no unoccupied, safe landing on that surface.", { target, target_position: xyz(reference) });
  const id = position => `${position.x},${position.y},${position.z}`, surface = new Set(snapshot.surface.map(cell => id(cell.support.position)));
  const currentReference = () => {
    if (!entity) { blockAt(ctx, exactBlock(block.position, block.name)); return reference; }
    const current = entityAt(ctx, target).position, footing = localFooting(bot, current);
    if (footing.locally_clear_standing_position !== true || !surface.has(id(footing.support?.position ?? {}))
      || Math.abs(current.y - reference.y) > SURFACE_POLICY.destination_height_tolerance_blocks)
      throw new ActionProblem("That player is no longer standing on the surface this climb was aimed at.");
    return current;
  };
  const standingOn = landing => {
    const feet = bot.entity.position, footing = localFooting(bot, feet);
    return bot.entity.onGround === true && footing.locally_clear_standing_position === true
      && id(footing.support?.position ?? {}) === id(landing.support.position) && footing.support?.name === landing.support.name
      && Math.floor(feet.x) === landing.support.position.x && Math.floor(feet.z) === landing.support.position.z
      && Math.abs(feet.y - landing.position.y) <= SURFACE_GAP;
  };
  const verified = landing => {
    let current;
    try { current = currentReference(); }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; last = error; return false; }
    const feet = bot.entity.position;
    return standingOn(landing)
      && (!entity || feet.distanceTo(current) <= SURFACE_POLICY.destination_range_blocks
        && Math.abs(feet.y - current.y) <= SURFACE_POLICY.destination_height_tolerance_blocks);
  };
  const finish = success => result(success ? "completed" : distance(started, bot.entity.position) > .2 || !isDeepStrictEqual(counts, inventoryCounts(bot)) ? "partial" : "failed",
    success ? "I confirmed that I'm standing on the requested surface."
      : `I haven't landed on the requested surface.${last?.message ? ` ${last.message}` : ""}`,
    { position: xyz(bot.entity.position), started_at: xyz(started), attempts,
      destination: { requested: args.player != null ? { player: args.player } : target, target_position: xyz(reference), support: { position: xyz(selected.support.position), expected_name: selected.support.name }, verified: success } });
  const attempt = async (phase, run) => {
    ctx.check(); const from = xyz(bot.entity.position);
    try { const outcome = await run(); last = outcome.status === "completed" ? null : outcome; attempts.push({ phase, ...outcome, from }); }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; last = error; attempts.push({ phase, status: error.status || "failed", message: error.message, details: error.details, from }); }
    finally {
      bot.pathfinder?.setGoal(null); await ctx.sleep(0);
      for (let i = 0; i < 10 && bot.entity.onGround === false && !bot.entity.isInWater && !bot.entity.isInLava; i++) await ctx.sleep(50);
    }
  };
  if (landings.some(verified)) { selected = landings.find(verified); return finish(true); }


  const landingFloors = snapshot.surface.filter(cell => cell.level);
  const kept = new Set(landingFloors.map(cell => id(cell.support.position)));
  const options = { dig: "natural", allow_place: false, max_drop: 1, complete_search: true,
    liquid_cost: SURFACE_POLICY.gather_liquid_cost, break_cost: value => kept.has(id(value.position)) || inUse(value) ? 100 : 0,
    search: { thinkTimeout: SURFACE_POLICY.walk_think_ms, tickTimeout: 40 } };


  await attempt("walk", async () => { await goto(ctx, new goals.GoalCompositeAny(landings.map(cell =>
    new goals.GoalBlock(cell.position.x, standingNodeY(bot, cell.position, localFooting), cell.position.z))), { ...options, dig: "none" }); return done("I walked toward the requested surface."); });
  if (landings.some(verified)) { selected = landings.find(verified); return finish(true); }
  let now;
  try { now = currentReference(); }
  catch (error) { if (!(error instanceof ActionProblem)) throw error; last = error; return finish(false); }
  if (entity) landings = snapshot.surface.filter(cell => Math.abs(cell.position.y - now.y) <= SURFACE_POLICY.destination_height_tolerance_blocks
    && cell.position.distanceTo(now) <= SURFACE_POLICY.destination_range_blocks && !occupied(cell.position)
    && (ownSurface || ctx.placedBy?.(cell.support.position) !== "self"));
  if (!landings.length) { last = { message: "The player moved beyond the available landing cells." }; return finish(false); }
  selected = landings[0];
  const entryLandings = snapshot.surface.filter(cell => !occupied(cell.position)
    && (!entity || ownSurface || ctx.placedBy?.(cell.support.position) !== "self"));
  const entries = surfaceEntries(position => bot.blockAt(position), bot.entity.position, entryLandings, {
    footing: position => localFooting(bot, position), occupied, clearable: value => !kept.has(id(value.position)) && clearable(value),
  });
  let entry = null;
  for (const candidate of entries.slice(0, SURFACE_POLICY.destination_base_attempts)) {
    await attempt("approach", async () => { await goto(ctx, new goals.GoalBlock(candidate.position.x,
      standingNodeY(bot, candidate.position, localFooting), candidate.position.z), options); return done("I approached a climb with a landing beside it."); });
    const feet = bot.entity.position;
    if (bot.entity.onGround === true && Math.floor(feet.x) === Math.floor(candidate.position.x) && Math.floor(feet.z) === Math.floor(candidate.position.z)
      && Math.abs(feet.y - candidate.position.y) <= SURFACE_GAP) { entry = candidate; break; }
  }


  if (entry || Math.hypot(selected.position.x - bot.entity.position.x, selected.position.z - bot.entity.position.z) <= SURFACE_POLICY.wall_search_blocks) {
    const climbLanding = entry?.landing ?? selected;
    await attempt("climb", () => handlers.surface({ ...ctx, ...(entry ? { surfaceLanding: climbLanding.support.position,
      surfaceKeeps: new Set(landingFloors.map(cell => cell.support.position.toString())) } : {}) },
      { target: null, to_y: Math.ceil(climbLanding.position.y), timeout_ms: args.timeout_ms }));
  }



  await attempt("landing", () => handlers.move(ctx, { target: exactBlock(selected.position), range: .1,
    stand_on: { position: xyz(selected.support.position), expected_name: selected.support.name }, allow_place: true, max_drop: 1,
    may_break: null, timeout_ms: args.timeout_ms, complete_search: true,
    break_cost: value => kept.has(id(value.position)) || inUse(value) ? 100 : 0,
    search: { thinkTimeout: SURFACE_POLICY.shaft_think_ms, tickTimeout: 40 } }));



  if (entity && !verified(selected) && standingOn(selected)) await attempt("landing_alignment", async () => {
    const current = currentReference(), dx = current.x - selected.position.x, dz = current.z - selected.position.z;
    const span = Math.hypot(dx, dz), inset = Math.min(.2, span);
    const aim = selected.position.offset(span ? dx / span * inset : 0, 0, span ? dz / span * inset : 0);
    const alignment = await refinePointArrival(ctx, aim, .01, { footing: localFooting });
    return result(verified(selected) ? "completed" : "partial", "I checked my footing on the destination.", { alignment });
  });
  try { return finish(verified(selected)); }
  catch (error) { if (!(error instanceof ActionProblem)) throw error; last = error; return finish(false); }
}

async function digOne(ctx, target, { approach = true, equip_best_tool = true, avoidTop = false, preserveSupports = false, preserveOtherSupports = false } = {}) {
  let block = approach ? await approachBlock(ctx, target, { digging: true, avoidTop }) : blockAt(ctx, target);
  if (AIR.has(block.name)) return { changed: false, already_empty: true, position: xyz(block.position), block: blockInfo(block) };
  const unsafe = underFeetProblem(ctx, block);
  if (unsafe) throw unsafe;
  if (!block.diggable) throw new ActionProblem(`I can't break that ${ctx.blockOutput.label(blockInfo(block), "block")} with ordinary digging.`, { block: blockInfo(block), reason: "not_diggable" });
  if (!ctx.bot.canDigBlock(block)) throw new ActionProblem(`That ${ctx.blockOutput.label(blockInfo(block), "block")} is beyond digging reach from here.`, { block: blockInfo(block), reason: "out_of_reach", digging_view: diggingView(ctx.bot, block) });
  if (equip_best_tool) {
    const candidates = inventoryItems(ctx.bot).filter(item => !block.canHarvest || block.canHarvest(item.type));
    const tool = candidates.filter(item => Number.isFinite(block.digTime?.(item.type, false, false, false, item.enchants || [], ctx.bot.entity.effects || {}))).sort((a, b) => block.digTime(a.type, false, false, false, a.enchants || [], ctx.bot.entity.effects || {}) - block.digTime(b.type, false, false, false, b.enchants || [], ctx.bot.entity.effects || {}))[0];
    if (tool) await ctx.call(() => ctx.bot.equip(tool, "hand"));
  }
  block = blockAt(ctx, target);


  const support = preserveSupports ? supportInUse(ctx.bot, block.position)
    : preserveOtherSupports ? supportInUse(ctx.bot, block.position, { includeSelf: false, traceColumn: false }) : null;
  if (support) throw new ActionProblem(preserveSupports
    ? "I left that block in place because it supports me or another player."
    : "I left that block in place because another player is standing on it.",
    { reason: "support_in_use", block: blockInfo(block), supported_player: support });
  const finalUnsafe = underFeetProblem(ctx, block);
  if (finalUnsafe) throw finalUnsafe;

  const before = ctx.blockOutput.project(blockInfo(block)), original = { name: block.name, stateId: block.stateId };
  const selected = selectVisibleDigAim(ctx.bot, block);
  if (selected) ctx.emit({ kind: "digging_aim", target: before, selected_aim: digAimInfo(selected) });
  ctx.batchItems?.toolUse();




  const server = watchServerBlockState(ctx.bot, block.position);
  let changed;
  try {
    try { await ctx.call(() => ctx.bot.dig(block, false, selected?.vector ?? "raycast")); }
    catch (error) { throw diggingProblem(ctx, block, error); }
    changed = await awaitServerConfirmedChange(ctx, server, block.position, original, DIG_CONFIRMATION);
  } finally { server.close(); }
  const change = { changed, before, after: blockInfo(ctx.bot.blockAt(block.position)) };
  if (changed) ctx.blockOutput.confirmBlock(change.after, "block_change_after_dig");
  if (changed) ctx.emit({ kind: "block_broken", ...change });
  if (changed) ctx.ownBreak?.(block.position, original.name, "dig");
  return change;
}
handlers.dig = async (ctx, args) => {
  if (!args.targets.length) throw new ActionProblem("I need at least one exact block to break.");
  const changes = [];

  ctx.interruptNote = () => ({ sentence: `I had gone through ${changes.length} of the ${args.targets.length} listed blocks.`,
    details: { changes, remaining: args.targets.slice(changes.length) } });
  for (const target of args.targets) {
    try {
      const change = await digOne(ctx, target, args);
      changes.push(change);
      if (change.changed) ctx.progressed?.();
    }
    catch (error) {
      if (error instanceof ActionInterrupted) throw error;
      if (!changes.length) throw error;
      const lead = changes.some(change => change.changed) ? "I broke some of the blocks, but"
        : changes.some(change => !change.already_empty) ? "The server didn't confirm a break for the blocks I dug, and I" : "The first blocks were already clear, but I";
      return result("partial", `${lead} couldn't finish the rest. ${error instanceof ActionProblem ? error.message : "I couldn't finish the next digging step."}`, { changes, remaining: args.targets.slice(changes.length), stopped_because: error instanceof ActionProblem ? { message: error.message, ...error.details } : null, diagnostics: { message: error.message } });
    }
  }
  const confirmed = changes.every(change => change.changed || change.already_empty);
  return result(confirmed ? "completed" : "unknown", confirmed ? "I finished checking and digging the selected blocks."
    : "I dug at the selected blocks, but the server didn't confirm that every one broke.", { changes });
};







async function pillarUp(ctx, { reached, scaffold, rules }) {
  const bot = ctx.bot, up = new Vec3(0, 1, 0), cells = [];
  let dug = 0, refused = 0;
  const stop = (outcome, extra = {}) => ({ outcome, placed: cells.length, dug, cells, ...extra });
  ctx.watchMovement();
  try {
    for (;;) {
      ctx.check();
      if (reached()) return stop("reached");
      const p = bot.entity.position, feet = new Vec3(Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z));


      if (bot.entity.isInWater || bot.entity.isInLava || p.y - feet.y > 0.02 || bot.blockAt(feet.offset(0, -1, 0))?.boundingBox !== "block") return stop("not_standing");
      const step = climbStep(position => bot.blockAt(position), feet, rules);
      if (step.reason) return stop("obstacle", { obstacle: step });
      if (step.dig) {
        const change = await digOne(ctx, { entity_id: null, position: xyz(step.dig.position), expected_name: step.dig.name, uuid: null }, { approach: false, equip_best_tool: true });
        if (!change.changed) return stop("dig_unconfirmed");
        dug++; continue;
      }
      const item = inventoryItems(bot).find(entry => scaffold.ids.includes(entry.type));
      if (!item) return stop("no_blocks");


      if (Math.max(Math.abs(p.x - feet.x - 0.5), Math.abs(p.z - feet.z - 0.5)) > 0.2) {
        try { await handlers.move(ctx, { target: { entity_id: null, position: { x: feet.x + .5, y: feet.y, z: feet.z + .5 }, expected_name: null, uuid: null }, range: .15, dig: "none", allow_place: false }); }
        catch (error) { if (!(error instanceof ActionProblem)) throw error; }
        if (Math.floor(bot.entity.position.y + 0.01) !== feet.y) continue;
      }
      if (bot.heldItem?.type !== item.type) await ctx.call(() => bot.equip(item, "hand"));
      await ctx.call(() => bot.look(bot.entity.yaw, -Math.PI / 2, true));
      bot.setControlState("jump", true);


      let high = false;
      for (let i = 0; i * 25 < SURFACE_POLICY.pillar_jump_ms && !(high = bot.entity.position.y >= feet.y + 1); i++) await ctx.sleep(25);
      if (high) {
        const reference = bot.blockAt(feet.offset(0, -1, 0));
        try {
          await navigationInteractionEvidence(ctx, "placeBlock", [reference, up], () => ctx.call(() => typeof bot._genericPlace === "function"
            ? placeWithReceipt(bot, reference, up, { swingArm: "right" }, ctx.signal) : bot.placeBlock(reference, up)), blockInfo);
        } catch (error) { if (error instanceof ActionInterrupted) throw error; }
      }
      bot.setControlState("jump", false);

      const onNew = () => bot.entity.onGround !== false && bot.entity.position.y >= feet.y + 0.98;
      for (let i = 0; i * 25 < SURFACE_POLICY.pillar_land_ms && !onNew(); i++) await ctx.sleep(25);
      if (onNew() && bot.blockAt(feet)?.boundingBox === "block") { cells.push(xyz(feet)); refused = 0; }
      else if (++refused > SURFACE_POLICY.pillar_place_retries) return stop("place_refused");
    }
  } finally { bot.setControlState("jump", false); }
}




async function stepOntoLedge(ctx, pillar) {
  const bot = ctx.bot, feet = bot.entity.position.floored(), key = p => `${p.x},${p.y},${p.z}`;
  const mine = new Set((pillar || []).map(key)), own = position => mine.has(key(position)) || ctx.placedBy?.(position) === "self";
  if (!own(feet.offset(0, -1, 0))) return null;
  const ledge = ledgeBeside(position => bot.blockAt(position), feet, { own,
    occupied: position => entitiesInCells(bot, [position, position.offset(0, 1, 0)]).length > 0 });
  if (!ledge) return { stepped: false };
  try { await handlers.move(ctx, { target: { entity_id: null, position: { x: ledge.x + .5, y: ledge.y, z: ledge.z + .5 }, expected_name: null, uuid: null }, range: .4, dig: "none", allow_place: false, max_drop: 0 }); }
  catch (error) { if (!(error instanceof ActionProblem)) throw error; }
  const now = bot.entity.position.floored(), ground = bot.blockAt(ledge.offset(0, -1, 0));
  return { stepped: bot.entity.onGround !== false && now.x === ledge.x && now.z === ledge.z && now.y >= ledge.y, position: xyz(ledge), ground: ctx.blockOutput.label(blockInfo(ground), "the ground") };
}

function stackableCount(bot) {
  const choice = scaffoldChoice(bot, inventoryCounts(bot), {}), counts = inventoryCounts(bot);
  return choice ? choice.names.reduce((sum, name) => sum + (counts[name] || 0), 0) : 0;
}








async function gatherBlocks(ctx, { need, climb, level, rules, walk }) {
  const bot = ctx.bot, until = Date.now() + SURFACE_POLICY.gather_ms, key = p => `${p.x},${p.y},${p.z}`, skip = new Set();
  const stackable = () => stackableCount(bot);
  const goal = stackable() + need, got = { wanted: need, broken: 0, walks: 0, skipped: 0 };
  const harvest = block => !block.harvestTools || inventoryItems(bot).some(item => block.harvestTools[item.type]);



  const terrainRules = { ...rules, breakKind: block => ctx.placedBy?.(block.position) ? "protected" : rules.breakKind(block) };
  const dry = position => dryAround(position2 => bot.blockAt(position2), position);
  const safe = { dig: "none", allow_place: false, max_drop: 1, complete_search: true, liquid_cost: SURFACE_POLICY.gather_liquid_cost,
    step_cost: block => block?.position && (!dry(block.position) || Math.hypot(block.position.x - climb.x, block.position.z - climb.z) > SURFACE_POLICY.gather_radius_blocks)
      ? SURFACE_POLICY.gather_liquid_cost : 0 };
  const reach = position => bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0).distanceTo(position.offset(0.5, 0.5, 0.5)) <= SURFACE_POLICY.gather_reach_blocks;
  const go = async cell => {
    try { await goto(ctx, new goals.GoalBlock(cell.x, cell.y, cell.z), safe); }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; }
    return bot.entity.position.floored().equals(cell);
  };
  const people = () => Object.values(bot.players || {}).map(player => player.entity?.position).filter(Boolean).map(p => p.floored());
  while (stackable() < goal && Date.now() < until && got.skipped < SURFACE_POLICY.gather_skips) {
    ctx.check();
    const here = bot.entity.position.floored();
    const cells = gatherCells(position => bot.blockAt(position), climb, level, { radius: walk ? SURFACE_POLICY.gather_radius_blocks : 3, rules: terrainRules, harvest,
      keep: [here, ...people()] }).filter(cell => !skip.has(key(cell.position)));

    const visible = cell => {
      const block = bot.blockAt(cell.position);
      return reach(cell.position) && bot.canDigBlock(block)
        && (typeof bot.world?.raycast !== "function" || !!selectVisibleDigAim(bot, block));
    };
    const near = cells.filter(visible).sort((a, b) => a.floor - b.floor)[0];
    if (near) {
      const brokenAt = Date.now();
      let change;
      try { change = await digOne(ctx, { entity_id: null, position: xyz(near.position), expected_name: near.name, uuid: null }, { approach: false, equip_best_tool: true }); }
      catch (error) {
        if (!(error instanceof ActionProblem) || (!error.details?.digging_view && error.details?.reason !== "out_of_reach")) throw error;
        skip.add(key(near.position)); got.skipped++; continue;
      }
      if (!change.changed) throw new ActionProblem("The server didn't confirm that the block I dug for the climb broke.", { reason: "dig_unconfirmed", block: change.before, gathering: got }, got.broken ? "partial" : "unknown");
      got.broken++;
      await settleDrops(ctx, near.position, brokenAt, safe);
      continue;
    }
    if (!walk || !cells.length) break;
    const far = cells[0], stands = gatherStands(position => bot.blockAt(position), far.position, here,
      { avoid: position => far.position.equals(position) || (position.x === climb.x && position.z === climb.z) });
    let arrived = false;
    for (const stand of stands) {
      ctx.check();
      if (Date.now() >= until) break;
      if (!stand.equals(here) && await go(stand)) { arrived = true; break; }
    }
    if (!arrived) { skip.add(key(far.position)); got.skipped++; continue; }
    got.walks++;
  }
  got.carried = stackable();

  if (walk && !bot.entity.position.floored().equals(new Vec3(climb.x, level, climb.z))) got.back = await go(new Vec3(climb.x, level, climb.z));
  return got;
}



handlers.dig_down = async (ctx, args) => {
  const bot = ctx.bot, start = bot.entity.position.clone(), feetY = () => Math.floor(bot.entity.position.y + 0.01), changes = [];
  if (args.to_y >= feetY()) throw new ActionProblem(`My feet are at height ${feetY()}, not above ${args.to_y}.`, { position: xyz(start), target_height: args.to_y, reason: "not_below" });
  const placedBy = position => ctx.placedBy?.(position) ?? null;
  const rules = { minY: bot.game?.minY ?? -64, harmful: harmfulBlock, canFall: block => FALLING.test(block.name), breakKind: block => breakKind(block, { placedBy }) };
  const details = () => ({ position: xyz(bot.entity.position), started_at: xyz(start), target_height: args.to_y,
    descended_blocks: Math.floor(start.y + 0.01) - feetY(), blocks_dug: changes.filter(change => change.changed).length, changes });

  const stop = (sentence, obstacle) => {
    const now = { ...details(), obstacle }, went = now.descended_blocks >= 1;
    throw new ActionProblem(`${went ? `I dug down ${now.descended_blocks} blocks, to height ${feetY()}, but haven't reached height ${args.to_y}.` : `I haven't dug down toward height ${args.to_y}.`} ${sentence}`, now, went ? "partial" : "failed");
  };

  let centered = false;
  for (;;) {
    ctx.check();
    const support = supportCell(bot.entity.position);
    if (support.y + 1 <= args.to_y) return done(`I dug straight down ${details().descended_blocks} blocks, to height ${support.y + 1}.`, details());
    const threat = threatAwareness(bot).find(item => item.immediate);
    if (threat) stop(`A ${threat.name} is ${threat.distance} blocks away and in sight, so I stopped digging.`, { reason: "threat", entity_id: threat.entity_id, name: threat.name, distance: threat.distance });
    const step = digDownStep(position => bot.blockAt(position), support, rules);
    if (step.reason) {
      const label = step.block ? ctx.blockOutput.label(blockInfo(step.block), "a block") : null;
      stop(digDownSentence(step, { label, protection: step.reason === "protected" ? protectionReason(step.block, { placedBy }) : null, safeFall: MOVEMENT_POLICY.safe_fall_blocks }),
        { reason: step.reason, y: step.y, ...(step.depth ? { depth: step.depth } : {}), block: step.block ? blockInfo(step.block) : null });
    }
    const p = bot.entity.position;
    if (!centered && Math.max(Math.abs(p.x - support.x - 0.5), Math.abs(p.z - support.z - 0.5)) > 0.2) {
      await handlers.move(ctx, { target: { entity_id: null, position: { x: support.x + .5, y: p.y, z: support.z + .5 }, expected_name: null, uuid: null }, range: .15, dig: "none", allow_place: false });
      centered = true;
      continue;
    }
    const change = await digOne(ctx, { entity_id: null, position: xyz(support), expected_name: step.dig.name, uuid: null }, { approach: false, equip_best_tool: true });
    changes.push(change);
    if (!change.changed) stop("The server didn't confirm that the block under me broke.", { reason: "dig_unconfirmed", y: support.y });



    const landed = () => bot.entity.position.y < support.y + 0.5 && (bot.entity.onGround || bot.entity.isInWater);
    for (let i = 0; i * 50 < DIG_DOWN_POLICY.land_wait_ms && !landed(); i++) await ctx.sleep(50);
    if (!landed()) stop("I broke the block under me, but I didn't drop down.", { reason: "no_drop", y: support.y });
  }
};


function withinPickupReach(bot, entity) {
  const player = bot.entity.position, item = entity.position;
  return Math.abs(item.x - player.x) < 0.3 + 1 + 0.125 && Math.abs(item.z - player.z) < 0.3 + 1 + 0.125
    && item.y + 0.25 > player.y - 0.5 && item.y < player.y + 1.8 + 0.5;
}







async function settleDrops(ctx, position, brokenAt, route = undefined) {
  const { drop_spawn_grace_ms: grace, drop_pickup_wait_max_ms: wait, drop_search_radius_blocks: radius } = COLLECT_POLICY;
  const cell = new Vec3(position.x + 0.5, position.y + 0.5, position.z + 0.5);
  let deadline = Math.max(brokenAt + wait, Date.now() + grace), walked = null;
  for (;;) {
    const drops = Object.values(ctx.bot.entities || {}).filter(entity => isDroppedItemEntity(entity) && entity.isValid !== false
      && entity.position && cell.distanceTo(entity.position) <= radius);
    if (!drops.length && Date.now() >= brokenAt + grace) return { left: [], walked };
    const outside = drops.find(entity => !withinPickupReach(ctx.bot, entity));
    if (!walked && outside && Date.now() >= brokenAt + grace && Date.now() < deadline) {
      walked = { entity_id: outside.id, position: xyz(outside.position), arrived: true };
      try { await goto(ctx, new goals.GoalBlock(outside.position.x, outside.position.y, outside.position.z), route); }
      catch (error) { if (!(error instanceof ActionProblem)) throw error; walked.arrived = false; }
      deadline = Math.max(deadline, Date.now() + grace);
      continue;
    }
    if (Date.now() >= deadline) return { left: drops.map(entity => ({ entity_id: entity.id, dropped_item: droppedItemInfo(entity), position: xyz(entity.position) })), walked };
    await ctx.sleep(50);
  }
}
handlers.collect = async (ctx, args) => {
  const before = inventoryCounts(ctx.bot), center = xyz(args.center || ctx.bot.entity.position), visited = new Set(), broken = [], skipped = [], dropsLeft = [], supportsKept = [];





  ctx.ownBreak = (position, name, origin) => {
    if (!args.names.includes(name)) return;
    broken.push({ position: xyz(position), name, origin });
    ctx.progressed?.();
  };
  const onTheWay = () => broken.filter(entry => entry.origin === "navigation_interaction").length;
  const blocksLeft = () => Math.max(0, args.max_blocks - broken.length);


  const stillOnGround = () => {
    const seen = new Set();
    return dropsLeft.map(entry => ({ ...entry, drops: entry.drops.filter(drop => {
      const entity = ctx.bot.entities?.[drop.entity_id];
      if (!entity || entity.isValid === false || seen.has(drop.entity_id)) return false;
      seen.add(drop.entity_id); return true;
    }) })).filter(entry => entry.drops.length);
  };
  const receipt = extra => ({ blocks_broken: broken.length, ...(onTheWay() ? { broken_on_the_way: onTheWay() } : {}), inventory_changes: inventoryDelta(before, ctx.bot),
    ...(stillOnGround().length ? { drops_left_nearby: stillOnGround() } : {}),
    requested_blocks: args.max_blocks, center, radius: args.radius, skipped_candidates: skipped,
    ...(supportsKept.length ? { supports_kept: supportsKept } : {}),
    failed_candidate_limit: COLLECT_POLICY.max_failed_candidates, ...extra });
  if (!args.names.length) throw new ActionProblem("I need to know which kind of blocks to collect.");



  const pickedUp = () => {
    const gained = Object.entries(inventoryDelta(before, ctx.bot)).filter(([, count]) => count > 0);
    return gained.length ? ` and picked up ${gained.map(([name, count]) => `${count} ${name.replace(/_/g, " ")}`).join(", ")}` : "";
  };
  const tally = () => (broken.length > args.max_blocks ? `I broke ${broken.length} blocks, more than the ${args.max_blocks} I was asked for`
    : `I broke ${broken.length} of the ${args.max_blocks} blocks I was asked for`) + pickedUp();
  ctx.interruptNote = () => ({ sentence: !broken.length ? "I hadn't broken any of the blocks yet."
    : blocksLeft() ? `${tally()}; ${blocksLeft()} ${blocksLeft() === 1 ? "is" : "are"} left, and collecting again continues from here.` : `${tally()}.`,
    details: { blocks_broken: broken.length, ...(onTheWay() ? { broken_on_the_way: onTheWay() } : {}), requested_blocks: args.max_blocks, blocks_left: blocksLeft(),
      inventory_changes: inventoryDelta(before, ctx.bot), ...(stillOnGround().length ? { drops_left_nearby: stillOnGround() } : {}) } });



  let lookedAround = 0, lookedSinceProgress = false;
  while (broken.length < args.max_blocks && skipped.length < COLLECT_POLICY.max_failed_candidates) {
    ctx.check();
    const found = await handlers.find(ctx, { kind: "block", names: args.names, center, radius: args.radius, limit: 128 });
    const block = found.details.blocks.find(entry => {
      const key = JSON.stringify(entry.position);
      if (visited.has(key)) return false;
      const support = supportInUse(ctx.bot, entry.position);
      if (!support) return true;
      visited.add(key); supportsKept.push({ position: entry.position, ...support }); return false;
    });
    if (!block && !lookedSinceProgress) {
      lookedSinceProgress = true; lookedAround++;
      await lookAround(ctx);
      continue;
    }
    if (!block) break;
    visited.add(JSON.stringify(block.position));
    let change;
    try {
      const liveBlock = blockAt(ctx, exactBlock(block.position, block.name));
      if (liveBlock.canHarvest && !liveBlock.canHarvest(null) && !inventoryItems(ctx.bot).some(item => liveBlock.canHarvest(item.type)))
        throw new ActionProblem("I need a suitable harvest tool before I can collect that block's drops.", { block: blockInfo(liveBlock), reason: "harvest_tool_unavailable" });
      change = await digOne(ctx, exactBlock(block.position, block.name), { avoidTop: true, preserveSupports: true });
    } catch (error) {


      ctx.check();
      if (error instanceof ActionInterrupted) throw error;
      if (!(error instanceof ActionProblem)) {
        const partialProgress = broken.length > 0 || skipped.some(candidate => candidate.status === "partial") || ctx.progress.length > 0;
        return result(partialProgress ? "partial" : "failed", "I couldn't finish the next collection step. I stopped without trying another block.",
          receipt({ stopped_because: "unexpected_candidate_error", failed_candidate: { position: xyz(block.position), expected_name: block.name },
            diagnostics: { name: error.name, message: error.message }, progress: ctx.progress }));
      }
      skipped.push({ position: xyz(block.position), expected_name: block.name,
        status: error.status, message: error.message, details: error.details });
      ctx.policy({ policy_id: "action.collect_selection", thresholds: COLLECT_POLICY, reason: "candidate_unavailable",
        condition: { candidate: { position: xyz(block.position), expected_name: block.name }, failure: error.message },
        before: { failed_candidates: skipped.length - 1 },
        after: { failed_candidates: skipped.length, may_select_another: skipped.length < COLLECT_POLICY.max_failed_candidates,
          selection_scope: "same_requested_names_radius_and_direct_knowledge", shared_action_deadline: true } });
      continue;
    }
    if (!change.changed && !change.already_empty)
      return result(broken.length ? "partial" : "unknown", "The server didn't confirm that the selected block broke. I stopped collecting without trying another block.", receipt({ unconfirmed_change: change }));
    if (change.changed) {
      const brokenAt = Date.now();

      try { await goto(ctx, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 1)); }
      catch (error) { if (error instanceof ActionInterrupted) throw error; }
      const { left, walked } = await settleDrops(ctx, block.position, brokenAt);
      if (walked) ctx.policy({ policy_id: "action.collect_selection", thresholds: COLLECT_POLICY, reason: "drop_outside_pickup_reach",
        condition: { broken_block: xyz(block.position), drop: { entity_id: walked.entity_id, position: walked.position } },
        before: { bot_stopped_near_broken_block: true }, after: { walked_into_drop_cell: walked.arrived } });
      if (left.length) {
        dropsLeft.push({ broken_block: xyz(block.position), drops: left });
        ctx.policy({ policy_id: "action.collect_selection", thresholds: COLLECT_POLICY, reason: "drops_left_after_pickup_wait",
          condition: { broken_block: xyz(block.position), drops_left: left.length }, before: { waited_ms: Date.now() - brokenAt },
          after: { reported_as: "drops_left_nearby", picks_up_more: false } });


        const full = left.find(drop => !inventoryRoomFor(ctx.bot, drop.dropped_item?.name));
        if (full && blocksLeft())
          return result("partial", `My inventory is full, so I stopped collecting: the ${String(full.dropped_item?.name ?? "item").replace(/_/g, " ")} from the last block is still on the ground. ${tally()}.`,
            receipt({ stopped_because: "inventory_full", inventory_full: true, blocks_left: blocksLeft() }));
      }


      lookedSinceProgress = false;
      await ctx.call(() => ctx.bot.lookAt(new Vec3(block.position.x + .5, block.position.y + 1.5, block.position.z + .5), true));
    }
  }
  const complete = !blocksLeft(), exhausted = skipped.length >= COLLECT_POLICY.max_failed_candidates;
  const partialProgress = broken.length > 0 || skipped.some(candidate => candidate.status === "partial");
  return result(complete ? "completed" : !partialProgress && skipped.length ? "failed" : "partial",
    complete ? `${tally()}.${stillOnGround().length ? " Some drops are still on the ground nearby." : ""}`
      : exhausted ? `I stopped after the allowed number of failed collection candidates. ${tally()}.`
        : `I collected what I could reach within the requested area. ${tally()}.${lookedSinceProgress ? " I looked around and saw no more of them." : ""}`
          + (supportsKept.length ? " I left the blocks supporting me or another player in place." : ""),
    receipt({ stopped_because: complete ? "requested_block_count" : exhausted ? "failed_candidate_limit" : "no_remaining_known_candidates",
      looked_around: lookedAround, ...(complete ? {} : { blocks_left: blocksLeft() }) }));
};


async function lookAround(ctx) {
  const yaw = ctx.bot.entity.yaw ?? 0;
  for (let turn = 0; turn < COLLECT_POLICY.look_around_turns; turn++) for (const pitch of COLLECT_POLICY.look_around_pitches) {
    ctx.check();
    await ctx.call(() => ctx.bot.look(yaw + turn * 2 * Math.PI / COLLECT_POLICY.look_around_turns, pitch, true));
    await ctx.prepareBlockKnowledge();
  }
}


function inventoryRoomFor(bot, name) {
  const inventory = bot.inventory, slots = inventory?.slots;
  if (!name || !Array.isArray(slots) || !Number.isInteger(inventory.inventoryStart) || !Number.isInteger(inventory.inventoryEnd)) return true;
  const main = slots.slice(inventory.inventoryStart, inventory.inventoryEnd);
  return main.some(item => !item) || main.some(item => item.name === name && item.count < (item.stackSize || bot.registry?.itemsByName?.[name]?.stackSize || 64));
}


const PLACED_BLOCK = { redstone: "redstone_wire", string: "tripwire", wheat_seeds: "wheat", carrot: "carrots", potato: "potatoes", beetroot_seeds: "beetroots",
  cocoa_beans: "cocoa", sweet_berries: "sweet_berry_bush", glow_berries: "cave_vines", melon_seeds: "melon_stem", pumpkin_seeds: "pumpkin_stem",
  pitcher_pod: "pitcher_crop", torchflower_seeds: "torchflower_crop" };
function wantedBlockName(item) { const name = cleanName(item); return PLACED_BLOCK[name] ?? name.replace(/_bucket$/, ""); }




const wallVariantName = name => name.replace(/(_?)(torch|hanging_sign|sign|banner|skull|head|fan)$/, "$1wall_$2");
function matchesBlock(block, item, properties = []) {
  if (!block) return false;
  if (item === "air") return AIR.has(block.name);
  const wanted = wantedBlockName(item);

  if (/^(?:water|lava)_bucket$/.test(cleanName(item))) return block.name === wanted && Number(blockProps(block).level) === 0;
  if (block.name !== wanted && block.name !== wallVariantName(wanted)) return false;
  const actual = blockProps(block);
  return properties.every(({ name, value }) => String(actual[name]) === String(value));
}






const FACE_INDEX = face => face.y < 0 ? 0 : face.y > 0 ? 1 : face.z < 0 ? 2 : face.z > 0 ? 3 : face.x < 0 ? 4 : 5;
const PLACE_GOAL_REACH = 4.25, PLACE_REACH = 4.75;

const INTERACTIVE_BLOCK = /(?:_door|_trapdoor|_fence_gate|_button|^lever|chest|barrel|furnace|smoker|crafting_table|_bed|anvil|enchanting_table|hopper|dispenser|dropper|brewing_stand|shulker_box|loom|stonecutter|grindstone|cartography_table|smithing_table|fletching_table|lectern|note_block|repeater|comparator|^bell|beacon|composter|cauldron|jukebox|respawn_anchor|_sign|campfire|cake|crafter|decorated_pot|chiseled_bookshelf)$/;
const placementState = properties => Object.fromEntries((properties || []).map(prop => [prop.name, prop.value]));
const cellKey = p => `${p.x},${p.y},${p.z}`;

const standingCell = feet => new Vec3(Math.floor(feet.x), Math.floor(feet.y + 0.5), Math.floor(feet.z));
function bodyOverlapsCells(bot, feet, cells, margin = 0) {
  const half = (bot.entity?.width || 0.6) / 2 + margin, height = bot.entity?.height || 1.8;
  return cells.some(c => c.x < feet.x + half - 1e-5 && c.x + 1 > feet.x - half + 1e-5 && c.z < feet.z + half - 1e-5 && c.z + 1 > feet.z - half + 1e-5
    && c.y < feet.y + height - 1e-5 && c.y + 1 > feet.y + 1e-5);
}



const occupantNames = entities => entities.map(entity => entity.username ?? entity.name ?? "someone");
const bodiesAround = bot => Object.values(bot.entities || {}).filter(entity => entity !== bot.entity && entity.position && entity.isValid !== false
  && (["player", "mob", "hostile", "passive", "animal", "ambient", "water_creature", "living"].includes(entity.type) || /(?:boat|raft|minecart|armor_stand)$/.test(entity.name || "")));

function entitiesInCells(bot, cells, bodies = bodiesAround(bot)) {
  return bodies.filter(entity => bodyOverlapsCells({ entity }, entity.position, cells));
}
const itemHasCollision = (bot, name) => {
  const ids = bot.registry.blockCollisionShapes?.blocks?.[cleanName(name)];
  if (ids === undefined) return true;
  return (Array.isArray(ids) ? ids : [ids]).some(id => (bot.registry.blockCollisionShapes.shapes[id] || []).length > 0);
};



const FACING_YAW = { north: 0, south: Math.PI, west: Math.PI / 2, east: -Math.PI / 2 };
const OPPOSITE_FACE = { north: "south", south: "north", east: "west", west: "east", up: "down", down: "up" };
const PLACEMENT_TURN_TICKS = 3;

const LOOK_OPPOSITE = /^(?:sticky_)?piston$|^(?:dispenser|dropper|barrel)$/, LOOK_SAME = /^observer$/;

const HEADING_SAME = /_(bed|door|stairs|fence_gate)$|^(?:soul_)?campfire$|^lever$|_button$|^grindstone$/;


const FACE_SAME = /^(?:end_rod|lightning_rod|amethyst_cluster|(?:small|medium|large)_amethyst_bud|(?:\w+_)?shulker_box)$/, FACE_OPPOSITE = /^hopper$/;
const lookFor = direction => direction === "up" ? { yaw: 0, pitch: Math.PI / 2 } : direction === "down" ? { yaw: 0, pitch: -Math.PI / 2 } : { yaw: FACING_YAW[direction], pitch: 0 };
function placementLook(item, state) {



  const crafter = item === "crafter" && /^(down|up|north|south|east|west)_(north|south|east|west|up)$/.exec(state.orientation ?? "");
  if (crafter) {
    const [, front, top] = crafter;
    if (front === "down" && top in FACING_YAW) return { yaw: FACING_YAW[OPPOSITE_FACE[top]], pitch: Math.PI / 2 };
    if (front === "up" && top in FACING_YAW) return { yaw: FACING_YAW[top], pitch: -Math.PI / 2 };
    if (front in FACING_YAW) return lookFor(OPPOSITE_FACE[front]);
  }


  if (/(?:_sign|_banner|_head|_skull)$/.test(item) && !(state.facing in FACING_YAW) && /^\d+$/.test(state.rotation ?? ""))
    return { yaw: Math.PI - (Number(state.rotation) * 22.5 - (/_(sign|banner)$/.test(item) ? 180 : 0)) * Math.PI / 180, pitch: 0 };
  if (!(state.facing in OPPOSITE_FACE) || FACE_SAME.test(item) || FACE_OPPOSITE.test(item)) return { yaw: null, pitch: 0 };
  if (LOOK_SAME.test(item)) return lookFor(state.facing);
  if (LOOK_OPPOSITE.test(item)) return lookFor(OPPOSITE_FACE[state.facing]);
  if (!(state.facing in FACING_YAW)) return { yaw: null, pitch: 0 };
  return { yaw: FACING_YAW[state.facing] + (HEADING_SAME.test(item) ? 0 : Math.PI), pitch: 0 };
}



function doorHingeClick(item, state, view) {
  if (!/_door$/.test(item) || !["left", "right"].includes(state.hinge) || !(state.facing in FACING_YAW) || !(view.face?.y > 0)) return view.local;
  const right = state.hinge === "right", local = view.local.clone();
  if (state.facing === "north") local.x = right ? 0.75 : 0.25;
  if (state.facing === "south") local.x = right ? 0.25 : 0.75;
  if (state.facing === "east") local.z = right ? 0.75 : 0.25;
  if (state.facing === "west") local.z = right ? 0.25 : 0.75;
  return local;
}
function placementFaces(bot, position, { item, state = {}, prefer = null, strict = false } = {}) {
  const target = vec(position), faces = [];
  const half = ["top", "bottom"].includes(state.half) ? state.half : ["top", "bottom"].includes(state.type) ? state.type : null;


  const attached = !strict && /(?:^|_)(?:torch|ladder|sign|banner|head|skull|fan)$/.test(item) && FACES[state.facing]?.y === 0;
  for (const [name, face] of Object.entries(FACES)) {
    if (strict && prefer && name !== prefer) continue;
    const support = bot.blockAt(target.minus(face));
    if (!support || REPLACEABLE.has(support.name) || support.boundingBox === "empty" || !support.shapes?.length) continue;
    if (state.axis && ["x", "y", "z"].includes(state.axis) && Math.abs(face[state.axis]) !== 1) continue;
    if (/_(door|bed)$/.test(item) && name !== "up") continue;
    if (attached && name !== state.facing) continue;


    if ((state.hanging === "true" || /_hanging_sign$/.test(item) && FACES[state.facing]?.y !== 0) && face.y >= 0) continue;
    if (state.hanging === "false" && face.y <= 0) continue;


    if (/_trapdoor$/.test(item) && FACES[state.facing]?.y === 0 && face.y === 0 && name !== state.facing) continue;
    if (FACE_SAME.test(item) && state.facing in FACES && name !== state.facing) continue;
    if (FACE_OPPOSITE.test(item) && state.facing in FACES && (state.facing === "down" ? face.y === 0 : name !== OPPOSITE_FACE[state.facing])) continue;


    if (state.face === "floor" && name !== "up" || state.face === "ceiling" && name !== "down" || state.face === "wall" && name !== state.facing) continue;
    if ((half === "top" && face.y > 0) || (half === "bottom" && face.y < 0)) continue;


    for (const center of getShapeFaceCenters(support.shapes, face, face.y === 0 ? half : null)) {
      const local = face.y === 0 && half ? new Vec3(center.x, half === "top" ? 0.75 : 0.25, center.z) : center;
      faces.push({ name, face, support: support.position.clone(), support_name: support.name, local, point: support.position.plus(local),
        interactive: INTERACTIVE_BLOCK.test(support.name), preferred: name === prefer });
    }
  }
  return faces;
}


function placementView(bot, faces, eye, reach) {
  const canRay = typeof bot.world?.raycast === "function";
  let best = null;
  for (const candidate of faces) {
    const toEye = eye.minus(candidate.point), separation = toEye.norm();
    if (separation > reach) continue;

    if (canRay && toEye.dot(candidate.face) <= 1e-3) continue;
    let visible = null;
    if (canRay) {
      const hit = bot.world.raycast(eye, candidate.point.minus(eye).normalize(), separation + 0.3);



      const aboveOwnCell = [candidate.local.x, candidate.local.y, candidate.local.z].some(v => v < 0 || v > 1);


      const shapeless = !bot.blockAt(candidate.support)?.shapes?.length;
      visible = hit ? hit.position.equals(candidate.support) && hit.face === FACE_INDEX(candidate.face) : aboveOwnCell || shapeless;
    }
    const score = (visible === false ? 100 : 0) + (candidate.preferred ? 0 : 3) + (candidate.interactive ? 6 : 0) + separation;
    if (!best || score < best.score) best = { ...candidate, visible, distance: separation, score };
  }
  return best;
}



class GoalPlaceCell extends goals.Goal {
  constructor(bot, plan) { super(); this.bot = bot; this.plan = plan; this.eyeHeight = bot.entity?.eyeHeight || 1.62; }
  heuristic(node) {
    const { target } = this.plan, dy = node.y - target.y;
    return Math.max(0, Math.hypot(node.x - target.x, node.z - target.z) - 2.5) + Math.max(0, Math.abs(dy < 0 ? dy + 1 : dy) - 2);
  }
  isEnd(node) {
    const x = Math.floor(node.x), y = Math.floor(node.y), z = Math.floor(node.z);
    if (this.plan.noBody.some(c => c.x === x && c.z === z && (c.y === y || c.y === y + 1))) return false;
    if (this.plan.allowedFeet && !this.plan.allowedFeet(x, y, z)) return false;
    const view = placementView(this.bot, this.plan.faces, new Vec3(x + 0.5, y + this.eyeHeight, z + 0.5), PLACE_GOAL_REACH);
    return !!view && view.visible !== false;
  }
}
async function routeToPlacement(ctx, plan, scaffold) {
  const bot = ctx.bot;

  ctx.scaffoldRoute = scaffold;
  try {
    await goto(ctx, new GoalPlaceCell(bot, plan), { dig: "none", allow_place: scaffold, scaffold_items: scaffold ? plan.scaffold.ids : null,
      place_cost: plan.placeCost, step_cost: plan.stepCost, block_place_cost: scaffold ? 3 : null, search: plan.search });
  } finally { ctx.scaffoldRoute = false; }

  for (let i = 0; i < 12 && bot.entity.onGround === false && !bot.entity.isInWater && !bot.entity.isInLava; i++) await ctx.sleep(50);
}



const ownFaces = (bot, position) => {
  const block = bot.blockAt(position), shapes = block?.shapes?.length ? block.shapes : null;
  return Object.entries(FACES).flatMap(([name, face]) => (shapes ? getShapeFaceCenters(shapes, face) : [new Vec3(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5)])
    .map(local => ({ name, face, support: position.clone(), support_name: block?.name, local, point: position.plus(local), interactive: true, preferred: false })));
};

const CLICK_CYCLE = { delay: ["1", "2", "3", "4"], mode: ["compare", "subtract"], note: Array.from({ length: 25 }, (_, i) => String(i)), open: ["false", "true"], powered: ["false", "true"] };
async function adjustCell(ctx, position, wants, approach) {
  const bot = ctx.bot;
  const flooding = wants.some(want => want.name === "waterlogged" && want.value === "true");
  const dry = () => flooding && blockProps(bot.blockAt(position)).waterlogged === false;
  const clicksLeft = () => {
    const now = blockProps(bot.blockAt(position));
    return Math.max(0, ...wants.filter(want => want.name !== "waterlogged").map(({ name, value }) => {
      const cycle = CLICK_CYCLE[name], from = cycle?.indexOf(String(now[name])), to = cycle?.indexOf(String(value));
      return cycle && from >= 0 && to >= 0 ? (to - from + cycle.length) % cycle.length : 0;
    }));
  };
  const needed = clicksLeft();
  if (!needed && !dry()) return { clicks: 0, ok: true };




  const block = bot.blockAt(position), gate = /_fence_gate$/.test(block?.name ?? "") && needed ? FACES[blockProps(block).facing] : null;
  const behind = gate && ((x, y, z) => (x - position.x) * gate.x + (z - position.z) * gate.z <= -1 && (!approach?.allowedFeet || approach.allowedFeet(x, y, z)));
  const view = await approachPlacement(ctx, { target: position, faces: ownFaces(bot, position), noBody: [position], ...(approach || {}), ...(behind ? { allowedFeet: behind } : {}), build: true });
  let clicks = 0;
  if (dry()) {

    await creativeSupply(ctx, "water_bucket");
    await equip(ctx, { name: "water_bucket", slot: null });
    let intent = prepareBucket(ctx, bot.blockAt(position), { face: view.name });
    await ctx.call(() => bot.lookAt(intent.aim.point, true));
    if (typeof bot.waitForTicks === "function") await waitForPlacementRotation(ctx, PLACEMENT_TURN_TICKS);
    intent = prepareBucket(ctx, bot.blockAt(position), { face: view.name });
    ctx.check(); bot.activateItem(); clicks++;
    for (let i = 0; i < 10 && dry(); i++) await ctx.sleep(100);
  }
  bot.setControlState("sneak", false);
  for (let i = 0; i < needed + 2 && clicksLeft() > 0; i++) {
    const before = bot.blockAt(position).stateId;
    await ctx.call(() => bot.activateBlock(bot.blockAt(position)));
    clicks++;
    for (let t = 0; t < 10 && bot.blockAt(position).stateId === before; t++) await ctx.sleep(50);
  }
  const ok = clicksLeft() === 0 && !dry();
  ctx.policy?.({ policy_id: "action.execution_bounds", reason: "build_cell_adjusted", condition: { position: xyz(position), wanted: wants }, after: { clicks, ok } });
  return { clicks, ok };
}





const FLY_STEP = 0.5, FLY_SEARCH_NODES = 40000, FLY_REACH_CELLS = 4;




const HAND_OPENED = name => /_door$/.test(name) && name !== "iron_door";


const FLY_LIFT = 0.1;
function bodyRoom(bot, x, y, z) {
  const free = (dy) => { const block = bot.blockAt(new Vec3(x, y + dy, z)); return !!block && (block.boundingBox === "empty" || !block.shapes?.length || HAND_OPENED(block.name)) && block.name !== "lava"; };
  const below = bot.blockAt(new Vec3(x, y - 1, z));
  const reach = Math.max(0, ...(HAND_OPENED(below?.name ?? "") ? [] : below?.shapes ?? []).map(shape => shape[4]));
  return free(0) && free(1) && reach <= 1 + FLY_LIFT;
}



async function flyAlong(ctx, cells) {
  const bot = ctx.bot, started = Date.now(), opened = new Map();
  let corrected = 0;
  const onForced = () => { corrected++; };
  const report = arrived => ({ arrived, corrected, seconds: (Date.now() - started) / 1000, cells: cells.length, doors_opened: opened.size });
  bot.on("forcedMove", onForced);
  bot.creative.startFlying();
  const moveTo = async point => {
    for (let step = 0; ; step++) {
      ctx.check();
      if (corrected || step > 80) return false;
      const delta = point.minus(bot.entity.position), length = delta.norm();
      bot.entity.velocity = new Vec3(0, 0, 0);
      if (length <= FLY_STEP) { bot.entity.position = point.clone(); return true; }
      bot.entity.position = bot.entity.position.plus(delta.scaled(FLY_STEP / length));
      await ctx.sleep(50);
    }
  };
  try {
    for (const [index, cell] of cells.entries()) {
      for (const dy of [0, 1]) {
        const block = bot.blockAt(cell.offset(0, dy, 0));
        if (!block || !HAND_OPENED(block.name) || blockProps(block).open === true) continue;
        await ctx.call(() => bot.activateBlock(block));
        for (let i = 0; i < 20 && blockProps(bot.blockAt(block.position)).open !== true; i++) await ctx.sleep(50);
        if (blockProps(bot.blockAt(block.position)).open !== true) return report(false);
        opened.set(cellKey(block.position), block.position.clone());
      }



      if (index > 0 && !bodyRoom(bot, cell.x, cell.y, cell.z)) return report(false);



      const here = bot.entity.position, y = index === 0 ? Math.max(here.y, cell.y + FLY_LIFT) : cell.y + FLY_LIFT;
      const point = new Vec3(cell.x + 0.5, y, cell.z + 0.5);
      const corner = y >= here.y ? new Vec3(here.x, y, here.z) : new Vec3(point.x, here.y, point.z);
      if (!await moveTo(corner) || !await moveTo(point)) return report(false);
    }
    await ctx.sleep(50);
    return report(!corrected);
  } finally {
    bot.removeListener("forcedMove", onForced);

    for (const position of opened.values()) {
      const block = bot.blockAt(position);
      if (!block || blockProps(block).open !== true || bodyOverlapsCells(bot, bot.entity.position, [position])) continue;
      try { await ctx.call(() => bot.activateBlock(block)); } catch (error) { if (error instanceof ActionInterrupted) throw error; }
    }
  }
}
async function flyToPlacement(ctx, plan) {
  const bot = ctx.bot, target = plan.target, here = standingCell(bot.entity.position);



  if (AIR.has(bot.blockAt(target)?.name) && Object.values(FACES).every(face => hasFullCube(bot.blockAt(target.plus(face)))))
    throw new ActionProblem("That spot is closed in on every side, so I can't reach it to place a block there.", { reason: "no_standing_spot", position: xyz(target), enclosed: true, flight: true, no_route: true });
  const blocked = (x, y, z) => plan.noBody.some(c => c.x === x && c.z === z && (c.y === y || c.y === y + 1));
  const goal = cell => Math.abs(cell.x - target.x) <= FLY_REACH_CELLS && Math.abs(cell.z - target.z) <= FLY_REACH_CELLS && cell.y - target.y >= -FLY_REACH_CELLS - 1 && cell.y - target.y <= FLY_REACH_CELLS
    && !blocked(cell.x, cell.y, cell.z) && (!plan.allowedFeet || plan.allowedFeet(cell.x, cell.y, cell.z))
    && (() => { const view = placementView(bot, plan.faces, new Vec3(cell.x + 0.5, cell.y + (bot.entity.eyeHeight || 1.62), cell.z + 0.5), PLACE_GOAL_REACH); return !!view && view.visible !== false; })();
  const margin = 12, bounds = { min: { x: Math.min(here.x, target.x) - margin, y: Math.min(here.y, target.y) - margin, z: Math.min(here.z, target.z) - margin },
    max: { x: Math.max(here.x, target.x) + margin, y: Math.max(here.y, target.y) + margin, z: Math.max(here.z, target.z) + margin } };
  let corrected = false, search;
  const correction = () => { corrected = true; }, searched = Date.now();
  bot.on('forcedMove', correction);
  try {
    search = await searchBuildFlight({ start: standingCell(bot.entity.position), target, reach: FLY_REACH_CELLS, bounds,
      canEnter: cell => bodyRoom(bot, cell.x, cell.y, cell.z), isGoal: goal, maxNodes: FLY_SEARCH_NODES,
      checkpoint: buildSearchCheckpoint({ check: () => ctx.check(), yieldTurn: () => ctx.sleep(0) }) });
  } finally { bot.removeListener('forcedMove', correction); }
  if (corrected) throw new ActionProblem("The server moved me while I was finding a flight route, so I stopped this placement attempt.", { reason: 'no_standing_spot', position: xyz(target), flight: true });
  const route = search.path?.map(cell => new Vec3(cell.x, cell.y, cell.z));
  const flight = route ? await flyAlong(ctx, route) : null;
  ctx.policy?.({ policy_id: "action.execution_bounds", reason: "creative_flight", condition: { target: xyz(target), from: xyz(here) },
    after: { route_cells: route?.length ?? null, search_nodes: search.examined, search_ms: Date.now() - searched - (flight ? flight.seconds * 1000 : 0), ...(flight || {}) } });
  if (!route) throw new ActionProblem("I couldn't find a way to fly to a spot from which I can reach a face to place that block against.", { reason: "no_standing_spot", position: xyz(target), feet_position: xyz(bot.entity.position), flight: true, no_route: true });
  if (!flight.arrived) throw new ActionProblem("I couldn't fly all the way to a spot from which I can reach that block.", { reason: "no_standing_spot", position: xyz(target), feet_position: xyz(bot.entity.position), flight });
  const view = placementView(bot, plan.faces, bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0), PLACE_REACH);
  if (!view) throw new ActionProblem("I couldn't find a spot from which I can reach a face to place that block against.", { reason: "no_standing_spot", position: xyz(target), feet_position: xyz(bot.entity.position), flight: true });
  return view;
}
async function approachPlacement(ctx, plan) {
  const bot = ctx.bot, eye = () => bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  const bodyClear = () => !bodyOverlapsCells(bot, bot.entity.position, plan.noBody);
  const feetAllowed = () => { if (!plan.allowedFeet) return true; const c = standingCell(bot.entity.position); return plan.allowedFeet(c.x, c.y, c.z) || plan.allowedFeet(c.x, c.y + 1, c.z); };
  const usable = view => view && view.visible !== false ? view : null;
  let view = bodyClear() && feetAllowed() ? usable(placementView(bot, plan.faces, eye(), PLACE_GOAL_REACH)) : null;
  if (view) return view;

  if (plan.build && creativeMode(bot)) return flyToPlacement(ctx, plan);
  let routeError = null;
  for (const scaffold of plan.scaffold ? [false, true] : [false]) {
    try { await routeToPlacement(ctx, plan, scaffold); routeError = null; break; }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; routeError = error; }
  }
  if (routeError) {
    if (!plan.build) throw routeError;
    const high = plan.target.y >= Math.floor(bot.entity.position.y) + 2;
    throw new ActionProblem(high ? "That block is higher than I can reach from any spot I can walk to." : "I couldn't find a spot from which I can reach a face to place that block against.",
      { reason: high ? "needs_height" : "no_standing_spot", position: xyz(plan.target), route: routeError.details }, routeError.status);
  }


  if (!bodyClear()) {
    const cell = standingCell(bot.entity.position);
    if (!plan.noBody.some(c => c.x === cell.x && c.z === cell.z && (c.y === cell.y || c.y === cell.y + 1)))
      await handlers.move(ctx, { target: { entity_id: null, position: { x: cell.x + .5, y: bot.entity.position.y, z: cell.z + .5 }, expected_name: null, uuid: null }, range: .15, dig: "none", allow_place: false });
  }
  view = placementView(bot, plan.faces, eye(), PLACE_REACH);
  if (!bodyClear()) throw new ActionProblem("I'm occupying that space. I need to stand clear before placing that block.", { reason: "self_collision", position: xyz(plan.target), feet_position: xyz(bot.entity.position) });
  if (!view) throw new ActionProblem("I couldn't find a spot from which I can reach a face to place that block against.", { reason: "no_standing_spot", position: xyz(plan.target), feet_position: xyz(bot.entity.position) });
  if (view.visible === false) ctx.policy({ policy_id: "action.execution_bounds", reason: "placement_face_not_in_sight_after_arrival",
    condition: { target: xyz(plan.target), face: view.name, support: xyz(view.support) }, after: { clicked_anyway: true, distance: view.distance } });
  return view;
}



async function flyToDig(ctx, position, approach = null) {
  return approachPlacement(ctx, { target: position, faces: ownFaces(ctx.bot, position), noBody: [position, position.offset(0, 1, 0)], ...(approach || {}), build: true });
}


const wantsDoubleSlab = (item, properties) => /_slab$/.test(cleanName(item)) && (properties || []).some(prop => prop.name === "type" && prop.value === "double");
const singleSlabOf = (block, item) => !!block && block.name === wantedBlockName(item) && ["bottom", "top"].includes(blockProps(block).type);
async function placeDoubleSlab(ctx, args, build) {
  const bot = ctx.bot, position = vec(args.position), others = (args.properties || []).filter(prop => prop.name !== "type");
  if (!singleSlabOf(bot.blockAt(position), args.item)) await placeOne(ctx, { ...args, properties: [...others, { name: "type", value: "bottom" }] }, build);
  const half = bot.blockAt(position);
  if (!singleSlabOf(half, args.item)) throw new ActionProblem("The first half of that double slab didn't end up in place.", { position: args.position, actual: blockInfo(half), reason: "placement_refused" });
  const top = blockProps(half).type === "top", face = top ? FACES.down : FACES.up, local = new Vec3(0.5, 0.5, 0.5);
  const faces = [{ name: top ? "down" : "up", face, support: half.position.clone(), support_name: half.name, local, point: half.position.plus(local), interactive: false, preferred: true }];
  const view = await approachPlacement(ctx, { target: position, faces, noBody: [position], ...(build?.approach || {}), build: !!build });
  await creativeSupply(ctx, args.item);
  await equip(ctx, { name: args.item, slot: null });
  const clicked = { name: half.name, stateId: half.stateId };
  let placementError = null;
  const options = { swingArm: "right", half: top ? "top" : "bottom", forceLook: true, delta: view.local };
  try { await ctx.call(() => typeof bot._genericPlace === "function" ? placeWithReceipt(bot, half, face, options, ctx.signal) : bot._placeBlockWithOptions(half, face, options)); }
  catch (error) { if (error instanceof ActionInterrupted) throw error; placementError = error; }
  ctx.check();
  const actual = bot.blockAt(position), matches = matchesBlock(actual, args.item, args.properties);
  const changed = !!actual && (actual.stateId !== clicked.stateId || actual.name !== clicked.name);
  if (changed) ctx.blockOutput.confirmBlock(blockInfo(actual), "block_change_after_placement");
  const details = { position: args.position, changed, matches, requested: { item: args.item, properties: args.properties }, actual: blockInfo(actual), ...(placementError ? { diagnostics: { message: placementError.message } } : {}) };
  if (changed) ctx.emit({ kind: "block_placed", ...details });
  if (!matches) throw new ActionProblem("The slab didn't join into a double slab as requested.", { ...details, reason: "placement_refused" });
  return details;
}


const sourceOf = (block, fluid) => !!block && block.name === fluid && Number(blockProps(block).level) === 0;
const UNDERWATER_PLANT = /^(?:kelp|seagrass|sea_pickle)$/, FLUID_CELL = /^(?:water_bucket|lava_bucket|kelp|seagrass|sea_pickle)$/;


const NEEDS_SOIL = /^(?:short_grass|grass|tall_grass|fern|large_fern|dead_bush|\w+_sapling|dandelion|poppy|blue_orchid|allium|azure_bluet|\w+_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|sunflower|lilac|rose_bush|peony|torchflower|pink_petals|sweet_berries)$/;
const SOIL = new Set(["grass_block", "dirt", "coarse_dirt", "podzol", "rooted_dirt", "mycelium", "moss_block", "mud", "muddy_mangrove_roots", "farmland", "pale_moss_block"]);
async function pourSource(ctx, args, build) {
  const bot = ctx.bot, position = vec(args.position), fluid = wantedBlockName(args.item);
  if (sourceOf(bot.blockAt(position), fluid)) return { changed: false, already_matches: true, block: blockInfo(bot.blockAt(position)) };


  const there = bot.blockAt(position);
  if (build?.clear && there && !REPLACEABLE.has(there.name)) {
    const fly = creativeMode(bot);
    if (fly) await flyToDig(ctx, position, build.approach);
    const removal = await digOne(ctx, exactBlock(args.position), { approach: !fly, avoidTop: true, preserveOtherSupports: true });
    if (removal.changed !== true && !removal.already_empty)
      throw new ActionProblem("I couldn't confirm that the old block broke, so I didn't pour anything there.", { position: args.position, removal, reason: "unconfirmed_removal" }, "unknown");


    const now = bot.blockAt(position);
    if (sourceOf(now, fluid)) {
      const details = { position: args.position, changed: true, matches: true, requested: { item: args.item, properties: args.properties ?? [] }, actual: blockInfo(now), melted_from: there.name };
      ctx.emit({ kind: "block_placed", ...details });
      return details;
    }
  }
  const faces = placementFaces(bot, position, { item: "stone" });
  if (!faces.length) throw new ActionProblem("There's no block next to that spot to pour the bucket against.", { position: args.position, reason: "needs_support" });
  const view = await approachPlacement(ctx, { target: position, faces, noBody: [position], ...(build?.approach || {}), build: !!build });
  await creativeSupply(ctx, args.item);
  await equip(ctx, { name: cleanName(args.item), slot: null });




  const aims = [view, ...faces.filter(face => !face.support.equals(view.support))];
  let intent = null, chosen = null, lastProblem = null;
  for (const aim of aims) {
    try { intent = prepareBucket(ctx, bot.blockAt(aim.support), { face: aim.name }); chosen = aim; break; }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; lastProblem = error; }
  }
  if (!intent) throw lastProblem;
  await ctx.call(() => bot.lookAt(intent.aim.point, true));
  if (typeof bot.waitForTicks === "function") await waitForPlacementRotation(ctx, PLACEMENT_TURN_TICKS);
  intent = prepareBucket(ctx, bot.blockAt(chosen.support), { face: chosen.name });
  if (!intent.position.equals(position)) throw new ActionProblem("The bucket would empty somewhere else from here.", { position: args.position, would_fill: xyz(intent.position), reason: "placement_refused" });
  ctx.check(); bot.activateItem();
  for (let i = 0; i < 10 && !verifyBucket(ctx, intent).location_confirmed; i++) await ctx.sleep(100);
  const before = intent.before, actual = bot.blockAt(position), matches = sourceOf(actual, fluid);
  const details = { position: args.position, changed: before?.name !== actual?.name || before?.state_id !== actual?.stateId, matches, requested: { item: args.item, properties: args.properties ?? [] }, actual: blockInfo(actual), bucket: verifyBucket(ctx, intent) };


  if (details.changed && matches) ctx.blockOutput.confirmBlock(blockInfo(actual), "block_change_after_placement");
  if (details.changed) ctx.emit({ kind: "block_placed", ...details });
  if (!matches) throw new ActionProblem(`The ${fluid} didn't end up as a source in that spot.`, { ...details, reason: "placement_refused" });
  return details;
}


async function placeOne(ctx, args, build = null) {
  const target = exactBlock(args.position);
  let existing = blockAt(ctx, target);
  const properties = args.properties || [];
  if (matchesBlock(existing, args.item, properties)) return { changed: false, already_matches: true, block: blockInfo(existing) };
  if (args.item === "air") {
    if (!args.replace) throw new ActionProblem("Removing a block needs replacement permission in this build plan.", { reason: "blocked_by_existing" });
    return digOne(ctx, target, { avoidTop: true });
  }
  if (!ctx.bot.registry.itemsByName[cleanName(args.item)]) throw new ActionProblem("I don't recognize that placement item.", { item: args.item, reason: "unknown_item" });
  if (wantsDoubleSlab(args.item, properties)) return placeDoubleSlab(ctx, args, build);
  if (/^(?:water|lava)_bucket$/.test(cleanName(args.item))) return pourSource(ctx, args, build);

  if (UNDERWATER_PLANT.test(cleanName(args.item)) && !sourceOf(existing, "water") && blockProps(existing).waterlogged !== true) {
    await pourSource(ctx, { position: args.position, item: "water_bucket", properties: [] }, build);
    existing = blockAt(ctx, target);
  }
  const clear = build ? !!build.clear : !REPLACEABLE.has(existing.name);
  if (!build && clear && !args.replace) throw new ActionProblem("Another block is already in that spot.", { actual: blockInfo(existing), reason: "blocked_by_existing" });
  let item;
  await creativeSupply(ctx, args.item);
  try { item = pickItem(ctx, { name: args.item, slot: null }); }
  catch (error) { if (build && error instanceof ActionProblem) error.details = { ...error.details, reason: "missing_material" }; throw error; }

  const state = placementState(properties);
  const noBody = itemHasCollision(ctx.bot, item.name) ? [vec(args.position)] : [];
  if (/_bed$/.test(item.name)) {
    const offsets = { north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1), east: new Vec3(1, 0, 0), west: new Vec3(-1, 0, 0) };
    if (!offsets[state.facing]) throw new ActionProblem("A bed placement needs an explicit facing so I can check both halves.", { reason: "needs_facing" });
    const other = ctx.bot.blockAt(vec(args.position).plus(offsets[state.facing]));
    if (!other || !REPLACEABLE.has(other.name)) throw new ActionProblem("There isn't room for both halves of that bed.", { reason: "no_room" });
    noBody.push(other.position.clone());
  }
  if (/_door$/.test(item.name)) {
    const above = ctx.bot.blockAt(vec(args.position).offset(0, 1, 0));
    if (!above || !REPLACEABLE.has(above.name)) throw new ActionProblem("There isn't room above for that door.", { reason: "no_room" });
    noBody.push(above.position.clone());
  }
  const p = ctx.bot.entity.position;


  if (/_(door|fence_gate)$/.test(item.name)) {
    const way = doorwayAxis(position => ctx.bot.blockAt(position), vec(args.position), /_fence_gate$/.test(item.name) ? 1 : 2);
    const along = facing => ["north", "south"].includes(facing) ? "z" : "x";
    if (way && state.facing && along(state.facing) !== way)
      throw new ActionProblem(`${sidewaysDoorMessage(item.name, way)} I haven't placed it.`, { doorway_axis: way, requested_facing: state.facing, reason: "door_facing" });
    if (way && !state.facing) {
      state.facing = way === "z" ? (p.z < args.position.z + .5 ? "south" : "north") : (p.x < args.position.x + .5 ? "east" : "west");
      ctx.policy?.({ reason: "doorway_orientation", condition: { doorway_axis: way }, after: { facing: state.facing } });
    }
  }
  const faces = placementFaces(ctx.bot, args.position, { item: item.name, state, prefer: args.face, strict: !build && !!args.face });
  if (!faces.length) {
    const axisOnly = state.axis && placementFaces(ctx.bot, args.position, { item: item.name, prefer: args.face, strict: !build && !!args.face }).length;
    throw new ActionProblem(axisOnly ? "No supporting face here can produce the requested block axis." : "I need a solid neighboring face to place that block against.", { position: args.position, reason: "needs_support" });
  }


  if (clear && !AIR.has(existing.name)) {


    const fly = !!build && creativeMode(ctx.bot);
    if (fly) await flyToDig(ctx, vec(args.position), build.approach);
    const removal = await digOne(ctx, target, { approach: !fly, avoidTop: true, preserveOtherSupports: true });


    if (removal.changed !== true && !removal.already_empty)
      throw new ActionProblem("I couldn't confirm that the old block broke, so I didn't place anything there.", { position: args.position, removal, reason: "unconfirmed_removal" }, "unknown");
  }
  const view = await approachPlacement(ctx, { target: vec(args.position), faces, noBody, ...(build?.approach || {}), build: !!build });
  const blockers = entitiesInCells(ctx.bot, noBody);
  if (blockers.length) throw new ActionProblem("Someone is standing in that spot, so I can't place a block there yet.", { position: args.position, reason: "occupied_by_entity", entities: blockers.map(entity => ({ entity_id: entity.id, name: entity.name ?? entity.username ?? null, username: entity.username ?? null })) });
  const support = blockAt(ctx, exactBlock(view.support, view.support_name)), face = view.face;
  await equip(ctx, { name: args.item, slot: null });
  const { yaw: desiredYaw, pitch: desiredPitch } = placementLook(item.name, state);
  if (desiredYaw != null) {



    const sensitivity = Math.PI / 180 * 0.15;
    const possiblyNoOp = Math.abs(desiredYaw - ctx.bot.entity.yaw) <= sensitivity && Math.abs(desiredPitch - ctx.bot.entity.pitch) <= sensitivity;
    const yawSpeed = ctx.bot.physics?.yawSpeed ?? 3, pitchSpeed = ctx.bot.physics?.pitchSpeed ?? 3;
    if (possiblyNoOp && (!(yawSpeed > 0) || !(pitchSpeed > 0))) throw new ActionProblem("I couldn't finish turning toward the placement direction.");



    const ticks = possiblyNoOp ? Math.ceil(Math.max(Math.PI / (0.05 * yawSpeed), Math.PI / (0.05 * pitchSpeed))) + 1 : PLACEMENT_TURN_TICKS * (build?.freshLook ? 2 : 1);


    if (build?.freshLook) { await ctx.call(() => ctx.bot.look(desiredYaw + Math.PI / 2, 0, true)); if (typeof ctx.bot.waitForTicks === "function") await waitForPlacementRotation(ctx, PLACEMENT_TURN_TICKS); }
    await ctx.call(() => ctx.bot.look(desiredYaw, desiredPitch, true));


    if (typeof ctx.bot.waitForTicks === "function") await waitForPlacementRotation(ctx, ticks);
  }
  ctx.check(); ctx.bot.setControlState("sneak", true);



  const options = { swingArm: "right", half: state.half === "top" ? "top" : "bottom", forceLook: desiredYaw != null ? "ignore" : true, delta: doorHingeClick(item.name, state, view) };


  existing = ctx.bot.blockAt(vec(args.position));
  const clicked = existing && { name: existing.name, stateId: existing.stateId };
  let placementError = null;
  try { await ctx.call(() => typeof ctx.bot._genericPlace === "function"
    ? placeWithReceipt(ctx.bot, support, face, options, ctx.signal)
    : ctx.bot._placeBlockWithOptions ? ctx.bot._placeBlockWithOptions(support, face, options) : ctx.bot.placeBlock(support, face)); }
  catch (error) {
    if (error instanceof ActionInterrupted) throw error;
    if (error instanceof PlacementReceiptPending) throw new ActionProblem("I'm still waiting to see what happened to the previous placement at that spot.", { position: args.position, reason: "receipt_pending" }, "unknown");
    placementError = error;
  }
  ctx.check(); ctx.bot.setControlState("sneak", false);
  const actual = ctx.bot.blockAt(vec(args.position));
  const matches = matchesBlock(actual, args.item, properties);


  const changed = !!actual && !!clicked && (actual.stateId !== clicked.stateId || actual.name !== clicked.name)
    && (!placementError || matches);
  if (changed) ctx.blockOutput.confirmBlock(blockInfo(actual), "block_change_after_placement");
  const details = { position: args.position, changed, matches, requested: { item: args.item, properties }, actual: blockInfo(actual), ...(placementError ? { diagnostics: { message: placementError.message } } : {}) };
  if (changed) ctx.emit({ kind: "block_placed", ...details });
  if (!changed && !matches) throw new ActionProblem("The block didn't end up in that spot as requested.", { ...details, reason: "placement_refused" });
  return details;
}
handlers.place = async (ctx, args) => {
  const placed = await placeOne(ctx, args);
  const matches = placed.already_matches || placed.matches || (args.item === "air" && placed.changed);
  return result(matches ? "completed" : "partial", matches ? "The block is in the requested place and state." : "I placed the block, but its state differs from the plan.", placed);
};



const ownBuildPlacements = new WeakMap();

const REVERTED_TRIES = 2;


const ownPlacementsFor = bot => { if (!ownBuildPlacements.has(bot)) ownBuildPlacements.set(bot, { cells: new Map(), plans: new Map(), scaffolds: new Map() }); return ownBuildPlacements.get(bot); };

function knowledgeIndex(snapshot, dimension) {
  const index = new Map();
  if (!snapshot || snapshot.dimension !== dimension) return index;
  for (const record of snapshot.blocks || []) {
    if (!record?.position || !["direct_view", "self_interaction"].includes(record.source)) continue;
    const key = cellKey(record.position), previous = index.get(key);
    if (!previous || Date.parse(previous.last_seen_at) <= Date.parse(record.last_seen_at)) index.set(key, record);
  }
  return index;
}
const sameRecordedState = (record, block) => !!record && record.name === block.name && (record.state_id == null || record.state_id === block.stateId);


function obstacleKind(block) {
  if (AIR.has(block.name)) return "none";
  if (block.name === "water" || block.name === "lava") return "liquid";
  if (REPLACEABLE.has(block.name) && !(block.name === "snow" && Number(blockProps(block).layers) > 1)) return "none";
  if (isSoftObstacle(block.name)) return "soft";
  if (isNaturalTerrain(block.name)) return "natural";
  return "other";
}


const canBreakWithCarried = (bot, block) => block.diggable !== false
  && (typeof block.canHarvest !== "function" || block.canHarvest(null) || inventoryItems(bot).some(item => block.canHarvest(item.type)));


const THROWAWAY = ["dirt", "coarse_dirt", "cobblestone", "cobbled_deepslate", "netherrack", "andesite", "diorite", "granite", "tuff", "stone", "blackstone", "deepslate", "end_stone", "basalt"];
function scaffoldChoice(bot, counts, need) {
  const fullCube = name => { const ids = bot.registry.blockCollisionShapes?.blocks?.[name]; return ids !== undefined && (Array.isArray(ids) ? ids : [ids]).every(id => hasFullCube({ shapes: bot.registry.blockCollisionShapes.shapes[id] })); };
  const spare = name => (counts[name] || 0) - (need[name] || 0) > 0;
  const names = [...THROWAWAY.filter(name => spare(name)),
    ...Object.keys(counts).filter(name => !THROWAWAY.includes(name) && spare(name) && fullCube(name) && bot.registry.blocksByName[name]
      && !MOVEMENT_POLICY.harmful_blocks.includes(name) && !MOVEMENT_POLICY.conditional_harmful_blocks.includes(name)
      && !/sand$|gravel|concrete_powder|_log$|_wood$|leaves|ice$|glass|tnt|slime|honey|shulker|sponge|_ore$|anvil/.test(name) && !INTERACTIVE_BLOCK.test(name))];



  const tools = new Set(inventoryItems(bot).map(item => item.type));
  const cost = name => { const block = bot.registry.blocksByName[name] || {}; const harvestable = !block.harvestTools || Object.keys(block.harvestTools).some(id => tools.has(Number(id))); return (harvestable ? 0 : 100) + (block.hardness ?? 50); };
  names.sort((a, b) => cost(a) - cost(b));
  const ids = names.map(name => bot.registry.itemsByName[name]?.id).filter(Number.isInteger);
  return ids.length ? { ids, names } : null;
}
const REMAINING_TEXT = {
  missing_material: count => `${count} need blocks I don't carry`,
  needs_support: count => `${count} have no block next to them to build against yet`,
  needs_height: count => `${count} are higher than I could reach`,
  no_standing_spot: count => `${count} had no spot I could stand to reach them`,
  blocked_by_existing: count => `${count} hold another block that replace doesn't allow me to break`,
  would_enclose_me: count => `${count} ${count === 1 ? "is" : "are"} left open so I don't shut myself in`,
  occupied_by_entity: count => `${count} had someone standing in them`,
  needs_soil: count => `${count} ${count === 1 ? "is a plant" : "are plants"} that need dirt or grass under them, which isn't there`,
  liquid_in_cell: count => `${count} hold water or lava I can't clear by digging`,
  buried_in_ground: count => `${count} are buried in ground I could only reach by digging outside the plan`,
  not_attempted_time: count => `${count} weren't reached before my time ran out`,
  changed_after_placement: count => `${count} changed again after I placed them`,
  unloaded: count => `${count} are in an unloaded area`,
  no_room: count => `${count} had no room for the other half of a door, tall plant or bed`,
  other_half_not_placed: count => `${count} ${count === 1 ? "is" : "are"} the other half of a door, tall plant or bed that isn't placed yet`,
  door_facing: count => `${count} asked for a facing that would turn a door or gate sideways in its doorway`,
  needs_facing: count => `${count} need a facing so I know where the bed's head goes`,

  water_froze: (count, entries) => `${count} ${count === 1 ? "is water that" : "are water cells that"} froze to ice in the cold here`
    + (entries.some(entry => entry.open_to_sky) ? " (open water freezes in a cold biome unless a block is above it or a light is close)" : ""),
};
const otherHalfWord = entry => /_bed$/.test(cleanName(entry.cell.item)) ? "head" : "upper half";


function grassDiesUnder(above) {
  if (!above) return false;
  if (above.name === "water") { const level = Number(blockProps(above).level); return level === 0 || level >= 8; }
  return blockProps(above).waterlogged === true || (above.transparent === false && hasFullCube(above));
}



function dugGroundText(dug) {
  if (!dug?.count) return "";
  const kinds = Object.entries(dug.by_block).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, count]) => `${count} ${name.replaceAll("_", " ")}`).join(", ");
  return ` I broke ${dug.count} natural ground block${dug.count === 1 ? "" : "s"} in the plan's cells (${kinds})${dug.left_open ? `, and ${dug.left_open} of those cells are still empty holes` : ""}.`;
}
function buildMessage({ total, matching, placedNow, removedNow, kept, remaining, missing, dug, thawed = 0, reopened = 0 }) {
  const keptText = (kept ? ` I left ${kept} cell${kept === 1 ? "" : "s"} as the natural ground that was already there.` : "") + dugGroundText(dug)

    + (thawed ? ` ${thawed} water cell${thawed === 1 ? "" : "s"} had frozen to ice in the cold; I broke the ice and filled ${thawed === 1 ? "it" : "them"} again${reopened ? `, taking the block above off and putting it back` : ""}.` : "");
  if (!remaining.length) return `I finished the block plan${placedNow || removedNow ? "" : "; every cell already matched"}.${keptText}`;
  const reasons = new Map();
  for (const entry of remaining) reasons.set(entry.reason, (reasons.get(entry.reason) || 0) + 1);
  const parts = [...reasons].map(([reason, count]) => REMAINING_TEXT[reason]?.(count, remaining.filter(entry => entry.reason === reason)) ?? `${count} couldn't be placed`);
  const materials = Object.entries(missing).map(([name, count]) => `${count} ${name.replaceAll("_", " ")}`).join(", ");
  const inTheWay = [...new Set(remaining.flatMap(entry => entry.occupied_by || []))];
  return `I placed ${placedNow} block${placedNow === 1 ? "" : "s"}${removedNow ? ` and cleared ${removedNow}` : ""}; ${matching} of ${total} cells match the plan. ${remaining.length} still need work: ${parts.join("; ")}.${inTheWay.length ? ` In the way: ${inTheWay.join(", ")}.` : ""}${materials ? ` Missing: ${materials}.` : ""}${keptText}`;
}



handlers.build = async (ctx, args) => {
  let cells;
  try { cells = expandBlueprint(args); } catch (error) { throw new ActionProblem("That block plan is too large or has invalid geometry for one bounded job.", { diagnostics: { message: error.message } }); }
  if (!cells.length) throw new ActionProblem("That build plan doesn't contain any blocks.");

  if (!args.verify_only) {
    const problems = roomProblems(cells, position => ctx.bot.blockAt(vec(position)));
    if (problems.length) throw new ActionProblem(roomSentence(problems), { reason: problems[0].reason, room_check: problems });
  }
  return buildCells(ctx, args, cells);
};
async function buildCells(ctx, args, cells) {
  const bot = ctx.bot, started = Date.now(), policy = ACTION_EXECUTION_POLICY, dimension = bot.game?.dimension;
  const checkpoint = buildSearchCheckpoint({ check: () => ctx.check(), yieldTurn: () => ctx.sleep(0) });


  const unlimited = creativeMode(bot);
  const stock = () => unlimited ? new Proxy(inventoryCounts(bot), { get: (counts, name) => typeof name === "string" && bot.registry.itemsByName[name] ? Math.max(counts[name] || 0, 1e6) : counts[name] }) : inventoryCounts(bot);
  const canBreak = actual => unlimited || canBreakWithCarried(bot, actual);

  const cellObstacle = (entry, actual) => wantsDoubleSlab(entry.cell.item, entry.cell.properties) && singleSlabOf(actual, entry.cell.item) ? "none" : obstacleKind(actual);
  if (unlimited) await creativeSupply(ctx, "dirt");
  const planId = buildPlanId(cells), own = ownPlacementsFor(bot), previous = own.plans.get(`${dimension}:${planId}`) || null;


  const verified = [];
  ctx.verifiedBuildBlocks = verified;
  const snap = actual => ({ position: xyz(actual.position), name: actual.name, state_id: actual.stateId, properties: data(blockProps(actual)) });
  const entries = cells.map((cell, index) => ({ index, cell, key: cellKey(cell.position), pos: vec(cell.position), state: "pending", attempts: 0, failedAt: -1, reason: null }));
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  ctx.buildPlanCells = byKey;


  for (const entry of entries) if (entry.cell.half_of) { entry.lower = byKey.get(cellKey(entry.cell.half_of)); entry.lower.upper = entry; }
  const hardDeadline = started + actionTimeoutMs({ name: "build", args });
  const finishBy = () => hardDeadline - 3000;


  const shutsLight = position => grassDiesUnder(bot.blockAt(position.offset(0, 1, 0)));
  const holdsPlan = (entry, actual) => matchesBlock(actual, entry.cell.item, entry.cell.properties)
    || (!!actual && settledGround(entry.cell.item, actual.name, { covered: actual.name === "dirt" && shutsLight(entry.pos) }));



  const ownEarlier = (actual, index) => {
    const record = index.get(cellKey(actual.position));
    if (record && !sameRecordedState(record, actual)) return null;
    if (record?.source === "self_interaction") return { basis: "my_own_earlier_change", confirmed_at: record.last_seen_at };
    const mine = own.cells.get(`${dimension}:${cellKey(actual.position)}`);
    return mine && mine.name === actual.name && mine.state_id === actual.stateId ? { basis: "my_own_earlier_change", confirmed_at: mine.at } : null;
  };
  const inView = (actual, index) => { const record = actual && index.get(cellKey(actual.position)); return record?.source === "direct_view" && record.currently_visible === true && sameRecordedState(record, actual); };



  const sightOf = (eye, entry) => {
    if (typeof bot.world?.raycast !== "function") return false;
    const center = entry.pos.offset(0.5, 0.5, 0.5), far = eye.distanceTo(center);
    if (far > 12 || far < 0.5) return false;
    const hit = bot.world.raycast(eye, center.minus(eye).scaled(1 / far), far + 0.5);
    return AIR.has(bot.blockAt(entry.pos)?.name) ? !hit || eye.distanceTo(hit.intersect ?? hit.position.offset(0.5, 0.5, 0.5)) > far + 0.45 : !!hit && hit.position.equals(entry.pos);
  };
  const seenEmpty = (eye, facing, entry) => {
    const center = entry.pos.offset(0.5, 0.5, 0.5);
    return center.minus(eye).normalize().dot(facing) >= Math.cos(Math.PI / 6) && sightOf(eye, entry);
  };
  const eyeAt = node => new Vec3(Math.floor(node.x) + 0.5, Math.floor(node.y) + (bot.entity.eyeHeight || 1.62), Math.floor(node.z) + 0.5);


  const lookAtUnconfirmed = async (candidates, moveCtx = null, until = finishBy()) => {
    const seen = new Map();
    let pending = [...candidates], looks = 0, moves = 0;
    while (pending.length && looks < policy.build_check_looks && Date.now() < Math.min(until, finishBy())) {
      const first = pending.reduce((a, b) => distance(a.pos, bot.entity.position) <= distance(b.pos, bot.entity.position) ? a : b);

      if (moveCtx && moves < 2 && typeof bot.world?.raycast === "function" && !sightOf(bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0), first)) {
        moves++;
        const viewpoint = new goals.Goal();
        viewpoint.heuristic = node => Math.max(0, Math.hypot(node.x - first.pos.x, node.z - first.pos.z) - 3);
        viewpoint.isEnd = node => !nodeInFootprint(node) && sightOf(eyeAt(node), first);
        try { await goto(moveCtx, viewpoint, { dig: "none", search: { searchRadius: policy.build_route_search_blocks, thinkTimeout: policy.build_route_think_ms } }); }
        catch (error) { if (!(error instanceof ActionProblem)) throw error; }
      }
      await ctx.call(() => bot.lookAt(first.pos.offset(0.5, 0.5, 0.5), true)); looks++;
      let snapshot;
      try { snapshot = await ctx.prepareBlockKnowledge(); } catch (error) { if (error instanceof ActionProblem) break; throw error; }
      const index = knowledgeIndex(snapshot, dimension), eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
      const facing = first.pos.offset(0.5, 0.5, 0.5).minus(eye).normalize(), now = new Date().toISOString();
      for (const entry of pending) {
        const actual = bot.blockAt(entry.pos);
        if (actual && AIR.has(actual.name) ? seenEmpty(eye, facing, entry) : inView(actual, index)) seen.set(entry.key, AIR.has(actual?.name) ? now : index.get(entry.key).last_seen_at);
      }
      pending = pending.filter(entry => entry !== first && !seen.has(entry.key));
    }
    return { seen, looks };
  };



  const checkDone = async (list, moveCtx = null, until = finishBy()) => {
    const index = knowledgeIndex(ctx.getBlockKnowledge?.(), dimension), visible = [], unconfirmed = [];
    for (const entry of list) {
      entry.seenAt = null; entry.earlier = null;
      const actual = bot.blockAt(entry.pos);
      if (inView(actual, index)) { entry.viewedAt = index.get(entry.key).last_seen_at; visible.push(entry); continue; }
      if (entry.viewedAt && actual && entry.snapshot && actual.stateId === entry.snapshot.state_id && actual.name === entry.snapshot.name) { entry.seenAt = entry.viewedAt; continue; }
      const mine = actual && ownEarlier(actual, index);
      if (mine) entry.earlier = mine; else unconfirmed.push(entry);
    }
    if (!unconfirmed.length || Date.now() >= finishBy()) return 0;
    const { seen, looks } = await lookAtUnconfirmed(unconfirmed, moveCtx, until);
    for (const entry of unconfirmed) if (seen.has(entry.key)) entry.viewedAt = seen.get(entry.key);
    const final = knowledgeIndex(ctx.getBlockKnowledge?.(), dimension);
    for (const entry of [...visible, ...unconfirmed]) if (entry.viewedAt && !inView(bot.blockAt(entry.pos), final)) entry.seenAt = entry.viewedAt;
    return looks;
  };

  if (args.verify_only) {
    const differences = [], earlier = [], seenOnCheck = [];
    for (const entry of entries) {
      ctx.check();
      const actual = bot.blockAt(entry.pos);
      if (holdsPlan(entry, actual)) { entry.snapshot = snap(actual); verified.push(entry.snapshot); }
      else differences.push({ ...entry.cell, actual: blockInfo(actual), unloaded: !actual });
    }
    await checkDone(entries.filter(entry => entry.snapshot));
    verified.splice(0, verified.length, ...entries.filter(entry => entry.snapshot && !entry.earlier && !entry.seenAt).map(entry => entry.snapshot));
    for (const entry of entries) {
      if (entry.earlier) earlier.push({ position: xyz(entry.pos), item: entry.cell.item, ...entry.earlier });
      if (entry.seenAt) seenOnCheck.push({ position: xyz(entry.pos), item: entry.cell.item, seen_at: entry.seenAt });
    }
    const matching = verified.length + earlier.length + seenOnCheck.length, success = matching === cells.length;
    return result(success ? "completed" : "partial", success ? "Every checked block matches the plan." : "Some parts of the plan still need work.",
      { plan_id: planId, total: cells.length, matching, verified_blocks: verified, confirmed_earlier: earlier, seen_on_check: seenOnCheck, differences, failed: [], unattempted: 0 });
  }


  const lo = { x: Math.min(...entries.map(e => e.pos.x)), y: Math.min(...entries.map(e => e.pos.y)), z: Math.min(...entries.map(e => e.pos.z)) };
  const hi = { x: Math.max(...entries.map(e => e.pos.x)), y: Math.max(...entries.map(e => e.pos.y)), z: Math.max(...entries.map(e => e.pos.z)) };
  const flowBox = { min: { x: lo.x - 2, y: lo.y - 1, z: lo.z - 2 }, max: { x: hi.x + 2, y: hi.y + 1, z: hi.z + 2 } };
  const nodeInFootprint = node => Math.floor(node.x) >= lo.x && Math.floor(node.x) <= hi.x && Math.floor(node.z) >= lo.z && Math.floor(node.z) <= hi.z;
  const inFootprint = feet => feet.x >= lo.x && feet.x < hi.x + 1 && feet.z >= lo.z && feet.z < hi.z + 1 && feet.y >= lo.y - 1 && feet.y < hi.y + 1;



  const counts = stock(), need = {};
  const itemName = entry => cleanName(entry.cell.item);
  const supportReady = new Map();
  const hasSupport = entry => {
    if (!supportReady.has(entry.key)) supportReady.set(entry.key,
      placementFaces(bot, entry.pos, { item: itemName(entry), state: placementState(entry.cell.properties) }).length > 0);
    return supportReady.get(entry.key);
  };





  const frozenWater = (entry, actual) => itemName(entry) === "water_bucket" && actual?.name === "ice";



  const meltsInPlace = entry => {
    if (unlimited) return false;
    const below = bot.blockAt(entry.pos.offset(0, -1, 0));
    return !!below && (below.shapes?.length > 0 || below.name === "water" || below.name === "lava" || blockProps(below).waterlogged === true);
  };


  const coveredLater = entry => {
    const { x, z } = entry.pos;
    for (let y = entry.pos.y + 1; y <= hi.y; y++) {
      const above = byKey.get(cellKey({ x, y, z }));
      if (above && above.cell.item !== "air" && (itemHasCollision(bot, itemName(above)) || FLUID_CELL.test(itemName(above)))) return true;
    }
    const top = (bot.game?.minY ?? -64) + (bot.game?.height ?? 384);
    for (let y = entry.pos.y + 1; y < top; y++) {
      const block = bot.blockAt(new Vec3(x, y, z));
      if (!block) break;
      if (block.shapes?.length || block.name === "water" || block.name === "lava" || blockProps(block).waterlogged === true) return true;
    }
    return false;
  };
  for (const entry of entries) {
    const pending = checkpoint(); if (pending) await pending;
    const actual = bot.blockAt(entry.pos);
    if (!actual) { entry.reason = "unloaded"; continue; }
    if (holdsPlan(entry, actual)) { entry.state = "done"; entry.matchedAtStart = true; entry.snapshot = snap(actual); verified.push(entry.snapshot); continue; }

    if (frozenWater(entry, actual)) { entry.frozen = true; entry.kind = "natural"; entry.actual = blockInfo(actual); continue; }


    const mine = own.cells.get(`${dimension}:${entry.key}`);
    if (mine && !(mine.name === actual.name && mine.state_id === actual.stateId)) entry.changedSinceMine = true;


    if ((previous?.reverted?.[entry.key] || 0) + (entry.changedSinceMine ? 1 : 0) >= REVERTED_TRIES) { entry.state = "remaining"; entry.reason = "changed_after_placement"; entry.actual = blockInfo(actual); entry.skippedAsReverted = true; continue; }
    entry.kind = cellObstacle(entry, actual);

    if (entry.kind === "natural") entry.groundAtStart = actual.name;

    if (args.keep_ground && entry.kind === "natural" && (entry.cell.item === "air" || isNaturalTerrain(itemName(entry))) && !entry.lower) {
      entry.state = "kept"; entry.keptBecause = "keep_ground"; entry.actual = blockInfo(actual); continue;
    }
    if (entry.cell.item !== "air" && !bot.registry.itemsByName[itemName(entry)]) { entry.state = "remaining"; entry.reason = "unknown_item"; continue; }
    if (entry.cell.no_room) { entry.state = "remaining"; entry.reason = "no_room"; entry.lastError = { message: `The plan puts ${cleanName(entry.cell.no_room.item).replaceAll("_", " ")} where this ${itemName(entry).replaceAll("_", " ")}'s ${otherHalfWord(entry)} goes.` }; continue; }
    if (entry.lower) {


      if (entry.kind === "other" && !args.replace) { entry.state = "remaining"; entry.reason = "blocked_by_existing"; entry.actual = blockInfo(actual); }
      else if (entry.kind === "natural" && !canBreak(actual)) { entry.state = "remaining"; entry.reason = "no_room"; entry.actual = blockInfo(actual); }
      continue;
    }
    if (entry.cell.item === "air") {
      if (entry.kind === "liquid") { entry.state = "remaining"; entry.reason = "liquid_in_cell"; }
      else if (entry.kind === "natural" && !canBreak(actual)) { entry.state = "kept"; entry.keptBecause = "no_tool_for_this_ground"; entry.actual = blockInfo(actual); }
      else if (entry.kind === "other" && !args.replace) { entry.state = "remaining"; entry.reason = "blocked_by_existing"; entry.actual = blockInfo(actual); }
      continue;
    }
    if (entry.kind === "other" && !args.replace) { entry.state = "remaining"; entry.reason = "blocked_by_existing"; entry.actual = blockInfo(actual); continue; }
    if (entry.kind !== "natural") need[itemName(entry)] = (need[itemName(entry)] || 0) + 1;
  }

  for (const top of entries) if (top.lower && top.state === "remaining" && top.lower.state === "pending") {
    const lower = top.lower;
    lower.state = "remaining"; lower.reason = "no_room";
    lower.lastError = { message: `${top.actual?.name ? cleanName(top.actual.name).replaceAll("_", " ") : "A block"} stands where this ${itemName(lower).replaceAll("_", " ")}'s ${otherHalfWord(lower)} goes, and ${top.reason === "blocked_by_existing" ? "replace doesn't allow me to break it" : "nothing I carry breaks it"}.` };
    if (lower.kind !== "natural" && need[itemName(lower)] > 0) need[itemName(lower)]--;
  }





  const thawedBefore = previous?.thawed ?? {};
  for (const entry of entries) {
    if (!entry.frozen) continue;
    const lid = byKey.get(cellKey(entry.pos.offset(0, 1, 0))), above = bot.blockAt(entry.pos.offset(0, 1, 0));
    const covered = coveredLater(entry), lidName = lid && itemName(lid);
    let fix = null;
    if (covered && (thawedBefore[entry.key] || 0) < REVERTED_TRIES) {
      if (above && !above.shapes?.length) fix = "thaw";
      else if (lid?.state === "done" && lid.matchedAtStart && !lid.upper && !lid.lower && canBreak(above)
        && (unlimited || (counts[lidName] || 0) - (need[lidName] || 0) > 0)) fix = "reopen";
    }
    if (!fix) { entry.state = "remaining"; entry.reason = "water_froze"; entry.openToSky = !covered; continue; }
    entry.replaceGround = true;
    if (!meltsInPlace(entry)) need.water_bucket = (need.water_bucket || 0) + 1;
    if (fix === "reopen") {
      lid.state = "pending"; lid.reopen = true; lid.matchedAtStart = false; lid.snapshot = null;
      need[lidName] = (need[lidName] || 0) + 1;
    }
  }

  const spare = Object.fromEntries(Object.keys(counts).map(name => [name, counts[name] - (need[name] || 0)]));

  for (const entry of entries.filter(e => e.state === "pending" && e.kind === "natural" && !e.frozen && e.cell.item !== "air" && !e.lower).sort((a, b) => a.pos.y - b.pos.y)) {
    const actual = bot.blockAt(entry.pos), name = itemName(entry);
    if (!canBreak(actual)) { entry.state = "kept"; entry.keptBecause = "no_tool_for_this_ground"; entry.actual = blockInfo(actual); }
    else if (unlimited || (spare[name] || 0) > 0) { spare[name]--; need[name] = (need[name] || 0) + 1; entry.replaceGround = true; }
    else { entry.state = "kept"; entry.keptBecause = "no_spare_material"; entry.actual = blockInfo(actual); }
  }
  const missing = Object.fromEntries(Object.entries(need).map(([name, count]) => [name, count - (counts[name] || 0)]).filter(([, count]) => count > 0));
  const scaffold = scaffoldChoice(bot, counts, need);
  ctx.policy({ policy_id: "action.execution_bounds", thresholds: policy, reason: "build_plan_classified",
    condition: { plan_id: planId, cells: cells.length, previous_attempt: previous },
    after: { already_matching: entries.filter(e => e.matchedAtStart).length, pending: entries.filter(e => e.state === "pending").length,
      kept_natural: entries.filter(e => e.state === "kept").length, blocked: entries.filter(e => e.state === "remaining").length,
      needed: need, carried: Object.fromEntries(Object.keys(need).map(name => [name, counts[name] || 0])), missing, scaffold: scaffold?.names ?? null } });



  const scaffolds = new Map(), planScaffolds = `${dimension}:${planId}`;
  for (const piece of own.scaffolds.get(planScaffolds) ?? []) {
    const actual = bot.blockAt(piece.position);
    if (actual && actual.name === piece.name && !byKey.has(cellKey(piece.position))) scaffolds.set(cellKey(piece.position), { position: piece.position.clone() });
  }
  const fromEarlier = scaffolds.size;
  own.scaffolds.delete(planScaffolds);
  const bctx = Object.create(ctx);
  const watchScaffold = (before, after) => {
    if (!bctx.scaffoldRoute || !after?.position || !scaffold?.names.includes(after.name) || byKey.has(cellKey(after.position))) return;
    if (before && !REPLACEABLE.has(before.name)) return;
    if (bot.entity.position.distanceTo(after.position.offset(0.5, 0.5, 0.5)) <= 3) scaffolds.set(cellKey(after.position), { position: after.position.clone() });
  };
  bctx.emit = update => {
    if (update?.kind === "block_placed" && update.origin === "navigation_interaction" && update.position) scaffolds.set(cellKey(update.position), { position: vec(update.position) });
    if (update?.kind === "block_broken" && update.position) scaffolds.delete(cellKey(update.position));

    const broken = update?.kind === "block_broken" && (update.position ?? update.after?.position ?? update.before?.position);
    if (broken && byKey.has(cellKey(broken))) byKey.get(cellKey(broken)).brokeHere = true;
    if (["block_placed", "block_broken"].includes(update?.kind) && update.position) invalidateGeometry(update.position);
    return ctx.emit(update);
  };
  const pendingCell = key => byKey.get(key)?.state === "pending";

  const digCell = async position => {
    if (!unlimited) return digOne(bctx, exactBlock(position), { avoidTop: true });
    await flyToDig(bctx, position, approachRules);
    return digOne(bctx, exactBlock(position), { approach: false, avoidTop: true });
  };


  const approachRules = {
    scaffold,
    placeCost: block => block?.position && byKey.has(cellKey(block.position)) ? 1000 : 0,
    stepCost: block => block?.position && pendingCell(cellKey(block.position)) && byKey.get(cellKey(block.position)).cell.item !== "air" ? 2 : 0,
    search: { searchRadius: policy.build_route_search_blocks, thinkTimeout: policy.build_route_think_ms },
  };


  const describe = (x, y, z) => {
    const block = bot.blockAt(new Vec3(x, y, z));
    if (!block) return null;
    if (block.name === "water" || blockProps(block).waterlogged === true && !block.shapes?.length) return "water";
    if (block.name === "lava" || harmfulBlock(block)) return "blocked";
    if (!block.shapes?.length || /_(door|fence_gate)$/.test(block.name)) return "open";
    return "solid";
  };


  const exitRule = entry => {
    if (entry.cell.item === "air") return null;
    const before = outsideRegion(flowBox, describe);
    if (!before) return null;
    const me = standingCell(bot.entity.position);
    if (!before.has(cellKey(me)) && !before.has(cellKey(me.offset(0, 1, 0)))) return null;
    const solid = new Set([entry.key]);
    if (entry.upper) solid.add(entry.upper.key);
    else if (/_door$/.test(entry.cell.item)) solid.add(cellKey(entry.pos.offset(0, 1, 0)));
    const after = outsideRegion(flowBox, describe, { solid });
    const below = cellKey(entry.pos.offset(0, -1, 0));
    if (![...before].some(key => !after.has(key) && key !== entry.key && key !== below)) return null;
    return (x, y, z) => after.has(`${x},${y},${z}`);
  };

  let successes = 0, placedNow = 0, removedNow = 0, stoppedForTime = false, steppedOut = null;


  let orderHeld = 0, relaxOrder = false;

  const replacedWrong = [];

  const thawed = [], reopened = [];


  const adjusted = [], adjustFailed = [];


  const adjustEntry = async (entry, { final = false } = {}) => {
    const wants = entry.cell.adjust.filter(want => final || want.name !== "waterlogged");
    entry.adjustTried = true; if (final) entry.adjustFinal = true;
    if (!wants.length) return;
    try {
      const outcome = await adjustCell(bctx, entry.pos, wants, approachRules);
      if (outcome.clicks) adjusted.push({ position: xyz(entry.pos), item: entry.cell.item, clicks: outcome.clicks });
      if (!outcome.ok) adjustFailed.push({ position: xyz(entry.pos), item: entry.cell.item, wanted: wants, actual: blockInfo(bot.blockAt(entry.pos)) });
    } catch (error) {
      if (error instanceof ActionInterrupted || ctx.signal.aborted || error instanceof ReferenceError) throw error;
      adjustFailed.push({ position: xyz(entry.pos), item: entry.cell.item, wanted: wants, reason: error.details?.reason ?? "adjust_failed", last_error: error.message });
    }
  };


  let occupantWaitLeft = policy.build_occupant_wait_ms;
  const waitForOccupants = async () => {
    const blocked = entries.filter(entry => entry.state === "pending" && entry.reason === "occupied_by_entity" && entry.attempts < policy.build_cell_attempts);
    if (!blocked.length) return false;
    const started = Date.now();
    ctx.policy({ policy_id: "action.execution_bounds", thresholds: policy, reason: "build_waiting_for_occupants",
      condition: { cells: blocked.length, occupants: [...new Set(blocked.flatMap(entry => entry.occupants || []))] }, before: { wait_left_ms: occupantWaitLeft } });
    try {
      while (occupantWaitLeft > 0 && Date.now() < hardDeadline - policy.build_finish_reserve_ms) {
        ctx.check();
        const free = blocked.filter(entry => !entitiesInCells(bot, [entry.pos, ...(entry.upper ? [entry.upper.pos] : [])]).length);
        if (free.length) {
          for (const entry of free) { entry.reason = null; entry.occupants = null; entry.failedAt = -1; }
          return true;
        }
        const pause = Math.min(policy.build_occupant_poll_ms, occupantWaitLeft);
        await ctx.sleep(pause);
        occupantWaitLeft -= pause;
      }
      return false;
    } finally {
      ctx.policy({ policy_id: "action.execution_bounds", reason: "build_occupant_wait_ended", after: { waited_ms: Date.now() - started, wait_left_ms: occupantWaitLeft } });
    }
  };






  const NEEDS_LASTING_SUPPORT = /torch|lantern|carpet|rail|pressure_plate|candle|button|lever|sign|banner|ladder|vine|_bed$|_door$|flower|sapling|seeds|^redstone$|repeater|comparator|sand$|gravel|concrete_powder|anvil|scaffolding|^snow$|kelp|bell|dripleaf|azalea|mushroom|cactus|sugar_cane|bamboo|lichen|chain$/;
  const PROP_CHAIN_CELLS = 16, PROP_SEARCH_CELLS = 6000;
  const freeForProp = spot => { const block = bot.blockAt(spot); return !byKey.has(cellKey(spot)) && !!block && (AIR.has(block.name) || REPLACEABLE.has(block.name)) && !scaffolds.has(cellKey(spot)); };
  const tempForProp = unlimited ? "dirt" : scaffold?.names[0];
  const supportSearch = buildSupportSearch({ maxDepth: PROP_CHAIN_CELLS, maxNodes: PROP_SEARCH_CELLS, checkpoint,
    free: spot => freeForProp(new Vec3(spot.x, spot.y, spot.z)),
    canAttach: spot => placementFaces(bot, new Vec3(spot.x, spot.y, spot.z), { item: tempForProp }).length > 0 });
  function invalidateGeometry(position) {
    supportSearch.invalidate(position);
    supportReady.delete(cellKey(position));
    for (const face of Object.values(FACES)) supportReady.delete(cellKey({ x: position.x + face.x, y: position.y + face.y, z: position.z + face.z }));
  }
  const clearGeometry = () => { supportReady.clear(); supportSearch.clear(); noFlight.clear(); };




  const noFlight = new Set(), unreachedBefore = new Set(previous?.unreached ?? []);
  const forgetNoFlight = (position, opened) => {
    for (const key of noFlight) {
      const [x, y, z] = key.split(",").map(Number);
      if (Math.max(Math.abs(x - position.x), Math.abs(y - position.y), Math.abs(z - position.z)) <= (opened ? 2 : 1)) noFlight.delete(key);
    }
  };
  const changedSupport = (before, after) => {
    const position = after?.position ?? before?.position;
    if (!position) return;
    invalidateGeometry(position);
    if (noFlight.size) forgetNoFlight(position, !!before?.shapes?.length && !after?.shapes?.length);
  };


  const propChain = async entry => {
    const start = [FACES.up, FACES.north, FACES.south, FACES.east, FACES.west, FACES.down].map(face => entry.pos.plus(face));
    const path = await supportSearch.find(start);
    return path?.map(spot => new Vec3(spot.x, spot.y, spot.z));
  };
  const propUp = async () => {
    const temp = unlimited ? "dirt" : scaffold?.names[0];
    if (!temp || Date.now() > hardDeadline - policy.build_finish_reserve_ms) return false;
    for (const entry of entries) {
      const pending = checkpoint(); if (pending) await pending;
      if (Date.now() > hardDeadline - policy.build_finish_reserve_ms) return false;
      if (entry.state !== "pending" || !["needs_support", "no_standing_spot"].includes(entry.reason) || entry.cell.item === "air" || (entry.propTries || 0) >= 2 || NEEDS_LASTING_SUPPORT.test(itemName(entry))) continue;
      const chain = await propChain(entry);
      if (!chain || (!unlimited && (stock()[temp] || 0) < chain.length)) continue;
      entry.propTries = (entry.propTries || 0) + 1;
      let placed = 0;
      for (const spot of chain) {
        try {
          if (unlimited) await creativeSupply(bctx, temp);
          const result = await placeOne(bctx, { position: xyz(spot), item: temp, properties: null, face: null, replace: false }, { clear: false, approach: approachRules });
          if (!result.matches && !result.already_matches) break;
          scaffolds.set(cellKey(spot), { position: spot.clone() });
          placed++;
        } catch (error) {
          if (error instanceof ActionInterrupted || ctx.signal.aborted || error instanceof ReferenceError) throw error;
          break;
        }
      }
      if (!placed) continue;
      ctx.policy({ policy_id: "action.execution_bounds", reason: "build_temporary_support", condition: { cell: xyz(entry.pos), item: entry.cell.item },
        after: { support: xyz(chain.at(-1)), supports: placed, of: chain.length, item: temp } });

      if (placed === chain.length) { entry.reason = null; entry.failedAt = -1; entry.attempts = Math.min(entry.attempts, policy.build_cell_attempts - 1); }
      return true;
    }
    return false;
  };
  bot.on("blockUpdate", watchScaffold);
  bot.on("blockUpdate", changedSupport);
  bot.on("chunkColumnLoad", clearGeometry);
  bot.on("chunkColumnUnload", clearGeometry);
  try {
  const markDone = (entry, actual, how) => {
    entry.state = "done"; entry.snapshot = snap(actual); verified.push(entry.snapshot);
    if (how) { entry.changedNow = how; own.cells.set(`${dimension}:${entry.key}`, { name: actual.name, state_id: actual.stateId, at: new Date().toISOString() }); }
  };

  const workable = entries.some(e => e.state === "pending" && (e.cell.item === "air" || counts[itemName(e)] > 0));
  if (workable && (inFootprint(bot.entity.position) || bodyOverlapsCells(bot, bot.entity.position, entries.filter(e => e.state === "pending").map(e => e.pos)))) {
    const outside = new goals.Goal();
    outside.heuristic = node => Math.max(0, Math.min(node.x - lo.x + 1, hi.x + 1 - node.x, node.z - lo.z + 1, hi.z + 1 - node.z));
    outside.isEnd = node => node.x < lo.x || node.x > hi.x || node.z < lo.z || node.z > hi.z;
    const from = xyz(bot.entity.position);
    try { await goto(bctx, outside, { dig: "none", search: approachRules.search }); steppedOut = { from, to: xyz(bot.entity.position), ok: true }; }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; steppedOut = { from, ok: false, reason: error.message }; }
  }




  const startLooks = entries.some(entry => entry.matchedAtStart) && Date.now() < finishBy() ? await checkDone(entries.filter(entry => entry.matchedAtStart), null, Date.now() + policy.build_start_check_ms) : 0;
  const eligible = entry => entry.state === "pending" && entry.attempts < policy.build_cell_attempts && (entry.attempts === 0 || entry.failedAt < successes);
  for (;;) {
    const pending = checkpoint(); if (pending) await pending;
    if (Date.now() > hardDeadline - policy.build_finish_reserve_ms) { stoppedForTime = true; break; }
    const carried = stock(), ready = [], held = new Set(), openers = new Set(), bodies = bodiesAround(bot);
    orderHeld = 0;
    const isOpen = p => { const block = bot.blockAt(p); return !!block && (!block.shapes?.length || REPLACEABLE.has(block.name)); };
    const clearable = (entry, actual) => { const kind = obstacleKind(actual); return kind === "soft" || (kind === "natural" && (entry.replaceGround || entry.cell.item === "air" || !!entry.lower)) || (kind === "other" && !!args.replace); };



    for (const entry of entries) {
      const pending = checkpoint(); if (pending) await pending;
      if (!eligible(entry)) continue;
      const actual = bot.blockAt(entry.pos);
      if (!actual || holdsPlan(entry, actual) || !clearable(entry, actual)) continue;
      if (Object.values(FACES).some(face => isOpen(entry.pos.plus(face)))) continue;
      entry.buried = true;

      if (entry.lower ? !(eligible(entry.lower) && carried[itemName(entry.lower)] > 0) : entry.cell.item !== "air" && !(carried[itemName(entry)] > 0)) continue;
      const opener = [FACES.up, FACES.north, FACES.south, FACES.east, FACES.west].map(face => byKey.get(cellKey(entry.pos.plus(face))))
        .find(other => other?.state === "pending" && (() => { const block = bot.blockAt(other.pos); return block && clearable(other, block); })());
      if (opener) { held.add(opener.key); openers.add(opener); }
    }
    for (const entry of entries) {
      const pending = checkpoint(); if (pending) await pending;
      if (!eligible(entry)) continue;
      const actual = bot.blockAt(entry.pos);
      if (!actual) { entry.reason = "unloaded"; continue; }

      if (entry.reopen && !AIR.has(actual.name)) { entry.opening = true; ready.push(entry); continue; }
      if (holdsPlan(entry, actual)) { markDone(entry, actual, null); continue; }
      if (openers.has(entry)) { entry.opening = true; ready.push(entry); continue; }
      if (entry.buried) { entry.buried = false; entry.reason = "buried_in_ground"; continue; }
      if (noFlight.has(entry.key)) continue;
      if (held.has(entry.key)) continue;
      if (entry.lower) {




        const kind = obstacleKind(actual);
        if (!eligible(entry.lower) || !(carried[itemName(entry.lower)] > 0)) continue;
        if (kind === "none" || kind === "liquid" || !clearable(entry, actual)) continue;
        entry.clearing = true; ready.push(entry); continue;
      }
      if (entry.cell.item !== "air") {
        if (!(carried[itemName(entry)] > 0) && !(entry.frozen && meltsInPlace(entry))) { entry.reason = "missing_material"; continue; }




        if (!relaxOrder && FLUID_CELL.test(itemName(entry)) && [FACES.down, FACES.north, FACES.south, FACES.east, FACES.west]
          .some(face => { const side = byKey.get(cellKey(entry.pos.plus(face))); return side && side.cell.item !== "air" && !FLUID_CELL.test(itemName(side)) && side.state === "pending"; })) { entry.reason = "waiting_for_walls"; orderHeld++; continue; }
        if (!relaxOrder && !FLUID_CELL.test(itemName(entry))) {
          const below = byKey.get(cellKey(entry.pos.offset(0, -1, 0)));
          if (below && below.state === "pending" && FLUID_CELL.test(itemName(below))) { entry.reason = "waiting_for_fluid_below"; orderHeld++; continue; }
        }


        if (!relaxOrder && itemName(entry) === "observer") {
          const facing = (entry.cell.properties || []).find(prop => prop.name === "facing")?.value, seen = FACES[facing] && byKey.get(cellKey(entry.pos.plus(FACES[facing])));
          if (seen && seen.state === "pending" && seen.cell.item !== "air") { entry.reason = "waiting_for_watched_cell"; orderHeld++; continue; }
        }
        if (NEEDS_SOIL.test(itemName(entry))) {
          const ground = bot.blockAt(entry.pos.offset(0, -1, 0)), below = ground && byKey.get(cellKey(ground.position));
          if (ground && !SOIL.has(ground.name) && !(below && below.state === "pending")) { entry.state = "remaining"; entry.reason = "needs_soil"; entry.actual = blockInfo(ground); continue; }
        }

        if (itemHasCollision(bot, itemName(entry))) {
          const standing = entitiesInCells(bot, [entry.pos, ...(entry.upper ? [entry.upper.pos] : [])], bodies);
          if (standing.length) { entry.reason = "occupied_by_entity"; entry.occupants = occupantNames(standing); continue; }
        }
        if (!hasSupport(entry)) { entry.reason = "needs_support"; continue; }
      }
      ready.push(entry);
    }
    if (!ready.length) {


      if (await propUp()) continue;
      if (await waitForOccupants()) continue;


      if (orderHeld && !relaxOrder) { relaxOrder = true; ctx.policy({ policy_id: "action.execution_bounds", reason: "build_order_relaxed", condition: { held: orderHeld } }); continue; }
      break;
    }

    const fullCube = entry => entry.cell.item === "air" || hasFullCube({ shapes: (() => { const ids = bot.registry.blockCollisionShapes?.blocks?.[itemName(entry)]; const id = Array.isArray(ids) ? ids[0] : ids; return bot.registry.blockCollisionShapes?.shapes?.[id] || []; })() });

    const rank = entry => entry.cell.item === "air" || entry.opening || entry.clearing ? -1e6 - entry.pos.y
      : buildRank(entry.cell, { door: /_(door|fence_gate)$/.test(entry.cell.item), fullCube: fullCube(entry) }) + (unreachedBefore.has(entry.key) ? 1e5 : 0);
    const here = bot.entity.position;

    const phase = entry => entry.cell.item === "air" || entry.opening || entry.clearing ? 0 : redstonePhase(entry.cell.item);
    const firstPhase = Math.min(...ready.map(phase));


    let entry = null, best = null;
    for (const candidate of ready) {
      if (phase(candidate) !== firstPhase) continue;
      const order = { rank: rank(candidate), far: distance(candidate.pos.offset(.5, .5, .5), here) };
      if (!entry || order.rank < best.rank || (order.rank === best.rank && order.far < best.far)) { entry = candidate; best = order; }
    }
    entry.attempts++;
    let exit = null;
    try {
      if (entry.opening) {

        entry.opening = false;
        const change = await digCell(entry.pos);
        if (!change.changed && !change.already_empty) throw new ActionProblem("The server didn't confirm that the block broke.", { reason: "unconfirmed_removal" }, "unknown");
        if (entry.reopen) { entry.reopen = false; if (change.changed) reopened.push(xyz(entry.pos)); }
      } else if (entry.cell.item === "air" || entry.clearing) {
        const change = await digCell(entry.pos);
        if (!change.changed && !change.already_empty) throw new ActionProblem("The server didn't confirm that the block broke.", { reason: "unconfirmed_removal" }, "unknown");
        if (change.changed) removedNow++;

        if (entry.clearing) entry.clearing = false;
        else markDone(entry, bot.blockAt(entry.pos), change.changed ? "removed" : null);
      } else {
        const actual = bot.blockAt(entry.pos), kind = cellObstacle(entry, actual);
        if (kind === "natural" && !entry.replaceGround) { entry.state = "kept"; entry.keptBecause = "no_spare_material"; entry.actual = blockInfo(actual); continue; }
        if (kind === "other" && !args.replace) { entry.state = "remaining"; entry.reason = "blocked_by_existing"; entry.actual = blockInfo(actual); continue; }
        const clear = kind === "soft" || kind === "natural" || kind === "other";
        exit = exitRule(entry);
        const placed = await placeOne(bctx, { position: entry.cell.position, item: entry.cell.item, properties: entry.cell.properties, face: entry.cell.face, replace: clear },
          { clear, approach: { ...approachRules, allowedFeet: exit }, freshLook: !!entry.freshLook });
        const after = bot.blockAt(entry.pos);
        if (placed.already_matches) markDone(entry, after, null);
        else if (placed.matches && placed.changed) { placedNow++; entry.state = "done"; entry.changedNow = "placed";
          if (entry.frozen) thawed.push(xyz(entry.pos));
          entry.snapshot = { position: xyz(entry.pos), name: placed.actual.name, state_id: placed.actual.state_id, properties: data(placed.actual.properties) };
          verified.push(entry.snapshot); own.cells.set(`${dimension}:${entry.key}`, { name: placed.actual.name, state_id: placed.actual.state_id, at: new Date().toISOString() }); }
        else if (unlimited && placed.changed && !entry.freshLook && placed.actual?.name === bot.blockAt(entry.pos)?.name && matchesBlock(bot.blockAt(entry.pos), entry.cell.item, [])) {


          const wrong = placed.actual;
          await digOne(bctx, exactBlock(entry.pos), { approach: false });
          entry.freshLook = true; entry.state = "pending"; entry.attempts = Math.min(entry.attempts, policy.build_cell_attempts - 1); entry.failedAt = -1;
          replacedWrong.push({ position: xyz(entry.pos), item: entry.cell.item, wanted: entry.cell.properties, got: wrong?.properties });
          ctx.policy({ policy_id: "action.execution_bounds", reason: "build_replace_wrong_state", condition: { position: xyz(entry.pos), item: entry.cell.item, wanted: entry.cell.properties }, after: { got: wrong?.properties } });
        }
        else { if (placed.changed) placedNow++; entry.state = "different"; entry.actual = placed.actual; }

        const top = entry.upper;
        if (top && top.state === "pending" && entry.state === "done") {
          const now = bot.blockAt(top.pos);
          if (matchesBlock(now, top.cell.item, top.cell.properties)) {
            if (entry.changedNow) bctx.blockOutput.confirmBlock(blockInfo(now), "block_change_after_placement");
            markDone(top, now, entry.changedNow ? "placed" : null);
          }
        }


        if (entry.state === "done" && entry.cell.adjust?.length) await adjustEntry(entry);
      }
      successes++;
    } catch (error) {
      if (error instanceof ActionInterrupted || ctx.signal.aborted || error instanceof ReferenceError) throw error;
      ctx.check();
      const reason = error instanceof ActionProblem ? error.details?.reason || "placement_failed" : "placement_failed";
      entry.failedAt = successes; entry.reason = (entry.cell.item === "air" || entry.clearing) && reason === "placement_failed" ? "removal_failed" : reason;
      entry.lastError = { message: error.message, ...(error instanceof ActionProblem ? {} : { diagnostics: { name: error.name, message: error.message } }) };
      if (reason === "occupied_by_entity") entry.occupants = (error.details?.entities || []).map(entity => entity.username ?? entity.name ?? "someone");
      if (["blocked_by_existing", "unknown_item", "door_facing", "needs_facing", "no_room"].includes(reason) || error?.status === "unknown") entry.state = "remaining";

      if (exit && ["no_standing_spot", "needs_height"].includes(reason)) entry.reason = "would_enclose_me";

      if (reason === "no_standing_spot" && error.details?.no_route === true) noFlight.add(entry.key);


      if (itemName(entry) === "water_bucket" && bot.blockAt(entry.pos)?.name === "ice") { entry.state = "remaining"; entry.reason = "water_froze"; entry.openToSky = !coveredLater(entry); }

      if (entry.reopen) {
        entry.reopen = false;
        const now = bot.blockAt(entry.pos), below = byKey.get(cellKey(entry.pos.offset(0, -1, 0)));
        if (holdsPlan(entry, now)) markDone(entry, now, null);
        if (below?.frozen && below.state === "pending") { below.state = "remaining"; below.reason = "water_froze"; below.openToSky = false; }
      }
      ctx.policy({ policy_id: "action.execution_bounds", thresholds: policy, reason: "build_cell_deferred",
        condition: { position: xyz(entry.pos), item: entry.cell.item, attempt: entry.attempts, failure: entry.reason, feet: xyz(bot.entity.position),
          route: error.details?.route ? { status: error.details.route.path_result?.status ?? null, error: error.details.route.diagnostics?.name ?? null } : null },
        after: { retry_after_other_progress: entry.state === "pending" && entry.attempts < policy.build_cell_attempts, global_stop: false } });
    }
  }



  const scaffoldReport = { placed: scaffolds.size - fromEarlier, ...(fromEarlier ? { from_earlier_build: fromEarlier } : {}), removed: 0, left: [] };
  const leftBy = scaffolds.size ? [...scaffolds.values()] : [];
  const leaveArea = async () => {
    if (!(placedNow + removedNow > 0 || scaffolds.size) || !(scaffolds.size || bot.entity.position.y > lo.y + 1.5 || inFootprint(bot.entity.position))) return;
    const ground = new goals.Goal();
    ground.heuristic = node => Math.max(0, Math.min(node.x - lo.x + 1, hi.x + 1 - node.x, node.z - lo.z + 1, hi.z + 1 - node.z)) + Math.max(0, node.y - lo.y - 1);
    ground.isEnd = node => !nodeInFootprint(node) && node.y <= lo.y + 2 && !scaffolds.has(cellKey({ x: Math.floor(node.x), y: Math.floor(node.y) - 1, z: Math.floor(node.z) }));
    try { await goto(bctx, ground, { dig: "none", search: approachRules.search }); }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; ctx.policy({ policy_id: "action.execution_bounds", reason: "build_leave_area_failed", condition: { message: error.message } }); }
  };


  for (const entry of entries) {
    if (entry.state !== "done" || !entry.cell.adjust?.length || entry.adjustFinal || Date.now() > hardDeadline - policy.build_finish_reserve_ms) continue;
    if (entry.adjustTried && !entry.cell.adjust.some(want => want.name === "waterlogged")) continue;
    await adjustEntry(entry, { final: true });
  }


  if (unlimited) for (const piece of [...leftBy].sort((a, b) => b.position.y - a.position.y)) {
    const actual = bot.blockAt(piece.position);
    if (!actual || AIR.has(actual.name) || byKey.has(cellKey(piece.position)) || Date.now() > finishBy()) continue;
    try {
      await approachPlacement(bctx, { target: piece.position, faces: ownFaces(bot, piece.position), noBody: [piece.position], ...approachRules, build: true });
      const change = await digOne(bctx, exactBlock(piece.position, actual.name), { approach: false });
      if (change.changed) { scaffoldReport.removed++; scaffolds.delete(cellKey(piece.position)); leftBy.splice(leftBy.indexOf(piece), 1); }
    } catch (error) { if (error instanceof ActionInterrupted || ctx.signal.aborted || error instanceof ReferenceError) throw error; }
  }

  if (unlimited && bot.physics?.gravity === 0) {
    bot.creative.stopFlying();
    for (let i = 0; i < 60 && !bot.entity.onGround; i++) await ctx.sleep(50);
  }
  await leaveArea();
  for (const piece of leftBy.sort((a, b) => b.position.y - a.position.y)) {
    const actual = bot.blockAt(piece.position);
    if (!actual || AIR.has(actual.name) || byKey.has(cellKey(piece.position))) { scaffolds.delete(cellKey(piece.position)); continue; }
    if (Date.now() > finishBy()) { scaffoldReport.left.push(xyz(piece.position)); continue; }
    try {
      const change = await digOne(bctx, exactBlock(piece.position, actual.name));
      if (change.changed) scaffoldReport.removed++; else scaffoldReport.left.push(xyz(piece.position));
    } catch (error) {
      if (error instanceof ActionInterrupted || ctx.signal.aborted) throw error;
      scaffoldReport.left.push(xyz(piece.position));
    }
  }


  if (leftBy.length) await leaveArea();

  for (const entry of entries) if (entry.state === "done") {
    const actual = bot.blockAt(entry.pos);

    if (!holdsPlan(entry, actual)) { entry.state = "remaining"; entry.reason = "changed_after_placement"; entry.actual = blockInfo(actual); own.cells.delete(`${dimension}:${entry.key}`); }

    if (entry.state === "remaining" && frozenWater(entry, actual)) { entry.reason = "water_froze"; entry.openToSky = !coveredLater(entry); }
  }

  const looks = Date.now() < finishBy() ? await checkDone(entries.filter(entry => entry.state === "done" && !entry.changedNow), bctx) : 0;
  const doneEntries = entries.filter(entry => entry.state === "done");
  verified.splice(0, verified.length, ...doneEntries.filter(entry => !entry.earlier && !entry.seenAt).map(entry => entry.snapshot));
  const confirmedEarlier = doneEntries.filter(entry => entry.earlier).map(entry => ({ position: xyz(entry.pos), item: entry.cell.item, ...entry.earlier }));
  const seenOnCheck = doneEntries.filter(entry => entry.seenAt).map(entry => ({ position: xyz(entry.pos), item: entry.cell.item, seen_at: entry.seenAt }));
  const kept = entries.filter(entry => entry.state === "kept").map(entry => ({ position: xyz(entry.pos), item: entry.cell.item, reason: "kept_natural_terrain", because: entry.keptBecause, actual: entry.actual }));

  for (const entry of entries) if (entry.lower && entry.state === "pending") {
    if (entry.lower.state === "different") { entry.state = "different"; entry.actual = blockInfo(bot.blockAt(entry.pos)); }
    else if (entry.lower.state !== "done") entry.reason = "other_half_not_placed";
  }
  const differences = entries.filter(entry => entry.state === "different").map(entry => ({ ...entry.cell, actual: entry.actual, unloaded: false }));
  const remaining = entries.filter(entry => ["pending", "remaining"].includes(entry.state)).map(entry => ({ position: xyz(entry.pos), item: entry.cell.item,
    reason: entry.state === "pending" && stoppedForTime && entry.reason == null ? "not_attempted_time" : entry.reason || (stoppedForTime ? "not_attempted_time" : "placement_failed"),
    attempts: entry.attempts, ...(entry.lower ? { half_of: xyz(entry.lower.pos) } : {}), ...(entry.lastError ? { last_error: entry.lastError.message } : {}), ...(entry.actual ? { actual: entry.actual } : {}),
    ...(entry.reason === "occupied_by_entity" && entry.occupants?.length ? { occupied_by: entry.occupants } : {}),
    ...(entry.reason === "water_froze" ? { open_to_sky: !!entry.openToSky } : {}) }));
  const stillMissing = {}, carriedNow = stock();
  for (const entry of remaining) if (entry.item !== "air" && !entry.half_of && entry.reason !== "water_froze") stillMissing[cleanName(entry.item)] = (stillMissing[cleanName(entry.item)] || 0) + 1;
  for (const name of Object.keys(stillMissing)) { stillMissing[name] -= carriedNow[name] || 0; if (stillMissing[name] <= 0) delete stillMissing[name]; }
  const matching = doneEntries.length;
  const meNow = standingCell(bot.entity.position), region = outsideRegion(flowBox, describe);
  const outsideBox = meNow.x < flowBox.min.x || meNow.x > flowBox.max.x || meNow.z < flowBox.min.z || meNow.z > flowBox.max.z;
  const endedWithExit = outsideBox ? true : region ? region.has(cellKey(meNow)) || region.has(cellKey(meNow.offset(0, 1, 0))) : null;
  const reverted = { ...(previous?.reverted || {}) };
  for (const entry of entries) if ((entry.reason === "changed_after_placement" && !entry.skippedAsReverted) || entry.changedSinceMine) reverted[entry.key] = (reverted[entry.key] || 0) + 1;
  const thawedCount = { ...thawedBefore };
  for (const position of thawed) thawedCount[cellKey(position)] = (thawedCount[cellKey(position)] || 0) + 1;
  own.plans.set(`${dimension}:${planId}`, { finished_at: new Date().toISOString(), remaining: remaining.length, kept: kept.length, reverted, ...(noFlight.size ? { unreached: [...noFlight] } : {}),
    ...(Object.keys(thawedCount).length ? { thawed: thawedCount } : {}) });


  const dugGround = { count: 0, by_block: {}, left_open: 0 };
  for (const entry of entries) {
    if (!entry.groundAtStart || !entry.brokeHere) continue;
    const now = bot.blockAt(entry.pos);
    if (!now || now.name === entry.groundAtStart) continue;
    dugGround.count++; dugGround.by_block[entry.groundAtStart] = (dugGround.by_block[entry.groundAtStart] || 0) + 1;
    if (AIR.has(now.name) && entry.cell.item !== "air") dugGround.left_open++;
  }
  const status = !remaining.length && !differences.length ? "completed" : placedNow + removedNow + matching + dugGround.count > 0 ? "partial" : "failed";
  return result(status, buildMessage({ total: cells.length, matching, placedNow, removedNow, kept: kept.length, remaining, missing: stillMissing, dug: dugGround, thawed: thawed.length, reopened: reopened.length }), {
    plan_id: planId, ...(previous ? { previous_attempt: previous } : {}),
    total: cells.length, matching, placed: placedNow, check_looks_at_start: startLooks, removed: removedNow, dug_ground: dugGround, already_matching: entries.filter(entry => entry.matchedAtStart).length,
    verified_blocks: verified, confirmed_earlier: confirmedEarlier, seen_on_check: seenOnCheck, check_looks: looks,
    differences, kept_natural_terrain: kept, remaining, missing_materials: stillMissing, adjusted, adjust_failed: adjustFailed, replaced_wrong_state: replacedWrong,
    ...(thawed.length || reopened.length ? { frozen_water_refilled: thawed, reopened_over_frozen_water: reopened } : {}),
    scaffold: { ...scaffoldReport, left: [...scaffoldReport.left] }, ended_with_way_out: endedWithExit, ...(steppedOut ? { stepped_out_first: steppedOut } : {}),
    failed: remaining.filter(entry => entry.attempts > 0), unattempted: remaining.filter(entry => entry.attempts === 0).length,
  });
  } finally {
    bot.removeListener("blockUpdate", watchScaffold);
    bot.removeListener("blockUpdate", changedSupport);
    bot.removeListener("chunkColumnLoad", clearGeometry);
    bot.removeListener("chunkColumnUnload", clearGeometry);
    if (unlimited && bot.physics?.gravity === 0) bot.creative.stopFlying();

    const standing = [...scaffolds.values()].map(piece => ({ position: piece.position.clone(), name: bot.blockAt(piece.position)?.name }))
      .filter(piece => piece.name && !AIR.has(piece.name));
    if (standing.length) own.scaffolds.set(planScaffolds, standing);
  }
}






const countBy = (list, key) => list.reduce((counts, entry) => { const k = key(entry); counts[k] = (counts[k] || 0) + 1; return counts; }, {});





function surveySite(bot, cells) {
  const keys = new Set(cells.map(cell => cellKey(cell.position)));
  const lo = { x: Infinity, y: Infinity, z: Infinity }, hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const { position: p } of cells) for (const axis of ["x", "y", "z"]) { lo[axis] = Math.min(lo[axis], p[axis]); hi[axis] = Math.max(hi[axis], p[axis]); }

  let groundInCells = 0, groundInEmpty = 0, bottom = 0, overOpen = 0;
  for (const cell of cells) {
    const position = vec(cell.position), actual = bot.blockAt(position);
    const covered = () => grassDiesUnder(bot.blockAt(position.offset(0, 1, 0)));

    const frozen = actual?.name === "ice" && wantedBlockName(cell.item) === "water";
    if (actual && !frozen && isNaturalTerrain(actual.name) && actual.name !== wantedBlockName(cell.item) && !settledGround(cell.item, actual.name, { covered: actual.name === "dirt" && covered() })) groundInCells++;
    if (position.y !== lo.y) continue;
    bottom++;
    const below = bot.blockAt(position.offset(0, -1, 0));
    if (below && (AIR.has(below.name) || below.name === "water" || below.name === "lava")) overOpen++;
  }

  if ((hi.x - lo.x + 1) * (hi.y - lo.y + 1) * (hi.z - lo.z + 1) <= 200000)
    for (let x = lo.x; x <= hi.x; x++) for (let y = lo.y; y <= hi.y; y++) for (let z = lo.z; z <= hi.z; z++)
      if (!keys.has(`${x},${y},${z}`) && isNaturalTerrain(bot.blockAt(new Vec3(x, y, z))?.name)) groundInEmpty++;
  return { ground_in_cells: groundInCells, ground_in_empty_cells: groundInEmpty, lowest_cells: bottom, lowest_cells_over_air_or_water: overOpen };
}
function siteText(site, keepGround) {
  const parts = [];
  if (site.ground_in_cells) parts.push(`${site.ground_in_cells} of its cells held natural ground${keepGround ? ", which I keep where the schematic asks for ground and replace elsewhere" : " that the build replaces"}`);
  if (site.ground_in_empty_cells) parts.push(`${site.ground_in_empty_cells} cells it leaves empty hold natural ground I don't clear`);
  if (site.lowest_cells_over_air_or_water) parts.push(`${site.lowest_cells_over_air_or_water} of its ${site.lowest_cells} lowest cells are over air or water`);
  return parts.length ? ` At this spot, before I started: ${parts.join("; ")}.` : " At this spot, before I started, no natural ground was in the way and every lowest cell had something under it.";
}
handlers.build_schematic = async (ctx, args) => {

  const source = ctx.schematics, shelf = source.kind === "shelf", where = shelf ? "the player has given me" : "the schematics folder has";
  if (!args.file) {
    const files = await source.list(), count = `${files.length} schematic${files.length === 1 ? "" : "s"}`;
    const message = shelf ? files.length ? `The player has given me ${count}.` : "The player hasn't given me a schematic yet; they can drop a .litematic file into the Aro app."
      : files.length ? `The schematics folder has ${count}.` : "The schematics folder has no .litematic files yet.";
    return done(message, { files });
  }
  let schematic;
  try { schematic = await source.load(args.file); }
  catch (error) { throw new ActionProblem(`I couldn't read that schematic: ${error.message}`, { file: args.file, reason: "unreadable_schematic" }); }
  if (!schematic) throw new ActionProblem(`There's no schematic by that name; ${where} these.`, { file: args.file, reason: "no_such_schematic", files: (await source.list()).map(file => file.name) });
  const { cells: planCells, skipped, built_as: builtAs } = schematicCells(schematic, ctx.bot.registry);
  const about = { file: schematic.file, size: schematic.size, blocks: planCells.length, materials: countBy(planCells, cell => cell.item), left_out: skipped,
    ...(Object.keys(builtAs).length ? { built_as_vanilla: builtAs } : {}), minecraft_data_version: schematic.data_version };
  if (!args.origin) return done(`${schematic.file} is ${schematic.size.x} by ${schematic.size.z} blocks and ${schematic.size.y} high, with ${planCells.length} blocks to place. Give an origin to build it.`, about);
  let cells;
  try { cells = expandBlueprint({ origin: args.origin, rotation: args.rotation, cells: planCells, parts: [] }, SCHEMATIC_MAX_CELLS); }
  catch (error) { throw new ActionProblem("That schematic is too large or has invalid geometry for one job.", { ...about, diagnostics: { message: error.message } }); }
  if (!cells.length) throw new ActionProblem("That schematic has no blocks I can place.", about);

  const own = ownPlacementsFor(ctx.bot), firstCall = !own.plans.has(`${ctx.bot.game?.dimension}:${buildPlanId(cells)}`);
  const site = firstCall ? surveySite(ctx.bot, cells) : null;
  const built = await buildCells(ctx, { ...args, cells: [], parts: [] }, cells);
  const d = built.details;
  const reasons = countBy(d.remaining, entry => entry.reason);
  return result(built.status, `${built.message}${site ? siteText(site, !!args.keep_ground) : ""}`, {
    ...about, origin: xyz(args.origin), rotation: args.rotation, plan_id: d.plan_id, ...(site ? { site } : {}), total: d.total, matching: d.matching, placed: d.placed, removed: d.removed, already_matching: d.already_matching,
    remaining: d.remaining.length, remaining_by_reason: reasons, remaining_examples: d.remaining.slice(0, 8),
    occupied_by: countBy(d.remaining.flatMap(entry => entry.occupied_by || []), name => name),
    different: d.differences.length, different_examples: d.differences.slice(0, 5).map(entry => ({ position: xyz(entry.position), item: entry.item, properties: entry.properties, actual: entry.actual })),
    kept_natural_terrain: d.kept_natural_terrain.length, dug_ground: d.dug_ground, missing_materials: d.missing_materials, scaffold: d.scaffold, ended_with_way_out: d.ended_with_way_out,
    adjusted: d.adjusted.length, adjust_failed: d.adjust_failed.slice(0, 8), replaced_wrong_state: d.replaced_wrong_state.length,
    ...(d.frozen_water_refilled ? { frozen_water_refilled: d.frozen_water_refilled.length, reopened_over_frozen_water: d.reopened_over_frozen_water.length } : {}),
  });
};

handlers.equip = async (ctx, args) => {
  if (args.item) {
    const item = await equip(ctx, args.item, args.destination);
    const slot = ctx.bot.getEquipmentDestSlot?.(args.destination);
    const actual = args.destination === "hand" ? ctx.bot.heldItem : slot != null ? ctx.bot.inventory.slots[slot] : null;
    return result(actual?.type === item.type ? "completed" : "unknown", actual?.type === item.type ? "I equipped that item." : "I tried to equip it, but couldn't confirm the equipment change.", { destination: args.destination, item: itemInfo(actual) });
  }
  const bot = ctx.bot;
  const slot = args.destination === "hand" ? 36 + bot.quickBarSlot : bot.getEquipmentDestSlot?.(args.destination);
  if (slot == null) throw new ActionProblem("That equipment slot isn't available here.");
  if (!bot.inventory.slots[slot]) return done("That equipment slot is already empty.");


  const empty = (bot.inventory.slots || []).findIndex((item, index) => index >= 9 && index < 45 && index !== slot && !item);
  if (empty < 0) throw new ActionProblem("I need an empty inventory slot before I can put that equipment away safely.");
  await ctx.call(() => bot.moveSlotItem(slot, empty));
  await syncInventory(ctx);
  return result(bot.inventory.slots[slot] ? "unknown" : "completed", "I put that equipment back into my inventory.", { destination: args.destination, moved_to_slot: empty });
};
handlers.drop = async (ctx, args) => {


  const holding = () => (ctx.bot.currentWindow || ctx.bot.inventory)?.selectedItem;
  if (holding()) await ctx.call(() => settledCursor(ctx.bot));
  if (holding()) throw new ActionProblem("An item is still held on my inventory cursor and my inventory has no free slot for it, so I can't throw items right now.", { reason: "cursor_occupied", cursor: itemInfo(holding()) });
  if (ctx.bot.currentWindow) await closeWindow(ctx, ctx.bot.currentWindow);
  const item = pickItem(ctx, args.item);
  const before = inventoryCounts(ctx.bot);
  if (args.toward) await ctx.call(() => ctx.bot.lookAt(vec(args.toward), true));
  const available = args.item.slot != null ? item.count : inventoryItems(ctx.bot).filter(entry => entry.type === item.type && entry.metadata === item.metadata).reduce((sum, entry) => sum + entry.count, 0);
  const count = Math.min(args.count, available);
  await ctx.call(() => ctx.bot.transfer({ window: ctx.bot.inventory, itemType: item.type, metadata: item.metadata, ...(args.item.slot != null ? { nbt: item.nbt } : {}), count, sourceStart: args.item.slot != null ? item.slot : ctx.bot.inventory.inventoryStart, sourceEnd: args.item.slot != null ? item.slot + 1 : ctx.bot.inventory.inventoryEnd, destStart: -999, destEnd: -998 }));
  await syncInventory(ctx);
  const delta = inventoryDelta(before, ctx.bot), dropped = -(delta[item.name] || 0);
  return result(dropped >= args.count ? "completed" : dropped > 0 ? "partial" : "unknown", dropped > 0 ? "I dropped the items right here." : "I tried to drop them, but couldn't confirm the inventory change.", { item: item.name, requested: args.count, dropped, inventory_changes: delta });
};
function windowInventorySlot(window, inventorySlot) {
  if (inventorySlot >= 9 && inventorySlot < 36) return window.inventoryStart + inventorySlot - 9;
  if (inventorySlot >= 36 && inventorySlot < 45) return window.inventoryStart + 27 + inventorySlot - 36;
  throw new ActionProblem("That equipped or crafting slot isn't available for a container transfer.");
}
handlers.transfer = createTransferHandler({ openTarget, closeWindow, syncInventory, inventoryCounts, inventoryDelta, blockInfo, ActionProblem, ActionInterrupted });
handlers.creative_take = createCreativeTakeHandler({ syncInventory, inventoryCounts, inventoryDelta, ActionProblem });
function interactionSnapshot(ctx, target) {
  const entity = target?.entity_id != null ? ctx.bot.entities?.[target.entity_id] : null;
  const block = target?.position ? ctx.bot.blockAt(vec(target.position)) : null;
  return { counts: inventoryCounts(ctx.bot), block: blockInfo(block), metadata: data(entity?.metadata), entity_ids: new Set(Object.keys(ctx.bot.entities || {})), food: ctx.bot.food, health: ctx.bot.health, vehicle_id: ctx.bot.vehicle?.id ?? null };
}
const FACE_NUMBERS = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 };
const bucketFluid = name => name === "lava_bucket" ? "lava" : name === "powder_snow_bucket" ? "powder_snow" : /_bucket$/.test(name) && name !== "milk_bucket" ? "water" : null;
function bucketShapes(block, collecting) {
  const properties = blockProps(block);
  const source = collecting && (["water", "lava"].includes(block.name) && Number(properties.level) === 0 || properties.waterlogged === true);
  if (collecting && block.name === "powder_snow") return [[0, 0, 0, 1, 1, 1]];
  if (source) return [...(block.shapes || []), [0, 0, 0, 1, 8 / 9, 1]];
  if (block.shapes?.length) return block.shapes;




  return AIR.has(block.name) || ["water", "lava"].includes(block.name) ? [] : [[0, 0, 0, 1, 1, 1]];
}
function bucketRay(bot, eye, direction, collecting) {
  return bot.world.raycast(eye, direction, 4.5, (candidate, iterator) => {
    const hit = iterator.intersect(bucketShapes(candidate, collecting), candidate.position);
    if (!hit || distance(eye, hit.pos) > 4.5 + 1e-6) return false;
    candidate.face = hit.face; candidate.intersect = hit.pos;
    return true;
  });
}
function prepareBucket(ctx, block, args) {
  const item = ctx.bot.heldItem.name, collecting = item === "bucket", properties = blockProps(block);
  if (collecting && !(["water", "lava"].includes(block.name) && Number(properties.level) === 0 || block.name === "powder_snow" || properties.waterlogged === true))
    throw new ActionProblem("I need to point the empty bucket at a fluid source or powder snow; that block isn't a source I can collect.", { target: blockInfo(block), interaction_sent: false });
  if (typeof ctx.bot.world?.raycast !== "function") throw new ActionProblem("I can't check where this bucket would reach until the nearby world is loaded.", { interaction_sent: false });
  const eye = ctx.bot.entity.position.offset(0, ctx.bot.entity.eyeHeight || 1.62, 0);
  const faces = args.face ? [args.face] : Object.keys(FACES).sort((a, b) => distance(eye, block.position.offset(.5, .5, .5).plus(FACES[a].scaled(.5))) - distance(eye, block.position.offset(.5, .5, .5).plus(FACES[b].scaled(.5))));


  const candidates = faces.flatMap(face => bucketShapes(block, collecting).map(shape => {
    const cursor = new Vec3((shape[0] + shape[3]) / 2, (shape[1] + shape[4]) / 2, (shape[2] + shape[5]) / 2);
    const axis = ["x", "y", "z"].find(name => FACES[face][name] !== 0), index = ["x", "y", "z"].indexOf(axis);
    cursor[axis] = shape[index + (FACES[face][axis] > 0 ? 3 : 0)];
    return { point: block.position.plus(cursor), face };
  }));
  let selected, lastHit;
  for (const candidate of candidates) {
    const direction = candidate.point.minus(eye);
    if (!direction.norm()) continue;
    const hit = bucketRay(ctx.bot, eye, direction.normalize(), collecting); lastHit = hit;
    if (!hit || !hit.position.equals(block.position) || candidate.face && hit.face !== FACE_NUMBERS[candidate.face]) continue;
    selected = { ...candidate, face: Object.keys(FACE_NUMBERS).find(name => FACE_NUMBERS[name] === hit.face), contact: xyz(hit.intersect) }; break;
  }
  if (!selected) throw new ActionProblem("I can't reach that face with the bucket from here. I need a different angle before using it.", { target: blockInfo(block), requested_face: args.face, blocking_block: blockInfo(lastHit), interaction_sent: false });
  const fluid = collecting ? properties.waterlogged === true ? "water" : block.name : bucketFluid(item);
  const waterlogging = !collecting && fluid === "water" && properties.waterlogged === false;
  const position = collecting || waterlogging ? block.position : block.position.plus(FACES[selected.face]);
  const expected = ctx.bot.blockAt(position);
  if (!expected) throw new ActionProblem("I can't check the spot where the bucket would empty until that block is loaded.", { expected_position: xyz(position), interaction_sent: false });
  if (!collecting && !waterlogging && !REPLACEABLE.has(expected.name)) throw new ActionProblem("There isn't an empty or replaceable space on that side for the bucket to empty into.", { expected_position: xyz(position), blocking_block: blockInfo(expected), interaction_sent: false });
  return { kind: collecting ? "collect" : "place", fluid, item, position, before: blockInfo(expected), before_output: ctx.blockOutput.project(blockInfo(expected)), waterlogging, aim: selected, eye };
}
function verifyBucket(ctx, intent) {
  const actual = ctx.bot.blockAt(intent.position), properties = blockProps(actual);
  const source = actual?.name === intent.fluid && (!["water", "lava"].includes(intent.fluid) || Number(properties.level) === 0);
  const atTarget = intent.kind === "collect" ? intent.before.properties?.waterlogged === true ? properties.waterlogged === false : actual != null && actual.name !== intent.fluid : intent.waterlogging ? properties.waterlogged === true : source;
  const changed = !!actual && (actual.name !== intent.before.name || actual.stateId !== intent.before.state_id);
  return { kind: intent.kind, fluid: intent.fluid, expected_position: xyz(intent.position), before: intent.before_output, after: blockInfo(actual), changed, location_confirmed: atTarget, aim: { face: intent.aim.face, contact: intent.aim.contact } };
}



const PLANTED_BLOCK = {
  wheat_seeds: "wheat", beetroot_seeds: "beetroots", carrot: "carrots", potato: "potatoes",
  melon_seeds: "melon_stem", pumpkin_seeds: "pumpkin_stem", torchflower_seeds: "torchflower_crop",
  pitcher_pod: "pitcher_crop", sweet_berries: "sweet_berry_bush", cocoa_beans: "cocoa", glow_berries: "cave_vines",

  bamboo: ["bamboo_sapling", "bamboo"],
};
function itemPlacementIntent(ctx, block, face) {
  const item = ctx.bot.heldItem?.name;
  const expected = [PLANTED_BLOCK[item] || (ctx.bot.registry.blocksByName[item] ? item : [])].flat();
  if (!expected.length) return null;
  return { item, expected, cells: [block.position, block.position.plus(face)].map(position => {
    const before = blockInfo(ctx.bot.blockAt(position));
    return { position, before, before_output: ctx.blockOutput.project(before) };
  }) };
}
function confirmedItemPlacements(ctx, intent, delta) {


  const consumed = delta[intent?.item] < 0, creative = creativeMode(ctx.bot);
  if (!intent || !(consumed || creative)) return [];
  const basis = consumed ? "item_consumed_and_target_block_changed" : "creative_target_block_changed";
  return intent.cells.flatMap(cell => {
    const after = blockInfo(ctx.bot.blockAt(cell.position));
    if (!cell.before || !after || !intent.expected.includes(after.name) || cell.before.name === after.name) return [];
    ctx.blockOutput.confirmBlock(after, basis);
    const effect = { before: cell.before_output, after, changed: true, basis };
    ctx.emit({ kind: "block_placed", position: xyz(cell.position), item: intent.item,
      before: cell.before_output, actual: after, changed: true, matches: true, basis: effect.basis });
    return [effect];
  });
}





const tillLabel = name => String(name || "block").replace(/_/g, " ");


function readTilling(ctx, block, face, { targetOnly = false } = {}) {
  const above = ctx.bot.blockAt(block.position.offset(0, 1, 0));
  const plan = planTilling({ target: { name: block.name, position: xyz(block.position) }, above: above ? { name: above.name, position: xyz(above.position) } : null, face });
  if (plan.action === "refuse" && !(targetOnly && ["blocked_above", "above_unloaded"].includes(plan.reason))) throw new ActionProblem(plan.message, { reason: plan.reason, target: blockInfo(block),
    ...(plan.blocking ? { blocking_name: above.name, blocking_block: blockInfo(above) } : {}), interaction_sent: false });
  return plan;
}




async function clearAboveForTilling(ctx, plan) {
  const name = plan.clear.name;
  let change;

  try { change = await digOne(ctx, exactBlock(plan.clear.position, name), { approach: true, equip_best_tool: false }); }
  catch (error) {
    if (!(error instanceof ActionProblem)) throw error;
    throw new ActionProblem(`I needed to clear the ${tillLabel(name)} on top before tilling, but couldn't: ${error.message}`, { ...error.details, reason: error.details?.reason === "out_of_reach" ? "out_of_reach" : "clear_failed", blocking_block: plan.clear, interaction_sent: false });
  }
  if (!change.changed) throw new ActionProblem(`I broke at the ${tillLabel(name)} on top, but the server didn't confirm it was gone, so I didn't till.`, { reason: "clear_unconfirmed", blocking_block: plan.clear, interaction_sent: false });
  return { name, position: plan.clear.position };
}
async function tillingResult(ctx, args, tilling, before, beforeOutput) {
  const read = () => ctx.bot.blockAt(vec(args.target.position));

  for (let i = 0; i < 10 && read()?.name !== tilling.plan.becomes; i++) await ctx.sleep(100);
  const actual = read(), after = blockInfo(actual), delta = inventoryDelta(before.counts, ctx.bot);
  const common = { inventory_changes: delta, block_before: beforeOutput, block_after: after, interaction_sent: true };
  const cleared = tilling.cleared ? { cleared_above: tilling.cleared } : {};
  if (actual?.name !== tilling.plan.becomes) {
    if (after) ctx.blockOutput.confirmBlock(after, "block_read_after_use");
    return result("unknown", `I clicked the ${tillLabel(tilling.target)} with the hoe${tilling.cleared ? ` after clearing the ${tillLabel(tilling.cleared.name)} on top` : ""}, but it is still ${actual ? tillLabel(actual.name) : "not loaded"}, so the tilling didn't take.`,
      { ...common, reason: "not_confirmed", tilling: { target: tilling.target, expected: tilling.plan.becomes, actual: actual?.name ?? null, ...cleared } });
  }
  ctx.blockOutput.confirmBlock(after, "block_change_after_use");
  const lead = `I ${tilling.cleared ? `cleared the ${tillLabel(tilling.cleared.name)} on top and ` : ""}tilled the ${tillLabel(tilling.target)} into ${tillLabel(tilling.plan.becomes)}.`;
  if (tilling.plan.becomes !== "farmland") return done(`${lead}${tilling.plan.drops ? ` It dropped ${tillLabel(tilling.plan.drops)}.` : ""} Use the hoe on it again to make farmland.`, { ...common, tilling: { target: tilling.target, became: actual.name, ...cleared } });
  const hydration = farmlandHydration((x, y, z) => ctx.bot.blockAt(new Vec3(x, y, z)), actual.position);
  return done(`${lead} New farmland starts dry; ${hydration.summary}.`, { ...common, tilling: { target: tilling.target, became: actual.name, ...cleared,
    hydration: hydration.summary, water_in_range: hydration.water_in_range, nearest_water: hydration.nearest_water, ...(hydration.unloaded_cells ? { unloaded_cells: hydration.unloaded_cells } : {}) } });
}


handlers.use = async (ctx, args) => {
  const watch = { messages: null };
  try { return await useOnce(ctx, args, watch); }
  finally { watch.messages?.dispose(); }
};
async function useOnce(ctx, args, watch) {
  if (args.item) {
    try { await equip(ctx, args.item); }
    catch (error) {
      if (error instanceof ActionProblem && isHoe(cleanName(args.item.name))) throw new ActionProblem(`I don't have the ${tillLabel(cleanName(args.item.name))} to till with.`, { ...error.details, reason: "no_hoe", interaction_sent: false });
      throw error;
    }
  }
  let before = interactionSnapshot(ctx, args.target);
  let beforeOutput = ctx.blockOutput.project(before.block);


  const readAtClick = () => { before = interactionSnapshot(ctx, args.target); beforeOutput = ctx.blockOutput.project(before.block); };
  let bucketIntent = null, placementIntent = null, tilling = null, idleHoe = null, bedUse = false, clicked = null;
  if (args.target) {
    requireTarget(args.target);
    if (args.target.entity_id != null) {
      const entity = await approachEntity(ctx, args.target);
      ctx.check(); ctx.bot.setControlState("sneak", args.sneak);
      ctx.batchItems?.toolUse();
      await ctx.call(() => ctx.bot.activateEntity(entity));
    } else {
      let block = blockAt(ctx, args.target);
      const bucket = /(^bucket$|_bucket$)/.test(ctx.bot.heldItem?.name || "") && ctx.bot.heldItem?.name !== "milk_bucket";


      const hoe = !bucket && isHoe(ctx.bot.heldItem?.name) && isTillable(block.name);
      if (!bucket && !hoe && isHoe(ctx.bot.heldItem?.name)) idleHoe = ctx.bot.heldItem.name;


      bedUse = !bucket && /_bed$/.test(block.name) && !(args.sneak && ctx.bot.heldItem) && overworld(ctx.bot);
      if (!bucket && /_bed$/.test(block.name) && !(args.sneak && ctx.bot.heldItem) && !overworld(ctx.bot))
        throw new ActionProblem("A bed explodes when used outside the Overworld, so I didn't click it. To set one off on purpose, away from players, use bed_blast.", { reason: "bed_explodes_here", dimension: ctx.bot.game?.dimension ?? null });

      const early = hoe ? readTilling(ctx, block, args.face || "up", { targetOnly: true }) : null;
      if (bucket && ["water", "lava"].includes(block.name)) {
        if (distance(ctx.bot.entity.position, block.position) > 4) await goto(ctx, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 3));
        block = blockAt(ctx, args.target);
      } else if (hoe) {

        if (early.action === "clear_then_till") tilling = { cleared: await clearAboveForTilling(ctx, early) };
        try { block = await approachBlock(ctx, args.target); }
        catch (error) {
          if (error instanceof ActionProblem && !error.details?.reason) error.details = { ...error.details, reason: "out_of_reach", interaction_sent: false };
          throw error;
        }
      } else if (bedUse) block = await approachBed(ctx, args.target);
      else block = await approachBlock(ctx, args.target);
      if (hoe) {
        tilling = { target: block.name, plan: readTilling(ctx, block, args.face || "up"), cleared: tilling?.cleared ?? null };
        if (tilling.plan.action === "clear_then_till") {
          tilling.cleared = await clearAboveForTilling(ctx, tilling.plan);
          block = blockAt(ctx, args.target);
          tilling.plan = readTilling(ctx, block, args.face || "up");
          if (tilling.plan.action !== "till") throw new ActionProblem(`I cleared the ${tillLabel(tilling.cleared.name)}, but the space above still isn't open, so I didn't till.`, { reason: "blocked_above", cleared_above: tilling.cleared, interaction_sent: false });
        }
      }
      ctx.check(); ctx.bot.setControlState("sneak", args.sneak);
      const face = FACES[args.face || "up"];

      const cursor = new Vec3(0.5, 0.5, 0.5);
      if (bucket) {
        bucketIntent = prepareBucket(ctx, block, args);
        await ctx.call(() => ctx.bot.lookAt(bucketIntent.aim.point, true));
        await aimSent(ctx);


        const rechecked = prepareBucket(ctx, blockAt(ctx, args.target), args);
        if (distance(rechecked.eye, bucketIntent.eye) > .02 || !rechecked.position.equals(bucketIntent.position) || rechecked.aim.face !== bucketIntent.aim.face || !rechecked.aim.point.equals(bucketIntent.aim.point)) throw new ActionProblem("My view of that bucket target changed before I could use it. I need to line it up again.", { interaction_sent: false });

        bucketIntent = rechecked; readAtClick();
        ctx.check(); ctx.bot.activateItem();
      } else {
        await ctx.call(() => ctx.bot.lookAt(block.position.plus(cursor), true));
        placementIntent = itemPlacementIntent(ctx, block, face);
        readAtClick();
        clicked = block.name;
        watch.messages = watchBedUse(ctx.bot);
        ctx.batchItems?.toolUse();
        await ctx.call(() => ctx.bot.activateBlock(block, face, cursor));
      }
    }
  } else {
    if (!ctx.bot.heldItem) throw new ActionProblem("My hand is empty, so there's nothing to use.");
    ctx.check(); ctx.bot.setControlState("sneak", args.sneak); ctx.bot.activateItem();
  }
  await ctx.sleep(Math.max(250, args.hold_ms));
  if (ctx.bot.usingHeldItem) { ctx.check(); ctx.bot.deactivateItem(); }
  ctx.check(); ctx.bot.setControlState("sneak", false);
  if (bucketIntent) {
    for (let i = 0; i < 5 && !verifyBucket(ctx, bucketIntent).location_confirmed; i++) await ctx.sleep(100);
    const effect = verifyBucket(ctx, bucketIntent), delta = inventoryDelta(before.counts, ctx.bot);
    const inventoryConfirmed = (delta[bucketIntent.item] || 0) < 0 && (delta[bucketIntent.kind === "collect" ? `${bucketIntent.fluid}_bucket` : "bucket"] || 0) > 0;


    const creativeConfirmed = creativeMode(ctx.bot) && (bucketIntent.kind === "collect"
      ? (delta[`${bucketIntent.fluid}_bucket`] || 0) > 0 || effect.location_confirmed : effect.location_confirmed && effect.changed);



    const confirmed = inventoryConfirmed && (bucketIntent.kind === "collect" || effect.location_confirmed) || creativeConfirmed;
    if (confirmed && effect.after) ctx.blockOutput.confirmBlock(effect.after, "bucket_inventory_and_target_receipt");
    return result(confirmed ? "completed" : inventoryConfirmed ? "partial" : "unknown", confirmed ? bucketIntent.kind === "collect" ? effect.location_confirmed ? "I filled the bucket from that source and checked that exact spot." : effect.after ? "I filled the bucket from that source. The source is still present when I check it; it may have refilled." : "I filled the bucket from that source, but that spot is no longer loaded for a second check." : "I emptied the bucket and checked the exact spot where it went." : inventoryConfirmed ? "The bucket changed in my hand, but I couldn't confirm the intended change at that exact spot." : "I used the bucket, but couldn't confirm the intended change at that spot.", { inventory_changes: delta, bucket_effect: { ...effect, inventory_confirmed: inventoryConfirmed, ...(creativeConfirmed ? { creative_confirmed: true } : {}) }, block_before: beforeOutput, block_after: interactionSnapshot(ctx, args.target).block, interaction_sent: true });
  }
  if (tilling) return tillingResult(ctx, args, tilling, before, beforeOutput);

  if (bedUse) await waitUntil(ctx, () => bedUseSettled({ bedKey: watch.messages.bedKey, sleeping: ctx.bot.isSleeping }), BED_USE_POLICY.answer_wait_ms);
  const after = interactionSnapshot(ctx, args.target);
  const delta = inventoryDelta(before.counts, ctx.bot);
  const blockEffects = confirmedItemPlacements(ctx, placementIntent, delta);
  const blockChanged = !!before.block && JSON.stringify(before.block) !== JSON.stringify(after.block);
  if (blockChanged && after.block) ctx.blockOutput.confirmBlock(after.block, "block_change_after_use");
  const metadataChanged = before.metadata != null && JSON.stringify(before.metadata) !== JSON.stringify(after.metadata);
  const focus = args.target ? (args.target.entity_id != null ? ctx.bot.entities?.[args.target.entity_id]?.position : args.target.position) : ctx.bot.entity.position;
  const spawned = Object.entries(ctx.bot.entities || {}).filter(([id, entity]) => !before.entity_ids.has(id) && entity.position && focus && distance(entity.position, focus) <= 8).map(([, entity]) => entityInfo(entity, ctx.bot));
  const confirmed = Object.keys(delta).length || blockEffects.length || blockChanged || metadataChanged || spawned.length || before.vehicle_id !== after.vehicle_id;
  let status = confirmed ? "completed" : "unknown", message = confirmed ? "I used the item and saw a change in the world." : "I made the interaction, but I couldn't tell whether it took effect.";
  const extra = {};
  if (bedUse) {
    const bed = bedUseOutcome({ spawnSet: watch.messages.spawnSet, bedKey: watch.messages.bedKey, sleeping: !!ctx.bot.isSleeping });
    extra.bed = { spawn_point: bed.spawn_point, lying_down: bed.lying_down, server_message_keys: watch.messages.keys };
    if (bed.reason) extra.reason = bed.reason;
    if (bed.status) { status = bed.status; message = `I clicked the bed. ${bed.sentence}`; }
    else message = `${message} ${bed.sentence}`;
  } else if (watch.messages?.spawnSet) {

    status = "completed"; message = "I used it, and the server set my spawn point here."; extra.spawn_point = "set";
  } else if (idleHoe && status === "unknown") message = `${message} ${hoeIdleSentence(idleHoe, clicked)}`;
  return result(status, message, { inventory_changes: delta, block_before: beforeOutput, block_after: after.block, ...extra,
    ...(blockEffects.length ? { block_effects: blockEffects } : {}), entity_metadata_changed: metadataChanged, spawned_entities: spawned, interaction_sent: true, note: "Feeding is not confirmation of a later birth; item use is not confirmation that a tame, leash, hit or ignition succeeded unless the corresponding change was observed." });
}


const CONSUME_POLICY = Object.freeze({ settle_ms: 1000, finish_ms: 2500, drinks: ["potion", "milk_bucket", "ominous_bottle"] });
handlers.consume = async (ctx, args) => {
  const before = inventoryCounts(ctx.bot), food = ctx.bot.food, saturation = ctx.bot.foodSaturation;
  const item = await equip(ctx, args.item);
  const used = () => (inventoryDelta(before, ctx.bot)[item.name] || 0) < 0;


  const changed = () => used() || creativeMode(ctx.bot) && (ctx.bot.food !== food || ctx.bot.foodSaturation !== saturation);
  try {
    await ctx.call(() => ctx.bot.consume());





    await waitUntil(ctx, used, CONSUME_POLICY.finish_ms);
  }
  catch (error) {
    if (error instanceof ActionInterrupted || ctx.signal.aborted) throw error;


    if (/food is full/i.test(String(error?.message))) throw new ActionProblem("I'm full, so I can't eat that now.", { reason: "food_full", item: item.name, food_before: food });
    if (!/timed out/i.test(String(error?.message))) throw error;

    if (!await waitUntil(ctx, changed, CONSUME_POLICY.settle_ms)) {
      if (!ctx.bot.registry?.foodsByName?.[item.name] && !CONSUME_POLICY.drinks.includes(item.name)) throw new ActionProblem("That isn't something I can eat or drink.", { reason: "not_consumable", item: item.name });
      throw new ActionProblem("I started eating or drinking it, but it didn't finish.", { reason: "consume_unfinished", item: item.name, food_before: food, food_after: ctx.bot.food });
    }
  }
  await waitUntil(ctx, changed, CONSUME_POLICY.settle_ms);
  const delta = inventoryDelta(before, ctx.bot), confirmed = changed();
  return result(confirmed ? "completed" : "unknown", confirmed ? "I ate or drank that item." : "I tried to consume it, but couldn't confirm the change.", { inventory_changes: delta, food_before: food, food_after: ctx.bot.food, saturation_before: saturation ?? null, saturation_after: ctx.bot.foodSaturation ?? null });
};


function recipeShortfall(bot, recipe, executions) {
  if (!Array.isArray(recipe?.delta)) return null;
  const carried = inventoryCounts(bot), need = new Map();
  for (const entry of recipe.delta) if (entry.count < 0) {
    const name = bot.registry.items[entry.id]?.name;
    if (name) need.set(name, (need.get(name) || 0) - entry.count * executions);
  }
  return [...need].map(([name, count]) => ({ name, need: count, carried: carried[name] || 0, missing: Math.max(0, count - (carried[name] || 0)) }))
    .filter(entry => entry.missing > 0);
}

function recipeExecutionsCarried(bot, recipe) {
  if (!Array.isArray(recipe?.delta)) return Infinity;
  const carried = inventoryCounts(bot), per = new Map();
  for (const entry of recipe.delta) if (entry.count < 0) {
    const name = bot.registry.items[entry.id]?.name;
    if (name) per.set(name, (per.get(name) || 0) - entry.count);
  }
  return Math.min(Infinity, ...[...per].map(([name, count]) => Math.floor((carried[name] || 0) / count)));
}





async function craftIntermediates(ctx, args, recipe, makes) {
  const shortfall = recipeShortfall(ctx.bot, recipe, args.executions);
  if (!shortfall?.length) return { made: [], missing: [] };
  const plan = craftPlan({ registry: ctx.bot.registry, inventory: inventoryItems(ctx.bot), item: cleanName(args.item), count: args.executions * makes,
    selectedTable: args.station ? xyz(args.station) : null, knownStations: await knownCraftStations(ctx), origin: xyz(ctx.bot.entity.position) });
  const steps = (plan.steps || []).filter(step => step.do === "craft" && step.item !== cleanName(args.item) && step.item !== "crafting_table");
  if (plan.status !== "ready" || !steps.length || steps.some(step => step.grid !== "2x2"))
    return { made: [], missing: plan.status === "ready" ? [] : (plan.missing || []).map(({ name, count }) => ({ name, count })), shortfall };
  const made = [];
  for (const step of steps) {
    const id = ctx.bot.registry.itemsByName[step.item]?.id;
    const uses = new Set(step.uses.map(use => use.name));
    const options = id == null ? [] : ctx.bot.recipesFor(id, null, 1, null);
    const chosen = options.find(option => (option.delta || []).filter(entry => entry.count < 0).every(entry => uses.has(ctx.bot.registry.items[entry.id]?.name))) ?? options[0];
    if (!chosen) throw new ActionProblem(`I needed to make ${step.item.replaceAll("_", " ")} first, but couldn't from what I carry.`, { reason: "intermediate_unavailable", intermediate: step, made });


    const before = inventoryCounts(ctx.bot), perExecution = step.makes / step.executions;
    let craftingError = null, settlement = { stable: true }, returned = { complete: true };
    for (let done = 0; done < step.executions; done++) {
      const stepBefore = inventoryCounts(ctx.bot);
      try { await ctx.call(() => ctx.bot.craft(chosen, 1, null)); }
      catch (error) { if (error instanceof ActionInterrupted) throw error; craftingError = error; }
      settlement = await settleCraftingInventory(ctx);
      returned = settlement.stable ? await returnCraftingInputs(ctx) : { complete: false, reason: "inventory_still_changing" };
      if (craftingError || !settlement.stable || !returned.complete || (inventoryDelta(stepBefore, ctx.bot)[step.item] || 0) < perExecution) break;
    }
    const count = inventoryDelta(before, ctx.bot)[step.item] || 0;
    if (craftingError || !settlement.stable || !returned.complete || count < step.makes)
      throw new ActionProblem(`I started making the ${step.item.replaceAll("_", " ")} I needed first, but couldn't confirm it, so I stopped before the ${cleanName(args.item).replaceAll("_", " ")}.`,
        { reason: "intermediate_unconfirmed", intermediate: step, made, made_this_step: count, inventory_settlement: settlement, returned_materials: returned,
          ...(craftingError ? { diagnostics: { message: craftingError.message } } : {}) }, made.length || count ? "partial" : "unknown");
    made.push({ item: step.item, count, executions: step.executions });
    ctx.emit({ kind: "intermediate_crafted", item: step.item, executions: step.executions, made: count });
  }
  return { made, missing: [] };
}
const madeSentence = made => made.length ? ` First I made ${made.map(entry => `${entry.count} ${entry.item.replaceAll("_", " ")}`).join(" and ")} for it.` : "";
const missingWords = missing => missing.map(entry => `${entry.missing ?? entry.count} ${entry.name.replaceAll("_", " ")}`).join(", ");
handlers.craft = async (ctx, args) => {
  if (hasCraftingInputs(ctx.bot)) {
    const settlement = await settleCraftingInventory(ctx);
    const returned = settlement.stable ? await returnCraftingInputs(ctx) : { complete: false };
    if (!returned.complete) return result("unknown", "I still have materials in my crafting grid or hand. I couldn't safely put them away, so I haven't started another recipe.", { executions: 0, requested_executions: args.executions, inventory_settlement: settlement, returned_materials: returned, ...craftingRemainder(ctx.bot) });
  }
  const started = inventoryCounts(ctx.bot);
  let found = recipes(ctx, args.item, args.station), station = null;


  const intended = found.available[args.recipe_index] ?? found.with_table[args.recipe_index] ?? (found.available.length || found.with_table.length ? null : found.all[0]);
  const first = intended ? await craftIntermediates(ctx, args, intended, intended.result?.count || 1) : { made: [], missing: [] };
  if (first.made.length) found = recipes(ctx, args.item, args.station);

  if (!args.station && !found.available[args.recipe_index] && found.with_table.length) {
    station = await chooseStation(ctx, ["crafting_table"], "a crafting table");
    found = recipes(ctx, args.item, station.position);
  }
  const context = { ...craftingContext(found), ...(station ? { station_auto_selected: true, station_choice: station } : {}) };
  const missing = first.missing?.length ? first.missing : first.shortfall || [];

  if (!found.available[args.recipe_index]) throw new ActionProblem(missing.length ? `I don't have enough to make that: I'm missing ${missingWords(missing)}.`
    : context.unavailable_reason === "requires_explicit_crafting_table_station" ? "That recipe needs a crafting table, and I couldn't select one." : "I don't have that recipe available in the selected grid with what I'm carrying.",
  { available: found.available.map((entry, index) => recipeInfo(ctx, entry, index)), crafting_context: context, ...(missing.length ? { missing } : {}), ...(first.made.length ? { intermediates: first.made } : {}) },
  first.made.length ? "partial" : "failed");
  const selected = found.available[args.recipe_index], before = started;

  const planned = Math.min(args.executions, recipeExecutionsCarried(ctx.bot, selected));
  if (found.table) found.table = await approachBlock(ctx, exactBlock(found.table.position, "crafting_table"));
  const expectedOutput = selected.delta?.filter(entry => entry.id === found.item.id).reduce((sum, entry) => sum + entry.count, 0) || selected.result.count;
  let executions = 0;
  for (let attempt = 0; attempt < planned; attempt++) {

    const stepBefore = inventoryCounts(ctx.bot);
    let craftingError = null;
    try {
      await ctx.call(() => ctx.bot.craft(selected, 1, found.table));
    } catch (error) {
      if (error instanceof ActionInterrupted) throw error;
      craftingError = error;
    }
    const settlement = await settleCraftingInventory(ctx);


    const settledOutput = inventoryDelta(stepBefore, ctx.bot)[found.item.name] || 0;
    const confirmedOutput = settlement.stable ? settledOutput : 0;
    const confirmed = settlement.stable && confirmedOutput >= expectedOutput;
    const returned = settlement.stable ? await returnCraftingInputs(ctx) : { complete: false, reason: "inventory_still_changing" };
    const observedOutput = inventoryDelta(stepBefore, ctx.bot)[found.item.name] || 0;
    if (confirmed) executions++;
    if (craftingError || !confirmed || !settlement.stable || !returned.complete) {
      return result(executions || first.made.length ? "partial" : "unknown", !settlement.stable ? "My inventory is still changing, so I can't yet confirm how much of this crafting step finished. I stopped before trying more crafting." : returned.complete ? "I checked what reached my inventory and put away the remaining materials, but couldn't confirm the whole crafting request. I stopped before trying more crafting." : "I checked what reached my inventory, but some crafting materials still need attention. I stopped before trying more crafting.", { executions, requested_executions: args.executions, unconfirmed_attempt: confirmed ? null : attempt + 1, expected_output_per_execution: expectedOutput, confirmed_carried_output_this_attempt: confirmedOutput, observed_carried_output_this_attempt: observedOutput, inventory_changes: inventoryDelta(before, ctx.bot), inventory_settlement: settlement, returned_materials: returned, personal_crafting_grid: craftingRemainder(ctx.bot).grid, cursor: itemInfo(ctx.bot.inventory?.selectedItem), crafting_context: context, ...(first.made.length ? { intermediates: first.made } : {}), ...(craftingError ? { diagnostics: { message: craftingError.message } } : {}) });
    }
    ctx.emit({ kind: "recipe_executed", item: found.item.name, executions, confirmed_carried_output: confirmedOutput });
  }
  const delta = inventoryDelta(before, ctx.bot);
  const where = station?.use === "placed_carried" ? " I put down the crafting table I carry for it." : station ? " I used the nearest crafting table I know." : "";
  const extra = { ...(first.made.length ? { intermediates: first.made } : {}) };
  if (planned < args.executions) {
    const short = recipeShortfall(ctx.bot, selected, args.executions - executions) || [];
    return result("partial", `I made it ${executions} of the ${args.executions} times asked; for the rest I'm missing ${missingWords(short) || "materials"}.${madeSentence(first.made)}${where}`,
      { executions, requested_executions: args.executions, inventory_changes: delta, crafting_context: context, missing: short, reason: "missing_materials", ...extra });
  }
  return done(`I finished the selected crafting steps and confirmed the items in my inventory.${madeSentence(first.made)}${where}`, { executions, requested_executions: args.executions, inventory_changes: delta, crafting_context: context, ...extra });
};
handlers.smelt = async (ctx, args) => {
  const input = pickItem(ctx, args.input), fuel = args.fuel ? pickItem(ctx, args.fuel) : null;
  const selectedSlots = new Map([[input, input.slot], ...(fuel ? [[fuel, fuel.slot]] : [])]);
  if (args.input_count > input.count && args.input.slot != null) throw new ActionProblem("That input stack doesn't contain enough items.");
  if (args.fuel_count && !fuel) throw new ActionProblem("I need to know which fuel to put in the furnace.");
  const before = inventoryCounts(ctx.bot);

  const station = args.target ? null : await chooseStation(ctx, furnacesFor(input.name), "a furnace for that");
  const furnace = await openTarget(ctx, station ? exactBlock(station.position, station.name) : args.target, "openFurnace");

  for (const [role, there, item, count] of [["input", furnace.inputItem(), input, args.input_count], ["fuel", furnace.fuelItem(), fuel, args.fuel_count]]) {
    const problem = furnaceLoadProblem({ role, there, item, count });
    if (problem) throw new ActionProblem(problem.message, { reason: problem.reason, [`${role}_in_furnace`]: itemInfo(there), room: problem.room });
  }



  const leftover = itemInfo(furnace.outputItem());
  if (leftover) {
    const carried = furnace.slots.slice(furnace.inventoryStart, furnace.inventoryEnd);
    const room = carried.some(item => !item) ? Infinity : carried.filter(item => item.type === leftover.type && item.metadata === leftover.metadata)
      .reduce((total, item) => total + (item.stackSize ?? 64) - item.count, 0);
    if (room < leftover.count) throw new ActionProblem("The furnace still holds output from an earlier load, and I have no room to take it out.", { output: leftover });
    await ctx.call(() => furnace.takeOutput());
    await syncInventory(ctx, furnace);
    ctx.emit({ kind: "furnace_output", item: leftover, from_earlier_load: true });
  }
  let inputLoaded = false;
  const putSelected = async (item, selector, count, destSlot) => {
    const mapped = selector.slot == null ? null : windowInventorySlot(furnace, selectedSlots.get(item));
    try { await ctx.call(() => ctx.bot.transfer({ window: furnace, itemType: item.type, metadata: item.metadata, ...(mapped != null ? { nbt: item.nbt } : {}), count, sourceStart: mapped ?? furnace.inventoryStart, sourceEnd: mapped != null ? mapped + 1 : furnace.inventoryEnd, destStart: destSlot, destEnd: destSlot + 1 })); }
    catch (error) {



      if (!/destination full/.test(error?.message)) throw error;
      const returned = await returnTransferCursor(ctx, furnace, [furnace.inventoryStart, furnace.inventoryEnd], mapped);
      const slotName = destSlot ? "fuel" : "input";
      throw new ActionProblem(`${inputLoaded ? `I put the ${input.name.replaceAll("_", " ")} in, but the` : "The"} furnace's ${slotName} slot had no room for the ${item.name.replaceAll("_", " ")}${returned ? ", so I put it back in my inventory" : ""}.`, { reason: `${slotName}_slot_full`, [`${slotName}_in_furnace`]: itemInfo(furnace.slots[destSlot]), cursor_returned: returned }, inputLoaded ? "partial" : "failed");
    }
  };
  await putSelected(input, args.input, args.input_count, 0);
  inputLoaded = true;
  if (fuel && args.fuel_count) await putSelected(fuel, args.fuel, args.fuel_count, 1);
  await syncInventory(ctx, furnace);
  ctx.emit({ kind: "furnace_loaded", input: input.name, input_count: args.input_count, fuel: fuel?.name ?? null });
  let output = null;
  if (args.output_count) {
    while ((furnace.outputItem()?.count || 0) < args.output_count) {
      ctx.check();
      if (!furnace.inputItem() && !furnace.outputItem()) throw new ActionProblem("The furnace stopped without producing the expected output.", { inventory_changes: inventoryDelta(before, ctx.bot) }, "partial");
      await ctx.sleep(200);
    }
    output = await ctx.call(() => furnace.takeOutput());
    await syncInventory(ctx, furnace);
    ctx.emit({ kind: "furnace_output", item: itemInfo(output) });
  }
  await closeWindow(ctx, furnace);
  const earlier = leftover ? `First I took out ${leftover.count} ${leftover.name.replaceAll("_", " ")} left from an earlier load. ` : "";
  const where = station?.use === "placed_carried" ? ` I put down the ${station.name.replaceAll("_", " ")} I carry for it.` : "";
  return done(earlier + (args.output_count ? "I collected the furnace output." : "I loaded the furnace. It can keep working while I do something else.") + where, { output: itemInfo(output), ...(leftover ? { earlier_output: leftover } : {}), input_remaining: itemInfo(furnace.inputItem()), fuel_remaining: itemInfo(furnace.fuelItem()), output_remaining: itemInfo(furnace.outputItem()), inventory_changes: inventoryDelta(before, ctx.bot), ...(station ? { station_choice: station } : {}) });
};

function fleeDependencies(ctx, deadline) {
  return { resolve: target => entityAt(ctx, target), locate: target => positionOf(ctx, target), goto,
    isRouteProblem: error => error instanceof ActionProblem, fail: (message, details) => new ActionProblem(message, details, "failed"), deadline };
}
handlers.combat = async (ctx, args) => {


  const limit = actionTimeoutMs({ name: "combat", args }), deadline = Date.now() + limit - Math.min(FLEE_POLICY.finish_reserve_ms, limit * 0.2);
  let opponent = null;
  const outcome = await runCombat(ctx, args, {
    resolve: target => {
      opponent = attackableEntityAt(ctx, target);
      checkNemesisAttack(ctx, opponent, { equipWeapon: args.equip_weapon });
      return opponent;
    },
    beforeStrike: target => checkNemesisAttack(ctx, target),
    navigation,
    flee: (fleeCtx, fleeArgs) => runFlee(fleeCtx, fleeArgs, fleeDependencies(fleeCtx, deadline)) });
  if (outcome.details?.reason !== "target_died" || ctx.origin === "defensive_combat" || !opponent?.position) return outcome;
  const loot = await pickUpKillDrops(ctx, opponent.position.clone(), deadline);
  return { ...outcome, message: `${outcome.message} ${loot.sentence}`.trim(), details: { ...outcome.details, loot: loot.details } };
};

async function pickUpKillDrops(ctx, at, deadline) {
  const bot = ctx.bot, policy = COMBAT_LOOT_POLICY, began = Date.now(), before = inventoryCounts(bot), walked = [];
  const near = () => Object.values(bot.entities || {}).filter(entity => isDroppedItemEntity(entity) && entity.isValid !== false
    && entity.position && entity.position.distanceTo(at) <= policy.radius_blocks);

  const visited = entity => walked.some(entry => entry.entity_id === entity.id && distance(entry.position, entity.position) < 1);
  const danger = () => threatAwareness(bot).some(value => value.immediate);
  await ctx.sleep(policy.spawn_grace_ms);
  let stopped = null;
  while (Date.now() - began < policy.max_ms && walked.length < policy.max_drops) {
    if (danger()) { stopped = "hostile_nearby"; break; }
    if (Date.now() >= deadline - policy.pickup_wait_ms) { stopped = "time_limit"; break; }
    const drops = near().sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    if (!drops.length) break;
    const next = drops.find(entity => !withinPickupReach(bot, entity) && !visited(entity));
    if (!next) {

      await waitUntil(ctx, () => !near().some(entity => withinPickupReach(bot, entity)), policy.pickup_wait_ms);
      if (near().every(entity => visited(entity) || withinPickupReach(bot, entity))) break;
      continue;
    }
    const entry = { entity_id: next.id, position: xyz(next.position), arrived: true };
    walked.push(entry);
    try { await goto(ctx, new goals.GoalBlock(next.position.x, next.position.y, next.position.z), { dig: "none", max_drop: MOVEMENT_POLICY.default_max_drop_blocks }); }
    catch (error) { if (!(error instanceof ActionProblem)) throw error; entry.arrived = false; }
  }
  await waitUntil(ctx, () => !near().some(entity => withinPickupReach(bot, entity)), policy.pickup_wait_ms);
  const gained = Object.entries(inventoryDelta(before, bot)).filter(([, count]) => count > 0);
  const left = near().map(entity => ({ entity_id: entity.id, dropped_item: droppedItemInfo(entity), position: xyz(entity.position) }));
  const words = list => list.map(([name, count]) => `${count} ${name.replaceAll("_", " ")}`).join(", ");
  const sentence = (gained.length ? `I picked up what it dropped: ${words(gained)}.` : "")
    + (left.length ? ` ${left.length} dropped item${left.length === 1 ? " is" : "s are"} still on the ground nearby${stopped === "hostile_nearby" ? " because a hostile mob is close" : stopped === "time_limit" ? " because my time for this fight ran out" : ""}.` : "");
  return { sentence: sentence.trim(), details: { picked_up: Object.fromEntries(gained), left, walked, ...(stopped ? { stopped } : {}), seconds: +((Date.now() - began) / 1000).toFixed(1) } };
}



const ARROW_ARC_BLOCKS = 12;
async function arrowArc(ctx, args, item) {
  const bot = ctx.bot, entity = args.target?.entity_id != null ? bot.entities?.[args.target.entity_id] : null;
  if (item.name !== "bow" || (args.draw_ms ?? 0) < 1000 || args.aim_offset || !entity?.position) return null;
  const eye = () => ({ x: bot.entity.position.x, y: bot.entity.position.y + (bot.entity.eyeHeight || 1.62), z: bot.entity.position.z });
  const target = { x: entity.position.x, y: entity.position.y + (entity.height || 2) / 2, z: entity.position.z };
  if (entity.name !== "end_crystal" && Math.hypot(target.x - eye().x, target.y - eye().y, target.z - eye().z) <= ARROW_ARC_BLOCKS) return null;
  const blockAt = position => bot.blockAt(position);


  const points = entity.name === "end_crystal" ? [0.9, 0.6, 0.3, 0].map(up => ({ ...target, y: target.y + up })) : [target];

  const hit = entity.name === "end_crystal" ? 1 : undefined;
  const aimFrom = () => { let first = null; for (const point of points) { const aim = aimArrow(eye(), point, blockAt, { hit }); if (!aim.reason) return aim; first ??= aim; } return first; };
  let arc = aimFrom();
  if (!arc.reason) return arc;
  const spot = points.map(point => shootingSpot(blockAt, bot.entity.position, point, { hit })).find(Boolean);
  if (!spot) throw new ActionProblem(arc.reason === "blocked" ? `Something stops the arrow from here and from every spot near me${arc.blocked_by?.name === "iron_bars" ? ": iron bars cage it" : ""}.` : "That's too far for an arrow.",
    { reason: arc.reason === "blocked" ? "no_clear_shot" : "out_of_range", blocked_by: arc.blocked_by ?? null });
  await goto(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z));
  arc = aimFrom();
  if (arc.reason) throw new ActionProblem("I moved to shoot from a clearer spot, but the arrow still couldn't get through.", { reason: "no_clear_shot", blocked_by: arc.blocked_by ?? null, moved_to: { x: spot.x, y: spot.y, z: spot.z } });
  return { ...arc, moved_to: { x: spot.x, y: spot.y, z: spot.z } };
}
handlers.shoot = async (ctx, args) => {
  const checkPlayer = () => {
    if (!ctx.bot.nemesis || args.target?.entity_id == null) return;
    try { checkNemesisAttack(ctx, entityAt(ctx, args.target), { melee: false }); }
    catch (error) { ctx.cancelCharge(); throw error; }
  };
  checkPlayer();
  const item = await equip(ctx, args.item), before = inventoryCounts(ctx.bot);
  if (!/(bow$|snowball$|egg$|ender_pearl$|splash_potion$|lingering_potion$|trident$|wind_charge$)/.test(item.name)) throw new ActionProblem("That item isn't a supported aimed projectile.");
  if ((item.name === "bow" && args.draw_ms < 150) || (item.name === "trident" && args.draw_ms < 500)) throw new ActionProblem("That weapon needs a short draw before I can release a shot.", { minimum_draw_ms: item.name === "bow" ? 150 : 500 });
  const arc = await arrowArc(ctx, args, item);
  if (arc) ctx.lastArc = { yaw: +arc.yaw.toFixed(3), pitch: +arc.pitch.toFixed(3), flight_ticks: arc.ticks, miss_blocks: arc.miss_blocks, ...(arc.moved_to ? { moved_to: arc.moved_to } : {}) };
  const aim = () => arc ? ctx.call(() => ctx.bot.look(arc.yaw, arc.pitch, true)) : faceTarget(ctx, args.target, args.aim_offset);
  await aim();
  await aimSent(ctx);
  const oldEntities = new Set(Object.keys(ctx.bot.entities || {}));
  ctx.check(); checkPlayer(); ctx.bot.activateItem();
  if (args.draw_ms) {
    await ctx.sleep(args.draw_ms);
    await aim();
    await aimSent(ctx);
    ctx.check(); checkPlayer(); ctx.bot.deactivateItem();
    if (item.name === "crossbow") { await ctx.sleep(100); ctx.check(); checkPlayer(); ctx.bot.activateItem(); }
  }


  if (ctx.bot.usingHeldItem) { ctx.check(); ctx.bot.deactivateItem(); }
  await ctx.sleep(250);
  const spawned = Object.entries(ctx.bot.entities || {}).filter(([id]) => !oldEntities.has(id)).map(([, current]) => entityInfo(current, ctx.bot));
  const delta = inventoryDelta(before, ctx.bot);
  const expectedProjectiles = /bow$/.test(item.name) ? new Set(["arrow", "spectral_arrow", "firework_rocket"]) : new Set([item.name.replace(/^(splash_|lingering_)/, ""), item.name === "splash_potion" || item.name === "lingering_potion" ? "potion" : item.name]);
  const nearbyProjectiles = spawned.filter(entity => expectedProjectiles.has(entity.name) && entity.position && distance(entity.position, ctx.bot.entity.position) <= 12);
  const ammoConsumed = /bow$/.test(item.name) ? ["arrow", "spectral_arrow", "tipped_arrow", "firework_rocket"].some(name => (delta[name] || 0) < 0) : (delta[item.name] || 0) < 0;


  return result(ammoConsumed ? "completed" : "unknown", ammoConsumed ? "I used the ammunition for the aimed shot. I haven't confirmed a hit." : "I tried to release the shot, but couldn't confirm that my projectile was fired.", { inventory_changes: delta, nearby_projectile_candidates: nearbyProjectiles, ammunition_consumed: ammoConsumed, confirmed_hit: false, aimed_at: args.target });
};

{
  const shoot = handlers.shoot;
  handlers.shoot = async (ctx, args) => {
    const outcome = await shoot(ctx, args);
    if (!ctx.lastArc) return outcome;

    const target = args.target?.entity_id, crystal = ctx.bot.entities?.[target]?.name === "end_crystal";
    let gone = null;
    if (crystal && outcome.status === "completed") {
      gone = await waitUntil(ctx, () => !ctx.bot.entities?.[target], (ctx.lastArc.flight_ticks ?? 20) * 50 + 800);
    }
    return { ...outcome, ...(gone ? { message: "I shot the end crystal and it broke." } : {}),
      details: { ...outcome.details, aim: ctx.lastArc, ...(crystal ? { crystal_broken: gone } : {}) } };
  };
}

handlers.deflect = createDeflect({ ActionProblem, result });
handlers.shield = async (ctx, args) => {
  const shield = ctx.bot.inventory.slots[45];
  if (shield?.name !== "shield") throw new ActionProblem("I need a shield equipped in my off hand first.");
  if (args.face_target) await faceTarget(ctx, args.face_target);
  applyControls(ctx, args.controls);
  ctx.check(); ctx.bot.activateItem(true);
  const until = Date.now() + args.duration_ms;
  while (Date.now() < until) { if (args.face_target) await faceTarget(ctx, args.face_target); await ctx.sleep(Math.min(100, until - Date.now())); }
  return done("I held my shield up for that time.", { duration_ms: args.duration_ms, position: xyz(ctx.bot.entity.position), confirmed_blocked_damage: false });
};


const REST_POLICY = Object.freeze({ wake_wait_ms: 2000 });

const BED_USE_POLICY = Object.freeze({ answer_wait_ms: 1000 });
const overworld = bot => !bot.game?.dimension || ["overworld", "minecraft:overworld"].includes(bot.game.dimension);
const VEHICLE_POLICY = Object.freeze({ mount_wait_ms: 1500, dismount_wait_ms: 2000 });


const BED_REFUSALS = Object.freeze([
  { reason: "not_night", pattern: /not night/, key: "block.minecraft.bed.no_sleep", message: "I can't sleep now: it's not night." },
  { reason: "monsters_nearby", pattern: /monsters nearby/, key: "block.minecraft.bed.not_safe", message: "I can't sleep now: there are monsters nearby." },
  { reason: "bed_occupied", pattern: /occupied/, key: "block.minecraft.bed.occupied", message: "I can't sleep there: the bed is occupied." },
  { reason: "bed_too_far", pattern: /too far/, key: "block.minecraft.bed.too_far_away", message: "I can't sleep there: I'm too far from the bed." },
  { reason: "bed_unreachable", pattern: /cant click/, key: null, message: "I can't sleep there: I can't reach the bed from here." },
  { reason: "bed_obstructed", pattern: null, key: "block.minecraft.bed.obstructed", message: "I can't sleep there: the bed is obstructed." },
  { reason: "bed_incomplete", pattern: /only half bed/, key: null, message: "I can't sleep there: only half of that bed is there." },
  { reason: "not_sleepable_bed", pattern: /not a bed block/, key: null, message: "I can't sleep in that kind of bed." },
]);
async function waitUntil(ctx, condition, ms, step = 50) {
  for (const until = Date.now() + ms; !condition() && Date.now() < until;) await ctx.sleep(Math.min(step, Math.max(1, until - Date.now())));
  return !!condition();
}
function watchBedRefusal(bot) {
  let key = null;
  const listener = message => { if (typeof message?.translate === "string" && message.translate.startsWith("block.minecraft.bed.")) key = message.translate; };
  bot.on?.("message", listener);
  return { get key() { return key; }, dispose: () => bot.removeListener?.("message", listener) };
}



function watchSleepNotice(bot) {
  let value = null;
  const text = part => typeof part === "string" || typeof part === "number" ? String(part) : part == null ? ""
    : part.toString !== Object.prototype.toString ? part.toString() : part.text ?? "";
  const listener = message => {
    const key = message?.translate ?? message?.json?.translate, args = message?.with || message?.json?.with || [];
    if (key === "sleep.skipping_night") value = { skipping: true };
    else if (key === "sleep.players_sleeping") value = { skipping: false, sleeping: Number(text(args[0])), required: Number(text(args[1])) };
  };
  bot.on?.("message", listener);
  return { get value() { return value; }, dispose: () => bot.removeListener?.("message", listener) };
}



function nightSentence(notice) {
  if (notice?.skipping) return " Everyone needed is in bed now, so the night passes in a few seconds; getting up stops it.";
  const { sleeping, required } = notice || {};
  if (!Number.isInteger(sleeping) || !Number.isInteger(required) || required <= sleeping) return "";
  const more = required - sleeping;
  return ` ${sleeping} of the ${required} players needed ${sleeping === 1 ? "is" : "are"} in bed, so the night does not pass until ${more} more ${more === 1 ? "sleeps" : "sleep"}.`;
}
function sleepRefusal(error, serverKey) {
  const text = String(error?.message || "");
  const refusal = (serverKey && BED_REFUSALS.find(value => value.key === serverKey)) || BED_REFUSALS.find(value => value.pattern?.test(text));
  if (refusal) return new ActionProblem(refusal.message, { reason: refusal.reason, server_message_key: serverKey });
  if (/not sleeping/.test(text)) return new ActionProblem("I tried to lie down, but the bed didn't let me sleep.", { reason: "bed_refused", server_message_key: serverKey });
  return null;
}








const bedBrief = bed => ({ name: bed.name, position: bed.position, occupied: bed.occupied, occupant: bed.occupant, distance: bed.distance ?? null, same_space: bed.same_space ?? null });
const plural = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;

const gameTime = ticks => ticks >= 1200 ? plural(Math.round(ticks / 1200), "minute") : plural(Math.max(1, Math.round(ticks / 20)), "second");



async function approachBed(ctx, target) {
  let block = await approachBlock(ctx, target);
  const feet = ctx.bot.entity.position.floored(), position = target.position;
  if (Math.abs(feet.x - position.x) > 2 || Math.abs(feet.z - position.z) > 2 || Math.abs(feet.y - position.y) > 1) {
    await goto(ctx, new goals.GoalNear(position.x, position.y, position.z, 2));
    block = blockAt(ctx, target);
  }
  return block;
}





async function lieDown(ctx, bed, nightBy = null, { wakeVillager = false } = {}) {
  const target = { position: bed.position, entity_id: null, expected_name: null, uuid: null };
  let block = await approachBed(ctx, target);
  if (!/_bed$/.test(block.name)) throw new ActionProblem("That block isn't a bed.", { reason: "not_a_bed" });
  const waitStarted = Date.now();
  if (nightBy !== null && !sleepTimeCheck(ctx.bot).ok) {
    ctx.policy({ policy_id: "action.sleep", reason: "waiting_for_night", condition: { time_of_day: ctx.bot.time?.timeOfDay ?? null, bed: bed.position } });
    if (!await waitUntil(ctx, () => sleepTimeCheck(ctx.bot).ok, Math.max(0, nightBy - Date.now()), 250))
      throw new ActionProblem("I waited by the bed, but it didn't get dark enough to sleep.", { reason: "not_night", time_of_day: ctx.bot.time?.timeOfDay ?? null, waited_ms: Date.now() - waitStarted });
  }
  const waited = Date.now() - waitStarted;
  if (wakeVillager && bedAt(ctx.bot, bed.position)?.occupied) {
    await ctx.call(() => ctx.bot.activateBlock(block));
    if (!await waitUntil(ctx, () => bedAt(ctx.bot, bed.position)?.occupied === false, 1500))
      throw new ActionProblem("I clicked the bed to wake the villager in it, but the bed stayed taken.", { reason: "bed_occupied" });
    block = blockAt(ctx, { position: bed.position, entity_id: null, expected_name: null, uuid: null });
  }
  const refusal = watchBedRefusal(ctx.bot), notice = watchSleepNotice(ctx.bot);
  try {
    await ctx.call(() => ctx.bot.sleep(block));

    await waitUntil(ctx, () => !!notice.value, 500);
    return { waited, notice: notice.value };
  }
  catch (error) {
    if (error instanceof ActionInterrupted || ctx.signal.aborted) throw error;
    if (/already sleeping/.test(String(error?.message))) return { waited, notice: notice.value };

    if (/not sleeping/.test(String(error?.message)) && !refusal.key) await waitUntil(ctx, () => !!refusal.key, 300);
    throw sleepRefusal(error, refusal.key) ?? error;
  } finally { refusal.dispose(); notice.dispose(); }
}



async function putDownOwnBed(ctx, item) {
  const tried = [];
  for (const spot of ownBedSpots(ctx.bot).slice(0, SLEEP_POLICY.own_bed_spots_tried)) {
    try { await placeOne(ctx, { position: spot.foot, item, properties: [{ name: "facing", value: spot.facing }], face: null, replace: false }); }
    catch (error) {
      if (!(error instanceof ActionProblem) || error.status !== "failed") throw error;
      tried.push({ foot: spot.foot, facing: spot.facing, reason: error.details?.reason ?? null });
      continue;
    }


    let bed = null;
    await waitUntil(ctx, () => { bed = bedAt(ctx.bot, spot.foot); return !!bed && /_bed$/.test(ctx.bot.blockAt(vec(bed.position))?.name || ""); }, 1500);
    if (bed) return { bed: { ...bed, distance: spot.distance, same_space: null }, spot, tried };
    tried.push({ foot: spot.foot, facing: spot.facing, reason: "placement_refused" });
  }
  return { bed: null, tried };
}

async function takeBackOwnBed(ctx, bed) {
  const cell = [bed.position, bed.foot].find(position => position && /_bed$/.test(ctx.bot.blockAt(vec(position))?.name || ""));
  if (!cell) return { changed: false, problem: "The bed I put down is no longer there." };
  try {
    const change = await digOne(ctx, exactBlock(cell, bed.name));
    const drops = change.changed ? await settleDrops(ctx, cell, Date.now()) : null;
    return { changed: change.changed, ...(drops?.left.length ? { drops_left: drops.left } : {}) };
  } catch (error) {
    if (!(error instanceof ActionProblem)) throw error;
    return { changed: false, problem: error.message };
  }
}
handlers.sleep = async (ctx, args) => {
  const bot = ctx.bot;
  if (bot.isSleeping) return done("I'm already asleep in a bed.");
  if (!overworld(bot)) throw new ActionProblem("I can't safely sleep in a bed in this dimension.", { reason: "wrong_dimension" });
  const time = sleepTimeCheck(bot), waitTicks = time.ok ? 0 : time.ticks_until_night;
  if (!time.ok && !(waitTicks <= SLEEP_POLICY.night_wait_max_ticks))
    throw new ActionProblem(`I can't sleep now: it's not night and there's no thunderstorm, so I didn't walk to a bed.${Number.isFinite(waitTicks) ? ` Beds work again in about ${gameTime(waitTicks)}.` : ""}`,
      { reason: "not_night", time_of_day: time.time_of_day, thunder_level: time.thunder_level, ticks_until_night: waitTicks ?? null });

  const nightBy = time.ok ? null : Date.now() + waitTicks * 50 + 5000;
  if (args.target && args.target.entity_id != null) throw new ActionProblem("A bed is a block: give its position, or no target for the nearest free bed.", { reason: "needs_bed_position" });
  const requested = args.target?.position ?? null;
  let requestedBed = null, requestedName = null;
  if (requested) {
    if (![requested.x, requested.y, requested.z].every(Number.isInteger)) throw new ActionProblem("I need whole block coordinates for that bed.");
    const away = vec(requested).offset(0.5, 0, 0.5).distanceTo(bot.entity.position);
    if (away > SLEEP_POLICY.max_bed_distance_blocks) throw new ActionProblem(`That bed is ${Math.round(away)} blocks away, too far to walk to for sleep; I only go to beds within ${SLEEP_POLICY.max_bed_distance_blocks} blocks. Pick a bed nearer to me, or leave the target empty for the nearest free bed.`, { reason: "bed_far_away", distance: +away.toFixed(1), limit_blocks: SLEEP_POLICY.max_bed_distance_blocks });
    const block = bot.blockAt(vec(requested));
    if (!block) throw new ActionProblem("That part of the world isn't loaded around me yet.", { position: xyz(requested), unloaded: true });
    requestedBed = bedAt(bot, requested); requestedName = block.name;
  }
  const tried = [], samePosition = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
  const refused = bed => tried.some(entry => samePosition(entry.position, bed.position));

  const marked = list => list.map(bed => refused(bed) ? { ...bed, occupied: true } : bed);
  let beds = null, radius, choice, own = null, carried = null;
  const choose = async () => {
    const asked = requestedBed && refused(requestedBed) ? { ...requestedBed, occupied: true } : requestedBed;
    radius = SLEEP_POLICY.search_radius_blocks;
    beds = asked && !asked.occupied ? null : marked(bedsAround(bot) ?? []);
    choice = chooseBed({ requested, requestedBed: asked, requestedName, beds });
    if (!choice.bed) {
      radius = SLEEP_POLICY.wide_search_radius_blocks;
      beds = marked(bedsAround(bot, SLEEP_POLICY, { wide: true }) ?? []);
      choice = chooseBed({ requested, requestedBed: asked, requestedName, beds });
    }
    if (!choice.bed && !own) {
      const item = inventoryItems(bot).find(value => /_bed$/.test(value.name));
      carried = item ? "no_spot" : false;
      if (item) own = await putDownOwnBed(ctx, item.name);
      if (own?.bed) choice = { ...choice, bed: own.bed, why: "own_bed", own_because: choice.why };
    }

    const villagerBed = !choice.bed ? (beds || []).find(bed => bed.occupied && bed.occupant_kind === "villager" && !refused(bed)) : null;
    if (villagerBed) choice = { ...choice, bed: villagerBed, why: "villager_bed" };
  };
  await choose();
  const brief = () => ({ why: choice.why, searched_blocks: radius, requested: requested ? { position: xyz(requested), now: requestedName, ...(requestedBed ? { occupied: requestedBed.occupied, occupant: requestedBed.occupant } : {}) } : null,
    chosen: choice.bed ? bedBrief(choice.bed) : null, beds_seen: beds ? beds.slice(0, 12).map(bedBrief) : null, ...(beds?.length > 12 ? { beds_seen_count: beds.length } : {}),
    ...(own?.bed ? { placed: { position: own.bed.position, foot: own.bed.foot, name: own.bed.name, facing: own.spot.facing } } : {}),
    ...(own?.tried.length ? { placement_tried: own.tried } : {}) });
  let waited = 0, notice = null;
  for (let attempt = 0; ; attempt++) {
    if (!choice.bed) throw new ActionProblem(noBedSentence(choice, SLEEP_POLICY, { radius, carried }), { reason: choice.why === "no_beds" ? "no_bed_nearby" : "no_free_bed", carried_bed: carried !== false, bed_choice: brief(), ...(tried.length ? { tried } : {}) });
    try { ({ waited, notice } = await lieDown(ctx, choice.bed, nightBy, { wakeVillager: choice.why === "villager_bed" })); break; }
    catch (error) {

      if (choice.why === "own_bed" && error instanceof ActionProblem) {
        const back = await takeBackOwnBed(ctx, choice.bed);
        error.message = `${choiceSentence(choice, beds, { lay: false })} ${error.message} ${back.changed ? "I picked my bed up again." : `My ${bedLabel(choice.bed)} is still there.`}`;
        error.details = { ...error.details, bed_choice: brief(), own_bed_taken_back: back };
        throw error;
      }



      if (error instanceof ActionProblem && error.details?.reason === "bed_occupied" && attempt === 0) {
        tried.push({ position: choice.bed.position, reason: "bed_occupied" });
        await choose();
        continue;
      }
      const note = choiceSentence(choice, beds, { lay: false });
      if (note && error instanceof ActionProblem) { error.message = `${note} ${error.message}`; error.details = { ...error.details, bed_choice: brief() }; }
      throw error;
    }
  }
  const note = choiceSentence(choice, beds);
  const waitedFor = waited >= 1000 ? { waited_for_night_ms: waited } : {};
  if (!bot.isSleeping) return result("unknown", `${note ? `${note} ` : ""}I tried to sleep, but couldn't confirm that I lay down.`, { bed_choice: brief(), ...waitedFor });

  const together = nightSentence(notice);
  return done(`${note ?? "I'm sleeping in that bed."}${waited >= 1000 ? ` I waited ${plural(Math.round(waited / 1000), "second")} by the bed for night.` : ""}${together}`, { bed_choice: brief(), ...waitedFor, ...(tried.length ? { tried } : {}) });
};
handlers.wake = async (ctx) => {
  if (!ctx.bot.isSleeping) return done("I'm already awake.");
  const started = Date.now();
  await ctx.call(() => ctx.bot.wake());

  const awake = await waitUntil(ctx, () => !ctx.bot.isSleeping, REST_POLICY.wake_wait_ms);
  return result(awake ? "completed" : "unknown", awake ? "I'm awake now." : "I tried to get up, but I'm still in bed.", { waited_ms: Date.now() - started });
};
const vehicleName = entity => cleanName(entity?.name || "vehicle").replace(/_/g, " ");





async function getOffVehicle(ctx) {
  const bot = ctx.bot, vehicle = bot.vehicle, started = Date.now();
  if (!vehicle) return null;
  const from = { entity_id: vehicle.id, name: vehicle.name ?? null, position: xyz(vehicle.position) };
  ctx.check();
  const sneak = !!bot.supportFeature?.("newPlayerInputPacket");
  if (sneak) bot.setControlState("sneak", true); else bot.dismount();
  let off;
  try { off = await waitUntil(ctx, () => bot.vehicle !== vehicle, VEHICLE_POLICY.dismount_wait_ms); }
  finally { if (sneak) bot.setControlState("sneak", false); }
  return { dismounted: off, vehicle: from, method: sneak ? "hold_sneak" : "unmount_flag", position: xyz(bot.entity.position), waited_ms: Date.now() - started };
}
handlers.mount = async (ctx, args) => {
  requireTarget(args.target, "entity");
  if (ctx.bot.vehicle && ctx.bot.vehicle.id === args.target.entity_id) return done(`I'm already riding that ${vehicleName(ctx.bot.vehicle)}.`, { vehicle: entityInfo(ctx.bot.vehicle, ctx.bot) });
  let previous = null;
  if (ctx.bot.vehicle) {
    previous = await getOffVehicle(ctx);
    if (!previous.dismounted) throw new ActionProblem(`I'm still riding the ${vehicleName(previous.vehicle)}, so I can't get onto another one.`, { reason: "still_mounted", previous_vehicle: previous });
  }
  const target = await approachEntity(ctx, args.target);

  ctx.check(); ctx.bot.setControlState("sneak", false); ctx.bot.mount(target);
  const mounted = await waitUntil(ctx, () => ctx.bot.vehicle?.id === target.id, VEHICLE_POLICY.mount_wait_ms);
  return result(mounted ? "completed" : "unknown", mounted ? `I'm riding the ${vehicleName(target)} now. I can't steer it, so moving will get me off first.` : "I interacted with it, but couldn't confirm that I mounted it.", { vehicle: entityInfo(ctx.bot.vehicle, ctx.bot), steering_supported: false, ...(previous ? { left_previous_vehicle: previous } : {}) });
};
handlers.dismount = async (ctx) => {
  if (!ctx.bot.vehicle) return done("I'm already off the vehicle.");
  const left = await getOffVehicle(ctx);
  return result(left.dismounted ? "completed" : "unknown", left.dismounted ? `I got off the ${vehicleName(left.vehicle)}.` : `I tried to get off the ${vehicleName(left.vehicle)}, but I'm still riding it.`, left);
};

const portalTravel = createPortalTravel({ goto, goals, ActionProblem, result });
handlers.portal = (ctx, args) => portalTravel.portalAction(ctx, args);

handlers.bed_blast = createBedBlast({ goto, goals, placeOne, ActionProblem, result });

handlers.bridge = createBridge({ placeOne, ActionProblem, result });


for (const name of ["move", "move_xz", "surface", "dig_down", "follow", "flee", "passage", "sleep", "portal"]) {
  const run = handlers[name];
  handlers[name] = async (ctx, args) => {
    if (!ctx.bot.vehicle) return run(ctx, args);
    const left = await getOffVehicle(ctx);
    ctx.emit({ kind: "vehicle_dismount", reason: "walking_needs_own_feet", action: name, ...left });
    if (!left.dismounted) throw new ActionProblem(`I'm still riding the ${vehicleName(left.vehicle)} and I can't steer it, so I didn't move.`, { reason: "still_mounted", dismount: left });
    const note = `I got off the ${vehicleName(left.vehicle)} first because I can't steer it.`;
    try {
      const outcome = await run(ctx, args);
      return { ...outcome, message: `${note} ${outcome.message}`, details: { ...outcome.details, dismounted_first: left } };
    } catch (error) {
      if (error instanceof ActionProblem) { error.message = `${note} ${error.message}`; error.details = { ...error.details, dismounted_first: left }; }
      throw error;
    }
  };
}
handlers.fish = async (ctx, args) => {
  await equip(ctx, { name: "fishing_rod", slot: null });
  await ctx.call(() => ctx.bot.lookAt(vec(args.toward), true));
  await aimSent(ctx);
  const before = inventoryCounts(ctx.bot);
  if (!ctx.bot._client?.on) throw new ActionProblem("I can't monitor a fishing float on this connection.");





  const CATCH = { float_blocks: 2, spawn_ms: 1000, pickup_ms: 4000, settle_ms: 1500 };
  let bobber = null, reeled = false, reeledAt = null, pickedUpAt = null;
  const catches = new Set(), pickedUp = [];
  const bobberType = ctx.bot.registry.entitiesByName.fishing_bobber?.id, itemType = ctx.bot.registry.entitiesByName.item?.id;
  const spawned = packet => {
    if (packet.type === bobberType && packet.objectData === ctx.bot.entity.id) bobber = { id: packet.entityId, position: new Vec3(packet.x, packet.y, packet.z) };
    else if (reeled && bobber && itemType != null && packet.type === itemType && distance(packet, bobber.position) <= CATCH.float_blocks) catches.add(packet.entityId);
  };
  const particles = packet => {
    if (!bobber || reeled || ctx.signal.aborted) return;
    const type = packet.particle?.type;
    const near = distance({ x: packet.x, y: bobber.position.y, z: packet.z }, bobber.position) <= 1.23;
    if (["fishing", "bubble"].includes(type) && packet.amount === 6 && near) { ctx.bot.activateItem(); reeled = true; reeledAt = Date.now(); }
  };
  const collected = packet => {
    if (packet.collectorEntityId !== ctx.bot.entity.id || !catches.has(packet.collectedEntityId) || pickedUp.some(value => value.entity_id === packet.collectedEntityId)) return;
    const item = droppedItemInfo(ctx.bot.entities?.[packet.collectedEntityId]);
    pickedUp.push({ entity_id: packet.collectedEntityId, name: item?.name ?? null, count: Number.isInteger(packet.pickupItemCount) && packet.pickupItemCount > 0 ? packet.pickupItemCount : item?.count ?? null });
    pickedUpAt ??= Date.now();
  };
  const gainedNow = () => Object.values(inventoryDelta(before, ctx.bot)).some(count => count > 0);
  ctx.bot._client.on("spawn_entity", spawned);
  ctx.bot._client.on("world_particles", particles);
  ctx.bot._client.on("collect", collected);
  try {
    ctx.check(); ctx.bot.activateItem();
    while (!reeled) {
      if (bobber && ctx.bot.entities[bobber.id]?.position) bobber.position = ctx.bot.entities[bobber.id].position;
      await ctx.sleep(100);
    }
    await ctx.sleep(300);
    for (;;) {
      const since = Date.now() - reeledAt, flying = [...catches].some(id => ctx.bot.entities?.[id] && !pickedUp.some(value => value.entity_id === id));
      if (pickedUp.length ? gainedNow() || Date.now() - pickedUpAt >= CATCH.settle_ms
        : catches.size ? !flying || since >= CATCH.pickup_ms : since >= CATCH.spawn_ms) break;
      await ctx.sleep(100);
    }
  } finally { ctx.bot._client.removeListener("spawn_entity", spawned); ctx.bot._client.removeListener("world_particles", particles); ctx.bot._client.removeListener("collect", collected); }
  const delta = inventoryDelta(before, ctx.bot);
  const gained = Object.values(delta).some(count => count > 0);
  if (pickedUp.length && gained) {
    const caught = pickedUp.map(value => {
      const name = value.name ?? (Object.keys(delta).length === 1 ? Object.keys(delta)[0] : null);
      return { ...value, name, count: value.count ?? (name ? delta[name] : null) };
    });
    const words = caught.map(value => value.name ? `${value.count ?? "some"} ${value.name.replace(/_/g, " ")}` : "something").join(" and ");
    return result("completed", `I caught ${words} and picked it up.`, { reeled_after_bite: true, catch_collection: "picked_up", caught, inventory_changes: delta });
  }


  return result(gained ? "partial" : "unknown", pickedUp.length
    ? "I picked up the catch from my line, but my inventory hasn't shown it yet."
    : catches.size ? "I reeled in a catch, but I didn't pick it up."
    : gained ? "I reeled in after a bite. I'm carrying more items now, but I couldn't tell which, if any, came from the line."
    : "I reeled in after a bite, but couldn't confirm that I picked up a catch.",
    { reeled_after_bite: true, catch_collection: pickedUp.length ? "picked_up_not_in_inventory" : catches.size ? "not_picked_up" : "unconfirmed",
      ...(catches.size ? { catch_entity_ids: [...catches] } : {}), inventory_changes: delta });
};
handlers.trade = async (ctx, args) => {
  const window = await openTarget(ctx, args.target, "openVillager");
  const offer = window.trades?.[args.trade_index];
  if (!offer || offer.tradeDisabled) throw new ActionProblem("That trade isn't currently available.", { trades: serialTrades(window.trades) });
  const before = inventoryCounts(ctx.bot);
  let count = 0;
  for (; count < args.count; count++) { await ctx.call(() => window.trade(args.trade_index, 1)); ctx.emit({ kind: "trade_executed", trade_index: args.trade_index, executions: count + 1 }); }
  await syncInventory(ctx, window);
  await closeWindow(ctx, window);
  const delta = inventoryDelta(before, ctx.bot);
  return result(Object.values(delta).some(value => value > 0) ? "completed" : "unknown", "I completed the selected trade steps and checked what changed.", { executions: count, inventory_changes: delta });
};
handlers.enchant = async (ctx, args) => {
  const item = pickItem(ctx, args.item), lapis = pickItem(ctx, { name: "lapis_lazuli", slot: null });
  const before = itemInfo(item), level = ctx.bot.experience?.level;
  const window = await openTarget(ctx, args.target, "openEnchantmentTable");
  const mappedItem = window.slots[windowInventorySlot(window, item.slot)];
  if (!mappedItem || mappedItem.type !== item.type) throw new ActionProblem("The item moved before I could put it in the enchanting table.");
  await ctx.call(() => window.putTargetItem(mappedItem));

  const remapped = window.slots.slice(window.inventoryStart, window.inventoryEnd).find(entry => entry?.type === lapis.type);
  if (!remapped) throw new ActionProblem("I can't find the lapis in the open inventory.");
  await ctx.call(() => window.putLapis(remapped));
  const output = await ctx.call(() => window.enchant(args.choice));
  await ctx.call(() => window.takeTargetItem());
  await syncInventory(ctx, window);
  await closeWindow(ctx, window);
  const changed = JSON.stringify(before?.enchants) !== JSON.stringify(itemInfo(output)?.enchants) || JSON.stringify(before?.components) !== JSON.stringify(itemInfo(output)?.components) || ctx.bot.experience?.level !== level;
  return result(changed ? "completed" : "unknown", changed ? "I enchanted the item and took it back." : "I used the enchanting offer, but couldn't confirm a changed enchantment.", { item: itemInfo(output), previous: before, level_before: level, level_after: ctx.bot.experience?.level });
};
handlers.anvil = async (ctx, args) => {
  if ((args.name?.length || 0) > 35) throw new ActionProblem("That item name is too long for the anvil.");
  if (!args.second && !args.name) throw new ActionProblem("I need either a second item or a new name for the anvil.");
  const first = pickItem(ctx, args.first), second = args.second ? pickItem(ctx, args.second) : null;
  if (second && second.slot === first.slot) throw new ActionProblem("Combining needs two different item stacks.");
  const before = inventoryItems(ctx.bot).map(itemInfo), levels = ctx.bot.experience?.level;
  const window = await openTarget(ctx, args.target, "openAnvil");
  if (second) await ctx.call(() => window.combine(first, second, args.name || undefined));
  else await ctx.call(() => window.rename(first, args.name));
  await syncInventory(ctx, window);
  await closeWindow(ctx, window);
  const after = inventoryItems(ctx.bot).map(itemInfo), changed = JSON.stringify(before) !== JSON.stringify(after);
  return result(changed ? "completed" : "unknown", changed ? "I finished the anvil work and took the item back." : "I tried the anvil work, but couldn't confirm the result.", { inventory_before: before, inventory_after: after, levels_before: levels, levels_after: ctx.bot.experience?.level });
};




const SIGN_POLICY = Object.freeze({ open_wait_ms: 3000, saved_wait_ms: 2000 });
const SIGN_APPLICATOR = /^(?:\w+_dye|ink_sac|glow_ink_sac|honeycomb)$/;
const samePosition = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;


function waitForEvent(ctx, emitter, event, matches, ms) {
  let finish;
  const promise = new Promise(resolve => {
    const listener = (...values) => { if (matches(...values)) finish(true); };
    const timer = setTimeout(() => finish(false), ms);
    finish = value => { clearTimeout(timer); emitter.removeListener(event, listener); resolve(value); };
    emitter.on(event, listener);
  });
  return { wait: () => ctx.call(() => promise).finally(() => finish(false)), dispose: () => finish(false) };
}
function handWithoutSignApplicator(ctx) {
  const bot = ctx.bot, held = bot.heldItem?.name;
  if (!SIGN_APPLICATOR.test(held || "")) return null;
  const slots = bot.inventory?.slots || [], free = [...Array(9).keys()].find(index => !SIGN_APPLICATOR.test(slots[36 + index]?.name || ""));
  if (free === undefined) throw new ActionProblem("Every hotbar slot holds dye, ink or honeycomb, and clicking the sign with one would mark it instead of opening it.", { reason: "sign_applicator_in_hand", held });
  ctx.check(); bot.setQuickBarSlot(free);
  return { held_before: held, quick_bar_slot: free };
}
handlers.write_sign = async (ctx, args) => {
  const block = await approachBlock(ctx, args.target);
  if (!/sign$/.test(block.name)) throw new ActionProblem("That block isn't a sign.");
  if (args.lines.some(line => line.length > 45)) throw new ActionProblem("A line on that sign is too long to write.");
  if (block.entity?.value?.is_waxed?.value) throw new ActionProblem("That sign is waxed, so its words can't be changed.", { reason: "sign_waxed", sign: blockInfo(block) });
  const bot = ctx.bot, text = args.lines.join("\n"), wanted = text.replace(/\n+$/, ""), side = args.back ? 1 : 0;
  const hand = handWithoutSignApplicator(ctx);
  ctx.check(); bot.setControlState("sneak", false);
  const opened = waitForEvent(ctx, bot._client, "open_sign_entity", packet => samePosition(packet?.location, block.position), SIGN_POLICY.open_wait_ms);
  try { await ctx.call(() => bot.activateBlock(block)); }
  catch (error) { opened.dispose(); throw error; }
  if (!await opened.wait()) throw new ActionProblem("The sign didn't open for editing, so I didn't write on it. It may be waxed, or someone else may be editing it.", { reason: "sign_editor_not_opened", sign: blockInfo(bot.blockAt(block.position)), ...(hand ? { hand } : {}) });
  const readWords = () => {
    const current = bot.blockAt(block.position), words = current?.getSignText?.()[side] ?? (!args.back ? current?.signText : null);
    return typeof words === "string" ? words.replace(/\n+$/, "") : null;
  };


  let updated = false;
  const saved = waitForEvent(ctx, bot, "blockEntityData", changed => samePosition(changed?.position, block.position) && (updated = true) && readWords() === wanted, SIGN_POLICY.saved_wait_ms);
  try { ctx.check(); bot.updateSign(block, text, args.back); }
  catch (error) { saved.dispose(); throw error; }
  const confirmed = await saved.wait();
  const actual = bot.blockAt(block.position), reads = readWords();
  if (confirmed && actual) ctx.blockOutput.confirmBlock(blockInfo(actual), "sign_text_receipt");
  const message = confirmed ? "I wrote on that sign, and it saved those words."
    : updated ? `The sign saved different words than I wrote. It now reads: ${JSON.stringify(reads ?? "")}.`
    : "I sent the words, but the sign didn't send back its saved text, so I can't confirm they were saved.";
  return result(confirmed ? "completed" : "unknown", message, { requested_lines: args.lines, saved_text: reads, sign_updated: updated, actual: blockInfo(actual), back: args.back,
    ...(confirmed ? {} : { reason: updated ? "sign_text_differs" : "sign_save_unconfirmed" }), ...(hand ? { hand } : {}) });
};
