import { createHash, randomUUID } from "node:crypto";
import { clone, isObject } from "../../runtime/files.js";
import { makeEvidence } from "../evidence-archive.js";
import { activityContext, normalizePersonalChanges, rememberPersonalChanges, observePersonalBlocks,
  visiblePersonalBlocks, projectPersonalChanges, personalChangeRevision } from "./personal-changes.js";
import { ownItems, checkOwnItems, ownItemsView } from "./own-items.js";
import { storedPortal, observePortals, recordPortalTravel, recordPlayerPortal, knownPortalsView } from "./known-portals.js";
import { ROUTE_POLICY, routeFromTrail, storedRoute, routeSummary, routeName, routeKey, pointsOf, routeLength } from "./routes.js";

const EVENT_LIMIT = 48;
const REGION_LIMIT = 48;
const QUERY_LIMIT = 10;
const WORLD_LIMIT = 4;
const FACILITY_LIMIT = 256;
const FACILITY_CHECK_MS = 2000;
const FACILITY_NAMES = new Set(["crafting_table", "furnace", "blast_furnace", "smoker", "chest", "trapped_chest", "ender_chest", "barrel",
  "anvil", "chipped_anvil", "damaged_anvil", "enchanting_table", "brewing_stand"]);



export const PLACE_POLICY = Object.freeze({ limit: 64, name_characters: 60, note_characters: 160,
  home: "home", own_bed: "my bed", same_bed_blocks: 1.5, respawn_bed_blocks: 3 });
const RECENT_EVENT_PROTECTION = 12;
const GUI_ACTIONS = new Set(["craft", "transfer", "trade", "smelt", "enchant", "anvil"]);
const OMIT = new Set(["diagnostics", "stack", "raw_error", "exception", "progress", "shapes", "nbt", "components", "metadata"]);
const SUMMARY_VERSION = 2;
const text = value => typeof value === "string" ? value.slice(0, 300) : value;
const position = value => value && [value.x, value.y, value.z].every(Number.isFinite)
  ? Object.fromEntries(["x", "y", "z"].map(key => [key, +value[key].toFixed(2)])) : null;
const blockPosition = value => value && [value.x, value.y, value.z].every(Number.isInteger) ? { x: value.x, y: value.y, z: value.z } : null;
const facilityName = name => typeof name === "string" && /^[a-z0-9_]+$/.test(name) && (FACILITY_NAMES.has(name) || /(?:^|_)shulker_box$|(?:^|_)bed$/.test(name));
const facilityKey = value => `${value.dimension}:${value.position.x},${value.position.y},${value.position.z}`;
const validAt = value => typeof value === "string" && Number.isFinite(Date.parse(value));

const placeKey = name => name.trim().replace(/\s+/g, " ").toLowerCase();
const placeName = name => typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
const cellOf = value => value && [value.x, value.y, value.z].every(Number.isFinite)
  ? { x: Math.floor(value.x), y: Math.floor(value.y), z: Math.floor(value.z) } : null;
const cellDistance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const PLACE_SET_BY = new Set(["player", "self", "automatic"]);

function storedPlace(value) {
  const name = placeName(value?.name);
  if (!name || name.length > PLACE_POLICY.name_characters || !blockPosition(value.position) || typeof value.dimension !== "string" || !value.dimension
    || !PLACE_SET_BY.has(value.set_by) || !validAt(value.set_at)) return null;
  return { name, position: blockPosition(value.position), dimension: value.dimension,
    note: typeof value.note === "string" && value.note ? value.note.slice(0, PLACE_POLICY.note_characters) : null,
    set_by: value.set_by, ...(typeof value.requested_by === "string" && value.requested_by ? { requested_by: value.requested_by } : {}),
    set_how: typeof value.set_how === "string" ? value.set_how : "restored", set_at: new Date(value.set_at).toISOString() };
}


const placeOrder = (a, b) => (placeKey(b.name) === PLACE_POLICY.home) - (placeKey(a.name) === PLACE_POLICY.home)
  || a.set_at.localeCompare(b.set_at) || a.name.localeCompare(b.name);

const routeOrder = (a, b) => a.set_at.localeCompare(b.set_at) || a.name.localeCompare(b.name);

function routeProblem(made, walker) {
  const who = walker ? `${walker} walked` : "I walked";
  const seen = made.walk ? ` The latest walk I saw went from (${made.walk.from.x}, ${made.walk.from.y}, ${made.walk.from.z}) to (${made.walk.to.x}, ${made.walk.to.y}, ${made.walk.to.z}).` : "";
  if (made.problem === "no_walk") return walker
    ? `I haven't seen ${walker} walk anywhere lately, so I didn't save a route. I see a walk only while that player is within sight range during this visit; walk it again near me, or let me follow, and ask again.`
    : "I haven't walked anywhere lately during this visit, so I didn't save a route.";
  if (made.problem === "not_between") return `I didn't see where ${who} pass within ${ROUTE_POLICY.endpoint_blocks} blocks of both ends you gave, so I didn't save a route.${seen}`;
  if (made.problem === "too_short") return `The way ${who} is shorter than ${ROUTE_POLICY.min_length_blocks} blocks once its loops are cut out, so I didn't save it as a route.${seen}`;
  return `That walk is too long for one route; save it in parts with from and to.${seen}`;
}



function playerCell(observation, player) {
  const wanted = String(player).toLowerCase();
  const seen = (observation?.visible_entities || []).find(entity => entity?.kind === "player" && entity.name?.toLowerCase() === wanted);
  if (cellOf(seen?.feet_position)) return { position: cellOf(seen.feet_position), known_by: "in_view" };
  const located = (observation?.player_visibility || []).find(entry => entry?.name?.toLowerCase() === wanted)?.location;
  if (cellOf(located?.feet_position)) return { position: cellOf(located.feet_position), known_by: located.known_by };
  return null;
}

function storedFacility(value) {
  if (!value || !facilityName(value.name) || !blockPosition(value.position) || typeof value.dimension !== "string" || !value.dimension || !validAt(value.last_confirmed_at)) return null;
  return { name: value.name, position: blockPosition(value.position), dimension: value.dimension, last_confirmed_at: new Date(value.last_confirmed_at).toISOString(),
    source: { kind: value.source?.kind || "restored_confirmation", ...(value.source?.knowledge ? { knowledge: clone(value.source.knowledge) } : {}), ...(value.source?.action_id ? { action_id: value.source.action_id } : {}) } };
}



function facilityEvidence(outcome) {
  const details = outcome.details || {}, evidence = [];
  const array = value => Array.isArray(value) ? value : [];
  const add = (block, kind) => { if (block?.knowledge && !["current_view", "interaction_confirmed"].includes(block.knowledge.kind)) return; if (block && block.loaded !== false && typeof block.name === "string" && blockPosition(block.position)) evidence.push({ block, kind }); };
  if (outcome.name !== "build") add(details.block, `${outcome.name}.block`);
  add(details.actual, `${outcome.name}.actual`);
  add(details.block_after, `${outcome.name}.block_after`);
  for (const change of array(details.changes)) if (typeof change.changed === "boolean") add(change.after, `${outcome.name}.checked_after`);
  for (const progress of array(details.progress)) if (progress.kind === "block_placed") add(progress.actual, `${outcome.name}.confirmed_cell`);
  if (outcome.name === "build") {
    for (const block of array(details.verified_blocks)) add(block, "build.verified_block");
    for (const difference of array(details.differences)) add(difference.actual, "build.checked_cell");
  }
  if (isQuery(outcome) && outcome.status === "completed") {
    for (const block of array(details.blocks)) add(block, `${outcome.name}.blocks`);
    for (const column of array(details.columns)) for (const surface of array(column.surfaces)) add(surface.support, "inspect.terrain_support");
  }
  return evidence;
}



function bounded(value, depth = 0) {
  if (typeof value === "string") return text(value);
  if (typeof value === "number" && Number.isFinite(value)) return +value.toFixed(2);
  if (value === null || typeof value !== "object") return value;
  if (depth > 5) return "[Details retained in the action trace]";
  if (Array.isArray(value)) return value.slice(0, 6).map(item => bounded(item, depth + 1));
  const entries = Object.entries(value).filter(([key]) => !OMIT.has(key));
  const result = Object.fromEntries(entries.slice(0, 24).flatMap(([key, item]) => [
    [key, bounded(item, depth + 1)],
    ...(Array.isArray(item) && item.length > 6 ? [[`${key}_total_count`, item.length],
      [`${key}_omitted_count`, item.length - 6]] : []),
  ]));
  if (entries.length > 24) result.omitted_field_count = entries.length - 24;
  return result;
}
const countsByName = values => Object.fromEntries([...values.reduce((counts, value) => {
  const name = value?.name || value?.result?.name || "unknown";
  counts.set(name, (counts.get(name) || 0) + 1);
  return counts;
}, new Map())].slice(0, 24));

const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));
const cleanArgs = value => Array.isArray(value) ? value.map(cleanArgs) : isObject(value)
  ? Object.fromEntries(Object.entries(value).filter(([key, item]) => key !== "timeout_ms" && item !== null && item !== undefined).map(([key, item]) => [key, cleanArgs(item)])) : value;
const argsSummary = args => bounded(cleanArgs(args || {}));
function blockSummary(block, states = false) {
  if (!block) return block;
  return { ...pick(block, ["name", "loaded", "knowledge", "current_state_known", "water_above_blocks"]), ...(block.last_seen ? { last_seen: bounded(block.last_seen) } : {}), ...(position(block.position) ? { position: position(block.position) } : {}),
    ...(states && block.properties ? { properties: bounded(block.properties) } : {}) };
}
function itemSummary(item) {
  if (!item) return item;
  return bounded(pick(item, ["slot", "name", "count", "durability", "durability_used", "enchants", "enchantments"]));
}
function entitySummary(entity) {
  if (!entity) return entity;
  return { ...bounded(pick(entity, ["entity_id", "uuid", "name", "expected_name", "username", "health", "dropped_item", "baby", "traits", "riding", "passengers"])),
    ...(position(entity.position) ? { position: position(entity.position) } : {}) };
}
function recipeSummary(recipe) {
  return { ...pick(recipe, ["index", "requires_table"]), result: itemSummary(recipe.result),
    ...(recipe.ingredients ? { ingredients: recipe.ingredients.map(itemSummary) } : {}),
    ...(recipe.shape ? { shape: recipe.shape.map(row => row.map(itemSummary)) } : {}) };
}
function listSummary(value, project, limit = 6, { spread = false, names = true } = {}) {
  const values = Array.isArray(value) ? value : value?.samples || [];
  const count = Array.isArray(value) ? value.length : value?.count ?? values.length;
  const namesOmitted = value?.names_omitted_count ?? Math.max(0, new Set(values.map(item => item?.name || item?.result?.name || "unknown")).size - 24);
  const sampled = spread && values.length > limit ? Array.from({ length: limit }, (_, i) => values[Math.round(i * (values.length - 1) / (limit - 1))]) : values.slice(0, limit);
  return { count, ...(names ? { names: value?.names || countsByName(values) } : {}), samples: sampled.map(project),
    omitted_count: Math.max(0, count - sampled.length),
    ...(namesOmitted ? { names_omitted_count: namesOmitted } : {}) };
}
function surfaceSummary(surface) {
  return { feet: position(surface.feet_position || surface.feet), support: typeof surface.support === "string" ? surface.support : surface.support?.name ?? null,
    clear: surface.locally_clear_standing_position ?? surface.clear ?? null,
    ...(surface.knowledge ? { knowledge: bounded(surface.knowledge) } : {}),
    ...(surface.medium && surface.medium !== "air" ? { medium: surface.medium } : {}),
    ...(surface.unknown_cells ? { unknown_cells: surface.unknown_cells } : {}),
    ...(surface.known_hazards?.length ? { hazards: surface.known_hazards.slice(0, 3).map(value => blockSummary(value)) } : {}),
    ...(surface.blocked_by?.length ? { blocked_by: surface.blocked_by.slice(0, 2).map(value => blockSummary(value)) } : {}) };
}
function columnSummary(column) {
  const surfaces = column.surfaces || [];
  return { x: column.x, z: column.z, unknown_blocks: column.unknown_blocks ?? null,
    surfaces: surfaces.slice(0, 1).map(surfaceSummary),
    ...(surfaces.length > 1 ? { surfaces_omitted_count: surfaces.length - 1 } : {}),
    ...(column.surfaces_saturated ? { surfaces_saturated: true } : {}),
    ...(column.fluid_surfaces?.length ? { fluids: column.fluid_surfaces.slice(0, 2).map(value => blockSummary(value)) } : {}),
    ...(column.fluids_saturated ? { fluids_saturated: true } : {}),
    ...(column.scan ? { scan: pick(column.scan, ["air", "full_cube", "partial_collision", "fluid", "other", "unknown", "bottom", "top"]) } : {}) };
}

function progressFacts(progress, details) {
  if (!Array.isArray(progress) || !progress.length) return null;
  const facts = new Map(), counts = {}; let projected = 0;
  for (const event of progress) {
    if (!event?.kind) continue;


    if (event.kind === "block_broken" && details.changes?.length) continue;
    let fact;
    if (event.kind === "block_broken") fact = { kind: event.kind, position: position(event.before?.position || event.after?.position),
      before: event.before?.name, after: event.after?.name, changed: event.changed };
    else if (event.kind === "block_placed") fact = { kind: event.kind, position: position(event.position || event.actual?.position),
      after: event.actual?.name, matches: event.matches, ...(event.changed !== undefined ? { changed: event.changed } : {}),
      ...(event.actual?.properties ? { properties: bounded(event.actual.properties) } : {}) };
    else if (event.kind === "recipe_executed") fact = { ...pick(event, ["kind", "item", "executions"]),
      last_step_carried_output: event.confirmed_carried_output };
    else if (event.kind === "trade_executed") fact = pick(event, ["kind", "trade_index", "executions"]);
    else if (event.kind === "items_moved") fact = pick(event, ["kind", "direction", "item", "count"]);
    else if (event.kind === "melee_attempt") fact = { kind: event.kind, entity_id: event.entity_id, attempted_strikes: event.strikes };
    else if (event.kind === "furnace_output") fact = { kind: event.kind, item: itemSummary(event.item) };
    else fact = bounded(pick(event, ["kind", "item", "input", "input_count", "fuel", "position", "reason", "message", "hazards"]));
    projected++; counts[event.kind] = (counts[event.kind] || 0) + 1;
    const key = ["recipe_executed", "trade_executed", "melee_attempt"].includes(event.kind)
      ? JSON.stringify([event.kind, event.item, event.trade_index, event.entity_id]) : JSON.stringify(fact);
    facts.set(key, fact);
  }
  if (!facts.size) return null;
  const values = [...facts.values()], samples = values.slice(-4);
  return { source_event_count: progress.length, projected_event_count: projected, counts_by_kind: counts,
    samples, omitted_fact_count: Math.max(0, values.length - samples.length) };
}

function actionFacts(outcome) {
  const details = outcome.details || {}, facts = {};
  const skip = new Set(["position", "final_position", "started_at", "progress", "scope", "target_position", "requested_range", ...OMIT]);
  for (const [key, value] of Object.entries(details)) {
    if (skip.has(key)) continue;
    if (key === "footing" && isObject(value)) facts[key] = { medium: value.medium,
      support: typeof value.support === "string" ? value.support : value.support?.name ?? null,
      clear: value.locally_clear_standing_position ?? value.clear ?? null,
      ...(value.supported === false ? { supported: false } : {}),
      ...(value.body_clear === false ? { body_clear: false } : {}),
      ...(value.unknown_cells ? { unknown_cells: value.unknown_cells } : {}),
      ...((value.known_hazards || value.hazards)?.length ? { hazards: (value.known_hazards || value.hazards).slice(0, 3).map(block => blockSummary(block)) } : {}) };
    else if (key === "destination_probe" && isObject(value)) facts[key] = Object.fromEntries(["feet", "head", "support"].filter(name => value[name]).map(name => [name, blockSummary(value[name])]));
    else if (key === "digging_view" && isObject(value)) facts[key] = { ...bounded(pick(value, ["distance_to_center", "raycast_available", "visible_faces"])),
      blocking_blocks: (value.blocking_blocks || []).slice(0, 3).map(block => blockSummary(block)) };
    else if (["block", "blocking_block", "actual", "block_before", "block_after"].includes(key)) facts[key] = blockSummary(value, true);
    else if (key === "target" || key === "collected_target") facts[key] = value?.entity_id != null ? entitySummary(value) : blockSummary(value, true);
    else if (key === "passage" && isObject(value)) facts[key] = {
      ...bounded(pick(value, ["target", "destination", "close_after"])),
      ...Object.fromEntries(["opening", "movement", "closing"].filter(step => value[step]).map(step => [step, {
        ...bounded(pick(value[step], ["status", "message", "reason", "interaction_sent", "block", "block_before", "block_after"])),
        ...(value[step].details ? { details: actionFacts({ name: step === "movement" ? "move" : "use", status: value[step].status, details: value[step].details }) } : {}),
      }])) };
    else if (key === "item" && isObject(value)) facts[key] = itemSummary(value);
    else if (["available", "all"].includes(key) && Array.isArray(value)) facts[key] = listSummary(value, recipeSummary, 4);
    else {
      const small = bounded({ [key]: value });
      Object.assign(facts, small);
    }
  }
  const end = position(details.final_position || details.position);
  if (end) facts.final_position = end;
  if (details.target_position && (outcome.args?.target?.entity_id != null || JSON.stringify(position(details.target_position)) !== JSON.stringify(position(outcome.args?.target?.position))))
    facts.target_position = position(details.target_position);
  if (details.requested_range !== undefined && outcome.args?.range === undefined) facts.requested_range = details.requested_range;
  if (details.scope?.dimension) facts.dimension = details.scope.dimension;
  const observed = progressFacts(details.progress, details);
  if (observed) facts.observed_progress = observed;
  if (["move", "move_xz"].includes(outcome.name)) {
    if (outcome.name === "move") { delete facts.coordinate_kind; if (details.distance_to_target !== undefined) delete facts.horizontal_distance; }
    if (facts.arrival_state) delete facts.on_ground;
    if (outcome.status === "completed") delete facts.moved;
    if (facts.path_result?.status) { facts.path_status = facts.path_result.status; delete facts.path_result; }
  }
  return facts;
}

export function isQuery(outcome) { return ["inspect", "find", "recall"].includes(outcome?.name); }

export function querySummary(outcome) {
  const details = outcome.details?.query_summary || outcome.details || {};
  if (details.summary_version === SUMMARY_VERSION) return clone(details);
  if (outcome.name === "recall") return { summary_version: SUMMARY_VERSION, action: "recall", status: outcome.status,
    at: outcome.finished_at, args: clone(outcome.args), matched_evidence: details.matched_evidence,
    returned_evidence_ids: (details.results || []).map(row => row.id), next_cursor: details.next_cursor,
    notice: "Historical recall result; raw parts were delivered once. Repeat recall by evidence ID for original content." };
  const summary = { summary_version: SUMMARY_VERSION, action: details.action || outcome.name,
    args: argsSummary(details.args || outcome.args), status: details.status || outcome.status,
    at: details.at || outcome.finished_at };
  if (summary.status !== "completed") summary.message = text(details.message || outcome.message);
  for (const key of ["center", "radius", "limit", "only_loaded", "item", "type", "block", "entity", "held", "selected_slot",
    "coverage", "saturation", "saturated", "entity_results_saturated", "sampled_columns", "column_count", "grid", "probe", "terrain_summary",
    "crafting_context", "station_required", "station_provided", "knowledge_policy", "knowledge", "unobserved_count"])
    if (details[key] !== undefined) summary[key] = key === "block" ? blockSummary(details[key], true)
      : key === "entity" ? entitySummary(details[key]) : key === "held" ? itemSummary(details[key]) : bounded(details[key]);
  for (const [key, project, limit] of [["blocks", value => blockSummary(value, true), 6], ["entities", entitySummary, 6],
    ["items", itemSummary, 6], ["trades", value => ({ ...pick(value, ["index", "price", "disabled", "uses", "max_uses"]),
      input: itemSummary(value.input), second_input: itemSummary(value.second_input), output: itemSummary(value.output) }), 4],
    ["all", recipeSummary, 4], ["available", recipeSummary, 4], ["surfaces", surfaceSummary, 4], ["hazards", value => blockSummary(value), 4]]) {
    if (details[key]) summary[key] = listSummary(details[key], project, limit);
  }
  if (details.plan) summary.plan = bounded(pick(details.plan, ["status", "missing", "stations", "steps", "steps_omitted", "note"]));
  if (details.columns) {
    const columns = Array.isArray(details.columns) ? details.columns : details.columns.samples || [];
    const surfaces = columns.flatMap(column => column.surfaces || []);
    const hazards = columns.flatMap(column => [
      ...(column.fluid_surfaces || []).filter(surface => surface.name === "lava").map(surface => ({ ...surface, x: column.x, z: column.z })),
      ...(column.surfaces || []).flatMap(surface => surface.known_hazards || []),
    ]);
    const previous = details.terrain_facts;
    const scans = columns.map(column => column.scan).filter(Boolean);
    const scanCounts = previous?.empty_column_scan || (scans.length ? {
      columns: scans.length,
      ...Object.fromEntries(["air", "full_cube", "partial_collision", "fluid", "other", "unknown"].map(key => [key,
        scans.reduce((sum, scan) => sum + (scan[key] || 0), 0)])),
    } : null);
    summary.columns = listSummary(details.columns, columnSummary, 4, { spread: true, names: false });
    summary.terrain_facts = { ...bounded(previous ? pick(previous, ["returned_columns", "returned_standing_surfaces", "locally_clear_surface_count", "columns_with_unknown_blocks", "known_hazard_count"])
      : { returned_columns: columns.length, returned_standing_surfaces: surfaces.length,
      locally_clear_surface_count: surfaces.filter(surface => surface.locally_clear_standing_position === true).length,
      columns_with_unknown_blocks: columns.filter(column => column.unknown_blocks > 0).length, known_hazard_count: hazards.length }),
      hazard_samples: (previous?.hazard_samples || hazards).slice(0, 4).map(value => blockSummary(value)),
      hazard_samples_omitted_count: Math.max(0, (previous?.known_hazard_count ?? hazards.length) - Math.min(4, (previous?.hazard_samples || hazards).length)),
      route_reachability_checked: false,
      ...(scanCounts ? { empty_column_scan: bounded(scanCounts) } : {}) };
  }
  if (details.final_position || details.position) summary.position = position(details.final_position || details.position);
  return summary;
}



export function compactOutcome(outcome) {
  if (!outcome) return outcome;
  if (outcome.summary_version === SUMMARY_VERSION) {
    const { summary_notice, ...compact } = outcome;
    return clone(compact);
  }
  const result = { ...pick(outcome, ["id", "name", "status", "finished_at", "cancel_reason", "origin", "evidence_id"]),
    summary_version: SUMMARY_VERSION, args: argsSummary(outcome.args), message: text(outcome.message) };
  if (outcome.batch) result.batch = bounded(outcome.batch);
  if (isQuery(outcome)) {
    const summary = querySummary(outcome);


    for (const key of ["blocks", "entities", "items", "trades", "surfaces", "hazards", "columns"]) {
      const list = summary[key];
      if (!list) continue;
      const limit = key === "columns" ? 0 : 2;
      list.samples = list.samples.slice(0, limit);
      list.omitted_count = Math.max(0, list.count - list.samples.length);
    }
    if (summary.coverage) summary.coverage = pick(summary.coverage, ["all_intersecting_columns_loaded", "unloaded_chunk_columns",
      "ordering", "more_matches_exist", "terrain_map", "continuous_area_coverage", "unsampled_columns_are_unknown", "route_reachability_checked",
      "vertical_bounds", "scan_cells_per_column", "empty_surface_semantics"]);
    if (summary.args?.radius !== undefined) delete summary.radius;
    if (summary.args?.limit !== undefined) delete summary.limit;
    if (JSON.stringify(position(summary.center)) === JSON.stringify(position(summary.args?.target?.position || summary.args?.center))) delete summary.center;
    delete result.args;
    result.details = { query_summary: summary, experience_query_id: outcome.id, historical: true };
  }
  else result.details = actionFacts(outcome);
  return result;
}

function compactStoredQuery(query) {
  return { ...pick(query, ["id", "query_key", "session_id", "actor_name", "dimension", "first_at", "observation_count"]),
    ...querySummary({ name: query.action, args: query.args, status: query.status, finished_at: query.at, details: query }) };
}
function compactEvent(event) {
  if (event.kind !== "action_result") {
    const value = bounded(event);
    const message = { death: "I died.", respawn: "I respawned.", inventory_change: "What I'm carrying changed.", activity_change: "I changed my plans." }[event.kind];
    if (message) value.message = message;
    if (event.kind === "activity_change") { delete value.previous_intent; value.intent_is_plan = true; }
    return value;
  }
  const result = actionFacts({ name: event.action, status: event.status, args: event.args, details: event.result });


  for (const key of ["final_position", "actual_inventory_changes", "inventory_changes"]) delete result[key];
  const { target, ...rest } = event;
  return { ...bounded(rest), args: argsSummary(event.args), result };
}

function newWorld(worldId) {
  return { world_id: worldId, events: [], visited_regions: [], recent_queries: [], facilities: [], places: [], routes: [], portals: [], personal_changes: [],
    stats: { action_results: 0, queries: 0, deaths: 0, inventory_observations: 0 },
    truncated: { events: 0, visited_regions: 0, queries: 0, facilities: 0, places: 0, routes: 0 }, updated_at: null };
}

const PERSONAL_KEYS = ["personal_changes", "personal_changes_version"];
const hasPersonalKeys = world => isObject(world) && PERSONAL_KEYS.some(key => Object.hasOwn(world, key));
const journalWorld = world => Object.fromEntries(Object.entries(world).filter(([key]) => !PERSONAL_KEYS.includes(key)));


const backfilled = (...sources) => sources.every(source => source?.personal_changes_version === 1) ? 1 : undefined;





export function splitPersonalChanges(taskState, stored = null) {
  const worlds = taskState?.play?.experience?.worlds;
  if (!Array.isArray(worlds) || !worlds.some(hasPersonalKeys)) return { task_state: taskState, personal_changes: stored, moved: false };
  const records = new Map((Array.isArray(stored?.worlds) ? stored.worlds : []).filter(isObject).map(record => [record.world_id, clone(record)]));
  for (const world of worlds.filter(hasPersonalKeys)) {
    const locations = Array.isArray(world.personal_changes) ? clone(world.personal_changes) : [];
    const previous = records.get(world.world_id);
    if (!previous && (world.world_id == null || !locations.length && world.personal_changes_version !== 1)) continue;
    const version = backfilled(world, ...(previous ? [previous] : []));
    records.set(world.world_id, { world_id: world.world_id, ...(version ? { personal_changes_version: version } : {}),
      locations: [...(Array.isArray(previous?.locations) ? previous.locations : []), ...locations] });
  }
  const experience = { ...taskState.play.experience, worlds: worlds.map(world => hasPersonalKeys(world) ? journalWorld(world) : world) };
  return { task_state: { ...taskState, play: { ...taskState.play, experience } },
    personal_changes: { ...(isObject(stored) ? stored : {}), version: 1, worlds: [...records.values()] }, moved: true };
}




function upgradePersonalChanges(world) {
  world.personal_changes = normalizePersonalChanges(world.personal_changes);
  if (world.personal_changes_version === 1) return;
  for (const event of world.events || []) {
    if (event.kind !== "action_result" || !event.action_id || !validAt(event.at)) continue;
    const details = clone(event.result || {});
    details.scope = { ...details.scope, dimension: details.scope?.dimension || details.dimension || event.dimension };
    const progress = (details.observed_progress?.samples || []).flatMap(value => {
      if (value.changed !== true || !blockPosition(value.position)) return [];
      if (!["block_placed", "block_broken"].includes(value.kind) || typeof value.after !== "string") return [];
      return [{ kind: value.kind, changed: true, position: value.position,
        ...(value.kind === "block_placed" ? { actual: { position: value.position, name: value.after, properties: value.properties } }
          : { before: { position: value.position, name: value.before }, after: { position: value.position, name: value.after } }) }];
    });
    rememberPersonalChanges(world, world.world_id, { id: event.action_id, name: event.action, status: event.status,
      args: event.args, details, finished_at: event.at }, {
      session_id: event.session_id, actor_name: event.actor_name, dimension: event.dimension,
      activity_context: event.activity_context,
    }, progress);
  }
  world.personal_changes_version = 1;
}
function priority(event) {
  if (["death", "respawn", "hazard", "nemesis_opponent_death"].includes(event.kind)) return 4;
  if (event.kind === "inventory_change" || ["failed", "unknown", "partial"].includes(event.status)) return 3;
  if (event.kind === "activity_change") return 2;
  if (event.kind === "action_result") {
    const facts = event.result || {};
    const changedBlocks = facts.block_changed === true || (Array.isArray(facts.changes) && facts.changes.some(change => change?.changed === true))
      || (Array.isArray(facts.observed_progress?.samples) && facts.observed_progress.samples.some(fact =>
        fact?.kind === "block_broken" && fact.changed === true || fact?.kind === "block_placed" && fact.matches === true));
    const handAction = event.action === "control" && (event.args?.attack || event.args?.dig
      || event.args?.use_item || facts.attempted_strikes > 0);


    return event.status === "completed" && ["move", "move_xz", "look", "control", "mount"].includes(event.action)
      && !changedBlocks && !handAction ? 1 : 3;
  }
  return 0;
}



export class PlayExperience {
  constructor({ worldId = null, restored = null, personalChanges = null, now = Date.now, evidenceArchive = null, onError = () => {} } = {}) {
    this.evidenceArchive = evidenceArchive;
    this.onError = onError;
    this.worldId = worldId;
    this.now = now;
    this.sessionId = null;
    this.actorName = null;
    this.worlds = Array.isArray(restored?.worlds) ? clone(restored.worlds) : [];


    for (const record of Array.isArray(personalChanges?.worlds) ? personalChanges.worlds : []) {
      if (!isObject(record) || typeof record.world_id !== "string" || !record.world_id) continue;
      let world = this.worlds.find(value => value.world_id === record.world_id);
      const legacy = hasPersonalKeys(world);
      if (!world) { world = journalWorld(newWorld(record.world_id)); this.worlds.unshift(world); }
      const version = legacy ? backfilled(world, record) : backfilled(record);
      world.personal_changes = [...(legacy && Array.isArray(world.personal_changes) ? world.personal_changes : []),
        ...(Array.isArray(record.locations) ? clone(record.locations) : [])];
      if (version) world.personal_changes_version = version;
      else delete world.personal_changes_version;
    }

    this.world = worldId == null ? null : this.worlds.find(world => world.world_id === worldId);
    if (!this.world) { this.world = newWorld(worldId); this.worlds.push(this.world); }
    this.world.events ||= [];
    this.world.visited_regions ||= [];
    this.world.recent_queries ||= [];
    this.world.stats ||= newWorld(worldId).stats;
    this.world.truncated ||= newWorld(worldId).truncated;


    this.personalRevision = 0;


    for (const world of this.worlds) {
      if (world.personal_changes_version !== 1 && world.world_id) this.personalRevision = 1;
      upgradePersonalChanges(world);
      world.events = (world.events || []).map(compactEvent);
      world.recent_queries = (world.recent_queries || []).map(compactStoredQuery);
      world.truncated ||= newWorld(world.world_id).truncated;
      world.truncated.facilities ||= 0;
      const facilities = new Map();
      for (const value of world.facilities || []) {
        const facility = storedFacility(value);
        if (facility && (!facilities.has(facilityKey(facility)) || facilities.get(facilityKey(facility)).last_confirmed_at <= facility.last_confirmed_at)) facilities.set(facilityKey(facility), facility);
      }
      world.facilities = [...facilities.values()].sort((a, b) => a.last_confirmed_at.localeCompare(b.last_confirmed_at));
      if (world.facilities.length > FACILITY_LIMIT) {
        world.truncated.facilities += world.facilities.length - FACILITY_LIMIT;
        world.facilities = world.facilities.slice(-FACILITY_LIMIT);
      }

      const places = new Map();
      for (const value of Array.isArray(world.places) ? world.places : []) {
        const place = storedPlace(value), key = place && placeKey(place.name);
        if (place && (!places.has(key) || places.get(key).set_at <= place.set_at)) places.set(key, place);
      }
      world.places = [...places.values()].sort(placeOrder);
      while (world.places.length > PLACE_POLICY.limit) { world.places.splice(world.places.findIndex(place => placeKey(place.name) !== PLACE_POLICY.home), 1); world.truncated.places = (world.truncated.places || 0) + 1; }

      const routes = new Map();
      for (const value of Array.isArray(world.routes) ? world.routes : []) {
        const route = storedRoute(value), key = route && routeKey(route.name);
        if (route && (!routes.has(key) || routes.get(key).set_at <= route.set_at)) routes.set(key, route);
      }
      world.routes = [...routes.values()].sort(routeOrder);
      world.portals = (Array.isArray(world.portals) ? world.portals : []).map(storedPortal).filter(Boolean);
      while (world.routes.length > ROUTE_POLICY.limit) { world.routes.shift(); world.truncated.routes = (world.truncated.routes || 0) + 1; }
    }



    const recentWorlds = new Set([...this.worlds.filter(world => world !== this.world).slice(-(WORLD_LIMIT - 1)), this.world]);
    this.worlds = this.worlds.filter(world => recentWorlds.has(world) || world.world_id && (world.personal_changes.length || world.places.length || world.routes.length));
    for (const world of this.worlds) if (!recentWorlds.has(world)) {
      world.events = []; world.recent_queries = []; world.visited_regions = []; world.facilities = [];
    }
    this.lastRegion = null;
    this.lastDeath = null;
    this.lastRespawn = null;
    this.inventory = null;
    this.inventoryCandidate = null;
    this.lastObserved = null;
    this.actionContexts = new Map();
    this.currentActivity = null;


    for (const world of this.worlds) {
      for (const [type, rows] of [["event", world.events], ["facility", world.facilities],
        ["visited_region", world.visited_regions], ["personal_change", world.personal_changes], ["action_receipt", world.recent_queries]])
        for (const row of rows || []) this.archiveEvidence(type, row, { source: "retained_notebook", original_receipt: false },
          { world_id: world.world_id, dimension: row.dimension, at: row.at || row.last_confirmed_at || null });
    }
  }
  archiveEvidence(type, content, provenance, scope = {}) {
    if (!this.evidenceArchive) return null;
    const value = { type, world_id: Object.hasOwn(scope, "world_id") ? scope.world_id : this.worldId,
      dimension: scope.dimension ?? this.lastObserved?.world?.dimension ?? null,
      at: scope.at ?? content?.at ?? content?.finished_at ?? null, content, provenance };
    const id = makeEvidence(value).id;
    this.evidenceArchive.append(value).catch(this.onError);
    return id;
  }
  at() { return new Date(this.now()).toISOString(); }
  event(kind, message, fields = {}) {
    const raw = { id: randomUUID(), kind, at: this.at(), session_id: this.sessionId, actor_name: this.actorName,
      dimension: this.lastObserved?.world?.dimension || null, message, ...fields };
    const evidenceId = this.archiveEvidence("event", raw, { source: "journal_event", original_receipt: false });
    const value = compactEvent({ ...raw, message: text(message), ...(evidenceId ? { evidence_id: evidenceId } : {}) });
    this.world.events.push(value);
    if (this.world.events.length > EVENT_LIMIT) {
      let remove = 0;


      for (let i = 1; i < this.world.events.length - RECENT_EVENT_PROTECTION; i++)
        if (priority(this.world.events[i]) < priority(this.world.events[remove])) remove = i;
      this.world.events.splice(remove, 1);
      this.world.truncated.events++;
    }
    this.world.updated_at = value.at;
    return value;
  }




  checkFacilities(observation, blockName) {
    const dimension = observation.world?.dimension, captured = observation.meta?.captured_at;
    if (this.worldId == null || typeof dimension !== "string" || !dimension || !validAt(captured)) return false;
    const at = new Date(captured).toISOString(), changes = [];
    for (const object of observation.nearby_objects?.objects || []) {
      const location = { dimension, position: blockPosition(object.position) };
      if (!facilityName(object.name) || !location.position) continue;
      const index = this.world.facilities.findIndex(value => facilityKey(value) === facilityKey(location)), previous = this.world.facilities[index];
      if (previous?.name === object.name) continue;
      const facility = { name: object.name, ...location, last_confirmed_at: at, source: { kind: "nearby_scan" } };
      if (previous) this.world.facilities[index] = facility;
      else this.world.facilities.push(facility);
      changes.push({ operation: previous ? "replaced" : "confirmed", facility: clone(facility) });
      if (this.world.facilities.length > FACILITY_LIMIT) {
        this.world.facilities.sort((a, b) => a.last_confirmed_at.localeCompare(b.last_confirmed_at));
        changes.push({ operation: "evicted", previous: clone(this.world.facilities.shift()), at });
        this.world.truncated.facilities++;
      }
    }
    if (blockName && !(Date.parse(at) - (this.facilitiesCheckedAt ?? -Infinity) < FACILITY_CHECK_MS)) {
      this.facilitiesCheckedAt = Date.parse(at);
      for (let index = this.world.facilities.length - 1; index >= 0; index--) {
        const facility = this.world.facilities[index];
        if (facility.dimension !== dimension) continue;
        const name = blockName(facility.position);
        if (name == null || name === facility.name) continue;
        this.world.facilities.splice(index, 1);
        changes.push({ operation: "removed", previous: clone(facility), observed_name: name, at });
      }
    }
    for (const change of changes) this.archiveEvidence("facility", change, { source: "nearby_scan" }, { dimension, at });
    return changes.length > 0;
  }
  observe(observation, { activeAction = null, blockName = null, portals = null } = {}) {
    if (!observation?.connected) { this.inventoryCandidate = null; this.lastObserved = observation || null; return false; }
    const session = observation.meta?.session_id || this.sessionId;
    const actor = observation.self?.username || this.actorName;
    const newSession = session !== this.sessionId || actor !== this.actorName;
    if (newSession) {
      this.inventory = null;
      this.inventoryCandidate = null;
      this.lastRegion = null;
      this.lastDeath = null;
      this.lastRespawn = null;
    }
    this.sessionId = session;
    this.actorName = actor;
    this.lastObserved = observation;
    let changed = this.visit(observation);
    if (this.checkFacilities(observation, blockName)) changed = true;
    if (this.world && portals && portals.dimension === observation.world?.dimension
      && observePortals(this.world, portals, { at: observation.meta?.captured_at || this.at(), blockName })) changed = true;
    if (observePersonalBlocks(this.world, { dimension: observation.world?.dimension,
      blocks: visiblePersonalBlocks(observation), at: observation.meta?.captured_at, source: "direct_view" })) {
      this.personalRevision++;
      changed = true;
    }
    if (checkOwnItems(this.world, { dimension: observation.world?.dimension, blockName, at: observation.meta?.captured_at })) {
      this.personalRevision++;
      changed = true;
    }
    for (const [field, kind] of [["last_death", "death"], ["last_respawn", "respawn"]]) {
      const value = observation.self?.[field];
      const signature = value ? JSON.stringify(value) : null;
      const key = kind === "death" ? "lastDeath" : "lastRespawn";
      if (signature && signature !== this[key]) {


        const identity = JSON.stringify({ kind, at: value.at || null, actor_name: actor,
          dimension: value.dimension || observation.world?.dimension || null, position: position(value.position) });
        const existing = this.world.events.find(event => event.kind === kind && event.source_signature === identity);
        if (!existing) {
          const damage = (observation.recent_events || []).filter(event => event.type === "damage"
            && (!event.target || event.target === actor) && (event.seconds_ago ?? 0) <= 15);
          this.event(kind, kind === "death" ? "I died." : "I respawned.", {
            at: value.at || this.at(), source_signature: identity, position: position(value.position),
            dimension: value.dimension || observation.world?.dimension || null, cause: value.cause ?? null,
            ...(value.cause_source ? { cause_source: text(value.cause_source) } : {}),
            ...(value.notice ? { notice: text(value.notice), notice_source: text(value.notice_source || null) } : {}),
            ...(kind === "death" ? { recent_damage_types: [...new Set(damage.map(event => event.damage_type).filter(Boolean))] } : {}),
          });
          if (kind === "death") this.world.stats.deaths++;
          if (kind === "respawn") this.homeFromRespawn(value, observation);
          changed = true;
        } else {


          for (const field of ["cause", "cause_source", "notice", "notice_source"]) {
            if (value[field] != null && existing[field] !== value[field]) {
              existing[field] = text(value[field]);
              existing.updated_at = this.at();
              changed = true;
            }
          }
        }
        this.inventoryCandidate = null;
      }
      this[key] = signature;
    }
    return this.observeInventory(observation, activeAction) || changed;
  }
  visit(observation) {
    const p = position(observation.self?.position), dimension = observation.world?.dimension;
    if (!p || !dimension || observation.self?.is_alive === false) return false;
    const origin = { x: Math.floor(p.x / 16) * 16, z: Math.floor(p.z / 16) * 16 };
    const key = `${dimension}:${origin.x},${origin.z}`;
    let region = this.world.visited_regions.find(region => region.dimension === dimension
      && region.origin.x === origin.x && region.origin.z === origin.z);
    const entered = key !== this.lastRegion;
    if (!region) {
      region = { dimension, origin, size: 16, visits: 0, first_at: this.at(), last_at: this.at(), last_position: p,
        first_actor_name: this.actorName, last_actor_name: this.actorName, last_session_id: this.sessionId };
      this.world.visited_regions.push(region);
      if (this.world.visited_regions.length > REGION_LIMIT) {
        this.world.visited_regions.sort((a, b) => a.last_at.localeCompare(b.last_at));
        this.world.visited_regions.shift();
        this.world.truncated.visited_regions++;
      }
    }
    if (entered) region.visits++;
    region.last_at = this.at();
    region.last_position = p;
    region.last_actor_name = this.actorName;
    region.last_session_id = this.sessionId;
    this.lastRegion = key;
    if (entered) {
      this.world.updated_at = this.at();
      this.archiveEvidence("visited_region", region, { source: "visited_region", historical: true },
        { dimension, at: region.last_at });
    }
    return entered;
  }
  observeInventory(observation, activeAction) {
    const value = observation.self?.inventory;
    const guiAction = activeAction && (GUI_ACTIONS.has(activeAction.name)
      || activeAction.name === "inspect" && ["container", "trades"].includes(activeAction.args?.kind));
    if (!isObject(value?.counts) || value.window_open !== false || guiAction || observation.self?.is_alive === false) {
      this.inventoryCandidate = null;
      return false;
    }
    if (Object.values(value.counts).some(count => !Number.isFinite(count) || count < 0)) {
      this.inventoryCandidate = null;
      return false;
    }
    const counts = Object.fromEntries(Object.entries(value.counts).filter(([, count]) => Number.isFinite(count) && count > 0).sort());
    const signature = JSON.stringify(counts), now = this.now();
    const sample = observation.meta?.revision === undefined ? null
      : `${observation.meta.session_id}:${observation.meta.revision}`;
    if (!this.inventoryCandidate || this.inventoryCandidate.signature !== signature) {
      this.inventoryCandidate = { signature, counts, since: now, sample };
      return false;
    }


    if (now - this.inventoryCandidate.since < 250 || sample && this.inventoryCandidate.sample === sample) return false;
    this.inventoryCandidate.sample = sample;
    if (this.inventory?.signature === signature) return false;
    const previous = this.inventory;
    this.inventory = { signature, counts, at: observation.meta?.captured_at || this.at() };
    this.world.stats.inventory_observations++;
    if (!previous) return true;
    const changes = [...new Set([...Object.keys(previous.counts), ...Object.keys(counts)])]
      .map(name => ({ name, before: previous.counts[name] || 0, after: counts[name] || 0,
        change: (counts[name] || 0) - (previous.counts[name] || 0) })).filter(item => item.change);
    if (!changes.length) return false;
    this.event("inventory_change", "What I'm carrying changed.", {
      position: position(observation.self?.position), inventory_changes: changes,
      inventory_change_count: changes.length,
      compared_at: { before: previous.at, after: this.inventory.at },
    });
    return true;
  }
  actionStarted(action) {
    this.actionContexts.set(action.id, { session_id: this.sessionId, actor_name: this.actorName,
      dimension: this.lastObserved?.world?.dimension || null,
      activity_context: activityContext(action.activity_context), progress: [] });
  }
  actionProgress(action, report) {
    const context = this.actionContexts.get(action.id);
    if (context && ["block_placed", "block_broken", "block_effect"].includes(report?.kind) && report.changed === true)
      context.progress.push(clone(report));
  }
  rememberFacilities(outcome, context = {}) {
    if (this.worldId == null) return [];
    const scope = outcome.details?.scope;
    if (scope?.world_id != null && scope.world_id !== this.worldId) return [];
    const dimension = scope?.dimension || context.dimension;
    if (typeof dimension !== "string" || !dimension || !validAt(outcome.finished_at)) return [];
    const at = new Date(outcome.finished_at).toISOString();
    const changes = [];
    for (const { block, kind } of facilityEvidence(outcome)) {
      const location = { dimension, position: blockPosition(block.position) }, key = facilityKey(location);
      const index = this.world.facilities.findIndex(value => facilityKey(value) === key), previous = this.world.facilities[index];
      if (previous && previous.last_confirmed_at > at) continue;
      if (!facilityName(block.name)) {
        if (previous) { this.world.facilities.splice(index, 1); changes.push({ operation: "removed", previous: clone(previous), observed_name: block.name, at }); }
        continue;
      }
      const facility = { name: block.name, ...location, last_confirmed_at: at,
        source: { kind, ...(block.knowledge ? { knowledge: clone(block.knowledge) } : {}), ...(outcome.id ? { action_id: outcome.id } : {}) } };
      if (previous) this.world.facilities[index] = facility;
      else this.world.facilities.push(facility);
      changes.push({ operation: previous ? previous.name === facility.name ? "reconfirmed" : "replaced" : "confirmed", facility: clone(facility) });
      if (this.world.facilities.length > FACILITY_LIMIT) {
        this.world.facilities.sort((a, b) => a.last_confirmed_at.localeCompare(b.last_confirmed_at));
        const removed = this.world.facilities.shift();
        this.world.truncated.facilities++;
        changes.push({ operation: "evicted", previous: clone(removed), at });
      }
    }
    return changes;
  }
  outcome(outcome) {
    const context = this.actionContexts.get(outcome.id) || { session_id: this.sessionId, actor_name: this.actorName,
      dimension: this.lastObserved?.world?.dimension || null };
    this.actionContexts.delete(outcome.id);


    if (outcome.name !== "recall") {
      const id = this.archiveEvidence("action_receipt", { outcome: clone(outcome), context: clone(context) },
        { source: "action_result", action_id: outcome.id, original_receipt: true },
        { world_id: outcome.details?.scope?.world_id ?? this.worldId,
          dimension: outcome.details?.scope?.dimension || context.dimension, at: outcome.finished_at });
      if (id) outcome.evidence_id = id;
    }
    for (const change of this.rememberFacilities(outcome, context))
      this.archiveEvidence("facility", change, { source: "action_receipt", action_id: outcome.id },
        { dimension: change.facility?.dimension || change.previous?.dimension || context.dimension, at: outcome.finished_at });
    const revision = personalChangeRevision(this.world);
    for (const change of rememberPersonalChanges(this.world, this.worldId, outcome, context, context.progress))
      this.archiveEvidence("personal_change", change, { source: "confirmed_own_change", action_id: outcome.id },
        { dimension: change.dimension, at: outcome.finished_at });
    const sighted = observePersonalBlocks(this.world, { dimension: outcome.details?.scope?.dimension || context.dimension,
      blocks: facilityEvidence(outcome).map(value => value.block), at: outcome.finished_at,
      source: "action_receipt", action_id: outcome.id });
    if (sighted || personalChangeRevision(this.world) !== revision) this.personalRevision++;
    const { progress, activity_context, ...identity } = context;
    this.world.stats.action_results++;
    if (isQuery(outcome) && outcome.status === "completed") {
      this.world.stats.queries++;
      const summary = querySummary(outcome);
      const center = summary.center || (outcome.args?.kind === "area" || outcome.name === "find"
        ? this.lastObserved?.self?.position : null);
      const key = createHash("sha256").update(JSON.stringify({ action: outcome.name,
        args: Object.fromEntries(Object.entries(outcome.args || {}).filter(([key]) => key !== "timeout_ms")),
        actor: context.actor_name, dimension: context.dimension,
        center: position(center) && { x: Math.floor(center.x), y: Math.floor(center.y), z: Math.floor(center.z) },
      })).digest("hex").slice(0, 16);
      const previous = this.world.recent_queries.find(query => query.query_key === key);
      if (previous) this.world.recent_queries.splice(this.world.recent_queries.indexOf(previous), 1);
      this.world.recent_queries.push({ id: outcome.id, query_key: key, ...identity, ...summary,
        first_at: previous?.first_at || summary.at, observation_count: (previous?.observation_count || 0) + 1 });
      if (this.world.recent_queries.length > QUERY_LIMIT) {
        this.world.recent_queries.shift();
        this.world.truncated.queries++;
      }
    } else {
      const details = outcome.details || {}, compact = compactOutcome(outcome);
      this.event("action_result", text(outcome.message), { action: outcome.name, status: outcome.status,
        ...identity, ...(activity_context ? { activity_context } : {}),
        action_id: outcome.id, args: compact.args,
        position: position(details.final_position || details.position || this.lastObserved?.self?.position),
        result: compact.details,
      });
    }
    if (outcome.name === "sleep" && outcome.status === "completed") this.homeFromSleep(outcome, context);
    if (outcome.details?.route?.name) this.routeWalked(outcome);
    this.world.updated_at = outcome.finished_at || this.at();
  }


  rememberPlace(args = {}, observation = this.lastObserved) {
    const fail = (message, details = {}) => ({ status: "failed", message, details: { ...details, places_count: this.world.places.length } });
    if (this.worldId == null) return fail("I can't keep places while this world isn't identified.");
    const name = placeName(args.name), key = placeKey(name);
    if (!name) return fail("A place needs a name.");
    if (name.length > PLACE_POLICY.name_characters) return fail(`A place name can be at most ${PLACE_POLICY.name_characters} characters.`);
    const index = this.world.places.findIndex(place => placeKey(place.name) === key), previous = this.world.places[index];
    if (args.forget === true) {
      if (!previous) return fail(`I have no place called ${name} to forget.`, { names: this.world.places.map(place => place.name) });
      this.world.places.splice(index, 1);
      this.world.updated_at = this.at();
      return { status: "completed", message: `I forgot the place called ${previous.name}.`, details: { operation: "forgotten", previous: clone(previous), places_count: this.world.places.length } };
    }
    const newName = args.new_name == null ? null : placeName(args.new_name);
    if (args.new_name != null && (!newName || newName.length > PLACE_POLICY.name_characters)) return fail(`A new place name needs 1 to ${PLACE_POLICY.name_characters} characters.`);
    if (newName && !previous) return fail(`I have no place called ${name} to rename.`, { names: this.world.places.map(place => place.name) });
    const finalName = newName || name, finalKey = placeKey(finalName);
    const clash = this.world.places.find(place => placeKey(place.name) === finalKey && place !== previous);
    if (newName && clash) return fail(`I already have a place called ${clash.name}; forget or rename it first.`);
    let position = null, dimension = observation?.world?.dimension ?? null, known_by = null;
    if (args.position) { position = cellOf(args.position); known_by = "given"; }
    else if (args.player) {
      const found = playerCell(observation, args.player);
      if (!found) return fail(`I can't tell where ${args.player} is right now, so I didn't save the place.`, { player: args.player });
      ({ position, known_by } = found);
    } else if (newName && previous) ({ position, dimension } = previous);
    else { position = cellOf(observation?.self?.position); known_by = "where_i_stand"; }
    if (!position || typeof dimension !== "string" || !dimension) return fail("I don't know where I am right now, so I didn't save the place.");
    const note = args.note != null ? String(args.note).trim().slice(0, PLACE_POLICY.note_characters) || null : newName ? previous.note : null;
    const requestedBy = typeof args.requested_by === "string" && args.requested_by.trim() ? args.requested_by.trim() : null;
    const place = { name: finalName, position, dimension, note, set_by: requestedBy ? "player" : "self",
      ...(requestedBy ? { requested_by: requestedBy } : {}), set_how: "remember_place", set_at: this.at() };
    const operation = newName ? "renamed" : previous ? "updated" : "saved";
    const evicted = this.putPlace(place, previous);
    return { status: "completed", message: newName ? `I renamed ${previous.name} to ${finalName}.`
      : `I'll remember ${finalName} at (${position.x}, ${position.y}, ${position.z}).`,
      details: { operation, place: clone(place), ...(previous ? { previous: clone(previous) } : {}), ...(known_by ? { position_from: known_by } : {}),
        ...(evicted ? { evicted: clone(evicted) } : {}), places_count: this.world.places.length } };
  }


  putPlace(place, previous = null) {
    if (previous) this.world.places.splice(this.world.places.indexOf(previous), 1);
    this.world.places.push(place);
    this.world.places.sort(placeOrder);
    this.world.updated_at = place.set_at;
    if (this.world.places.length <= PLACE_POLICY.limit) return null;
    const candidates = this.world.places.filter(value => value !== place && placeKey(value.name) !== PLACE_POLICY.home);
    const oldest = candidates.reduce((a, b) => a.set_at <= b.set_at ? a : b);
    this.world.places.splice(this.world.places.indexOf(oldest), 1);
    this.world.truncated.places = (this.world.truncated.places || 0) + 1;
    return oldest;
  }



  rememberRoute(args = {}, observation = this.lastObserved, trailOf = () => []) {
    const fail = (message, details = {}) => ({ status: "failed", message, details: { ...details, routes_count: this.world.routes.length } });
    if (this.worldId == null) return fail("I can't keep routes while this world isn't identified.");
    const name = routeName(args.name), key = routeKey(name);
    if (!name) return fail("A route needs a name.");
    if (name.length > ROUTE_POLICY.name_characters) return fail(`A route name can be at most ${ROUTE_POLICY.name_characters} characters.`);
    const index = this.world.routes.findIndex(route => routeKey(route.name) === key), previous = this.world.routes[index];
    const names = () => ({ names: this.world.routes.map(route => route.name) });
    const note = args.note != null ? String(args.note).trim().slice(0, ROUTE_POLICY.note_characters) || null : previous?.note ?? null;
    if (args.forget === true) {
      if (!previous) return fail(`I have no route called ${name} to forget.`, names());
      this.world.routes.splice(index, 1);
      this.world.updated_at = this.at();
      return { status: "completed", message: `I forgot the route called ${previous.name}.`,
        details: { operation: "forgotten", previous: routeSummary(previous), routes_count: this.world.routes.length } };
    }
    if (args.new_name != null) {
      const newName = routeName(args.new_name);
      if (!newName || newName.length > ROUTE_POLICY.name_characters) return fail(`A new route name needs 1 to ${ROUTE_POLICY.name_characters} characters.`);
      if (!previous) return fail(`I have no route called ${name} to rename.`, names());
      const clash = this.world.routes.find(route => routeKey(route.name) === routeKey(newName) && route !== previous);
      if (clash) return fail(`I already have a route called ${clash.name}; forget or rename it first.`);
      this.world.routes[index] = { ...previous, name: newName, note };
      this.world.updated_at = this.at();
      return { status: "completed", message: `I renamed the route ${previous.name} to ${newName}.`,
        details: { operation: "renamed", route: routeSummary(this.world.routes[index]), routes_count: this.world.routes.length } };
    }
    const dimension = observation?.world?.dimension;
    if (typeof dimension !== "string" || !dimension) return fail("I don't know which dimension I'm in right now, so I didn't save the route.");

    const named = typeof args.walker === "string" && args.walker.trim() ? args.walker.trim() : null;
    const walker = named && named.toLowerCase() !== String(observation?.self?.username || "").toLowerCase() ? named : null;
    const ends = { dimension, from: cellOf(args.from), to: cellOf(args.to) };
    let made = routeFromTrail(trailOf(walker), ends), instead = null;


    if (made.problem && walker && ends.from && ends.to) {
      const own = routeFromTrail(trailOf(null), ends);
      if (!own.problem) { instead = { walker, problem: made.problem }; made = own; }
    }
    if (made.problem) return fail(routeProblem(made, walker), { problem: made.problem, walker: walker ?? "self", ...(made.walk ? { walk_seen: made.walk } : {}) });
    const requestedBy = typeof args.requested_by === "string" && args.requested_by.trim() ? args.requested_by.trim() : null;
    const walkedBy = instead ? null : walker;
    const route = { name, dimension, points: made.points, note, walked_by: walkedBy ?? "self", set_by: requestedBy ? "player" : "self",
      ...(requestedBy ? { requested_by: requestedBy } : {}), set_how: "remember_route", set_at: this.at() };
    const evicted = this.putRoute(route, previous), summary = routeSummary(route);
    const at = point => `(${point.x}, ${point.y}, ${point.z})`;
    return { status: "completed", message: `${instead ? `I didn't see all of ${walker}'s walk between those points, so I kept the way I walked there myself. ` : ""}I'll remember ${name}: ${summary.points} points along the way ${walkedBy ? `${walkedBy} walked` : "I walked"} from ${at(summary.from)} to ${at(summary.to)}, about ${summary.length_blocks} blocks, heights ${summary.lowest_y} to ${summary.highest_y}. I can walk it either way, joining and leaving it at any point.`,
      details: { operation: previous ? "updated" : "saved", route: summary, walk_seconds: made.seconds, ...(instead ? { instead_of: instead } : {}), ...(previous ? { previous: routeSummary(previous) } : {}),
        ...(evicted ? { evicted: routeSummary(evicted) } : {}), routes_count: this.world.routes.length } };
  }
  putRoute(route, previous = null) {
    if (previous) this.world.routes.splice(this.world.routes.indexOf(previous), 1);
    this.world.routes.push(route);
    this.world.updated_at = route.set_at;
    if (this.world.routes.length <= ROUTE_POLICY.limit) return null;
    this.world.truncated.routes = (this.world.truncated.routes || 0) + 1;
    return this.world.routes.shift();
  }

  walkRoutes(dimension) {
    return this.world.routes.filter(route => route.dimension === dimension).map(route => ({ name: route.name, points: pointsOf(route),
      length_blocks: +routeLength(pointsOf(route)).toFixed(1) }));
  }


  routeWalked(outcome) {
    if (!validAt(outcome.finished_at)) return;
    for (const used of outcome.details.route_walks || [outcome.details.route]) {
      const route = this.world.routes.find(value => routeKey(value.name) === routeKey(used?.name));
      if (!route) continue;
      const walks = route.walks || { times: 0, arrived: 0 }, arrived = used.status === "walked";
      route.walks = { times: walks.times + 1, arrived: walks.arrived + (arrived ? 1 : 0), last_at: new Date(outcome.finished_at).toISOString(),
        last_status: used.status, ...(Number.isFinite(used.seconds) ? { last_seconds: used.seconds } : {}) };
    }
  }


  markBed(bed, how, at) {
    if (this.worldId == null || !bed?.position || typeof bed.dimension !== "string" || !bed.dimension) return null;
    const home = this.world.places.find(place => placeKey(place.name) === PLACE_POLICY.home);
    const name = !home || home.set_by === "automatic" ? PLACE_POLICY.home : PLACE_POLICY.own_bed;
    const previous = this.world.places.find(place => placeKey(place.name) === name);

    if (previous && previous.dimension === bed.dimension && cellDistance(previous.position, bed.position) <= PLACE_POLICY.same_bed_blocks) return null;
    const place = { name, position: bed.position, dimension: bed.dimension,
      note: `${(bed.name || "bed").replace(/_/g, " ")} I ${how === "respawned_at_bed" ? "respawned at" : "slept in"}`,
      set_by: "automatic", set_how: how, set_at: at };
    const evicted = this.putPlace(place, previous);
    this.event("place_change", name === PLACE_POLICY.home ? "I marked home at my bed." : "I marked the bed I use; home stays where it was set.",
      { place: clone(place), ...(previous ? { previous: clone(previous) } : {}), ...(evicted ? { evicted: clone(evicted) } : {}) });
    return place;
  }
  homeFromSleep(outcome, context = {}) {
    const details = outcome.details || {}, chosen = details.bed_choice?.chosen;

    if (details.bed_choice?.placed) return null;
    const position = blockPosition(chosen?.position) || blockPosition(details.block?.position) || cellOf(outcome.args?.target?.position);
    if (!position || !validAt(outcome.finished_at)) return null;
    const facility = this.world.facilities.find(value => value.position.x === position.x && value.position.y === position.y && value.position.z === position.z);
    return this.markBed({ position, dimension: details.scope?.dimension || context.dimension,
      name: chosen?.name || details.block?.name || facility?.name || "bed" }, "slept_in_bed", new Date(outcome.finished_at).toISOString());
  }


  homeFromRespawn(respawn, observation) {
    const at = cellOf(respawn?.position), dimension = respawn?.dimension || observation?.world?.dimension;
    if (!at || !dimension) return null;
    const beds = this.world.facilities.filter(value => value.dimension === dimension && /(?:^|_)bed$/.test(value.name)
      && cellDistance(value.position, at) <= PLACE_POLICY.respawn_bed_blocks)
      .sort((a, b) => cellDistance(a.position, at) - cellDistance(b.position, at));
    if (!beds.length) return null;
    return this.markBed({ position: beds[0].position, dimension, name: beds[0].name }, "respawned_at_bed",
      validAt(respawn.at) ? new Date(respawn.at).toISOString() : this.at());
  }


  ownItems(options) { return this.worldId == null ? [] : ownItems(this.world, options); }
  ownItemsView(observation = this.lastObserved, options) { return this.worldId == null ? { items: [] } : ownItemsView(this.world, observation, options); }


  knownPortalsView(observation = this.lastObserved) { return this.worldId == null ? { portals: [] } : knownPortalsView(this.world, observation); }
  recordPortalTravel(crossing) { return this.worldId != null && recordPortalTravel(this.world, { ...crossing, at: this.at() }); }
  recordPlayerPortal(use) { return this.worldId != null && recordPlayerPortal(this.world, use, { at: this.at() }); }
  activity(previous, current) {
    this.currentActivity = activityContext(current);
    if (previous?.intent === current?.intent) return;
    this.event("activity_change", "I changed my plans.", { intent: text(current?.intent || null), intent_is_plan: true });
  }


  snapshot() {
    return clone({ version: 1, world_id: this.worldId, session_id: this.sessionId, actor_name: this.actorName, as_of: this.at(),
      events: this.world.events, visited_regions: this.world.visited_regions, recent_queries: this.world.recent_queries,
      facilities: this.world.facilities, places: this.world.places, routes: this.world.routes.map(routeSummary),
      personal_changes: projectPersonalChanges(this.world, this.lastObserved, this.currentActivity),
      stats: this.world.stats, truncated: this.world.truncated });
  }

  export() { return clone({ version: 1, worlds: this.worlds }); }

  exportJournal() { return { version: 1, worlds: this.worlds.map(world => clone(journalWorld(world))) }; }

  exportPersonalChanges() {
    return { version: 1, worlds: this.worlds.filter(world => world.world_id).map(world => clone({ world_id: world.world_id,
      ...(world.personal_changes_version === 1 ? { personal_changes_version: 1 } : {}), locations: world.personal_changes })) };
  }
}




export function replayFacilityReceipts({ worldId, restored = null, personalChanges = null, records = [] } = {}) {
  if (typeof worldId !== "string" || !worldId) throw new TypeError("Facility replay needs an explicitly verified world ID.");
  const journal = new PlayExperience({ worldId, restored, personalChanges }), seen = new Set(), changes = [];
  const canonical = new Set(["play_action_completed", "play_action_failed", "play_action_cancelled"]);
  const ordered = records.filter(record => canonical.has(record.kind) && record.outcome)
    .toSorted((a, b) => (a.outcome.finished_at || a.timestamp || "").localeCompare(b.outcome.finished_at || b.timestamp || ""));
  for (const record of ordered) {
    const outcome = record.outcome;
    if (!outcome.id || seen.has(outcome.id)) continue;
    seen.add(outcome.id);
    changes.push(...journal.rememberFacilities(outcome, { dimension: outcome.details?.scope?.dimension || record.dimension })
      .map(change => ({ ...change, action_id: outcome.id })));
  }
  return { facilities: clone(journal.world.facilities), truncated_facilities: journal.world.truncated.facilities,
    processed_receipts: seen.size, changes };
}





export function replayPersonalChangeReceipts({ worldId, restored = null, personalChanges = null, records = [] } = {}) {
  if (typeof worldId !== "string" || !worldId) throw new TypeError("Personal change replay needs an explicitly verified world ID.");
  const journal = new PlayExperience({ worldId, restored, personalChanges }), contexts = new Map(), progress = new Map(), seen = new Set();
  const ordered = [...records].sort((a, b) => (a.timestamp || a.outcome?.finished_at || "").localeCompare(b.timestamp || b.outcome?.finished_at || ""));
  const starts = new Map(), applications = [], appliedWindows = [], batches = new Map();
  for (const record of ordered) {
    if (record.node === "apply_play_decision" && record.kind === "step_started") starts.set(`${record.run_id}:${record.step_id}`, record);
    if (record.node === "apply_play_decision" && record.kind === "step_completed" && record.output?.applied === true) {
      const start = starts.get(`${record.run_id}:${record.step_id}`), decision = start?.input?.decision;
      const saved = record.output?.task_state?.play;
      if (start && !appliedWindows.some(value => value.run_id === record.run_id && value.start === start.timestamp && value.end === record.timestamp))
        appliedWindows.push({ start: start.timestamp, end: record.timestamp, run_id: record.run_id });
      const intention = activityContext(decision?.activity || saved?.activity);
      if (start && intention && (saved?.world_id == null || saved.world_id === worldId)
        && ["start", "queue", "replace"].includes(decision?.action?.mode)
        && !applications.some(value => value.start === start.timestamp && value.end === record.timestamp && value.run_id === record.run_id))
        applications.push({ start: start.timestamp, end: record.timestamp, run_id: record.run_id, decision, intention,
          inherited_intention: decision.activity == null });
    }
    if (["play_action_queued", "play_action_started"].includes(record.kind) && record.action?.id) {
      const action = record.action, prior = contexts.get(action.id) || {};
      contexts.set(action.id, { ...prior, session_id: record.session_id || prior.session_id,
        ...(action.activity_context ? { activity_context: activityContext(action.activity_context) } : {}) });
      if (record.kind === "play_action_queued" && action.batch_id) {
        if (!batches.has(action.batch_id)) batches.set(action.batch_id, []);
        if (!batches.get(action.batch_id).some(value => value.action.id === action.id)) batches.get(action.batch_id).push(record);
      }
    }
    if (record.kind === "play_action_progress" && record.action?.id && record.report) {
      if (!progress.has(record.action.id)) progress.set(record.action.id, []);
      progress.get(record.action.id).push(record.report);
    }
  }



  for (const batch of batches.values()) {
    batch.sort((a, b) => a.action.batch_index - b.action.batch_index);
    const matches = applications.filter(value => batch.every(record => record.timestamp >= value.start && record.timestamp <= value.end)
      && JSON.stringify(batch.map(record => ({ name: record.action.name, args: record.action.args })))
        === JSON.stringify(value.decision.action.actions)
      && (!value.inherited_intention || !appliedWindows.some(other => other.run_id !== value.run_id && other.start <= value.end && other.end >= value.start)));
    if (matches.length !== 1) continue;
    for (const record of batch) {
      const context = contexts.get(record.action.id);
      context.activity_context ||= matches[0].intention;
    }
  }
  const canonical = new Set(["play_action_completed", "play_action_failed", "play_action_cancelled"]);
  let newChanges = 0;
  for (const record of ordered) {
    const outcome = record.outcome;
    if (!canonical.has(record.kind) || !outcome?.id || seen.has(outcome.id)) continue;
    seen.add(outcome.id);
    const context = { ...(contexts.get(outcome.id) || {}), dimension: outcome.details?.scope?.dimension || record.dimension };
    newChanges += rememberPersonalChanges(journal.world, worldId, outcome, context, progress.get(outcome.id)).length;
    observePersonalBlocks(journal.world, { dimension: context.dimension, blocks: facilityEvidence(outcome).map(value => value.block),
      at: outcome.finished_at, source: "action_receipt", action_id: outcome.id });
  }
  return { experience: journal.export(), personal_changes: clone(journal.world.personal_changes),
    processed_receipts: seen.size, added_changes: newChanges };
}
