


import { createHash } from "node:crypto";
const copy = value => structuredClone(value);
const point = value => value && [value.x, value.y, value.z].every(Number.isInteger)
  ? { x: value.x, y: value.y, z: value.z } : null;
const validAt = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const stamp = value => validAt(value) ? new Date(value).toISOString() : null;
const keyOf = value => `${value.dimension}:${value.position.x},${value.position.y},${value.position.z}`;
const blockName = value => typeof value === "string" && /^[a-z0-9_]+$/.test(value);
const array = value => Array.isArray(value) ? value : [];
const limitText = value => typeof value === "string" ? value.slice(0, 600) : null;
const revisions = new WeakMap(), projections = new WeakMap();
const properties = value => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([, item]) => ["string", "number", "boolean"].includes(typeof item)).sort()) : undefined;
export const PERSONAL_CHANGE_LIMIT = 48;

export function activityContext(value) {
  if (!value || typeof value.intent !== "string" || !value.intent.trim()) return null;
  return { intent: limitText(value.intent), ...(typeof value.reason === "string" ? { reason: limitText(value.reason) } : {}),
    intent_is_plan: true };
}

function knownBlock(block, fallbackPosition) {
  if (!block || block.loaded === false || block.current_state_known === false || !blockName(block.name)) return null;
  if (block.knowledge && !["current_view", "interaction_confirmed"].includes(block.knowledge.kind)) return null;
  const position = point(block.position || fallbackPosition);
  if (!position) return null;
  return { position, name: block.name, ...(Number.isInteger(block.state_id) ? { state_id: block.state_id } : {}),
    ...(properties(block.properties) ? { properties: properties(block.properties) } : {}),
    ...(block.knowledge ? { knowledge: copy(block.knowledge) } : {}) };
}

function beforeBlock(block, position) {



  const witnessed = block?.knowledge?.kind === "current_view" && block.knowledge.source === "direct_view"
    || block?.knowledge?.kind === "interaction_confirmed" && block.knowledge.source === "self_interaction";
  const known = witnessed ? knownBlock(block, position) : null;
  if (known) return { ...known, state_known: true };


  const seen = block?.last_seen;
  return { state_known: false, ...(seen && blockName(seen.name) ? { last_seen: {
    name: seen.name, ...(point(seen.position || position) ? { position: point(seen.position || position) } : {}),
    ...(properties(seen.properties) ? { properties: properties(seen.properties) } : {}),
    ...(stamp(seen.last_seen_at) ? { at: stamp(seen.last_seen_at) } : {}) } } : {}) };
}

const stateKey = block => JSON.stringify([block.name, block.state_id ?? null, properties(block.properties) || null]);
const distinctState = (before, after) => before.name !== after.name
  || before.state_id !== undefined && after.state_id !== undefined && before.state_id !== after.state_id
  || before.properties && after.properties && JSON.stringify(before.properties) !== JSON.stringify(after.properties);



export function personalChangeEvidence(outcome, progress = []) {
  if (!["completed", "partial", "interrupted", "failed", "unknown"].includes(outcome?.status)) return [];
  const details = outcome.details || {}, reported = [], summarized = [];
  const fact = (value, kind) => {
    if (value?.changed !== true) return null;
    const after = knownBlock(value.after || value.actual, value.position);
    if (!after) return null;
    const before = beforeBlock(value.before, after.position);
    if (before.state_known && keyOf({ dimension: "", position: before.position }) !== keyOf({ dimension: "", position: after.position })) return null;
    if (before.state_known && !distinctState(before, after)) return null;
    return { key: `${after.position.x},${after.position.y},${after.position.z}:${stateKey(after)}`, before, after, evidence: value.basis || kind };
  };
  const add = (value, kind) => { const found = fact(value, kind); if (found) summarized.push(found); };
  for (const value of [...array(progress), ...array(details.progress)]) {
    const kind = { block_placed: "progress.block_placed", block_broken: "progress.block_broken", block_effect: "progress.block_effect" }[value?.kind];
    const found = kind && fact(value, kind), index = sequence(value?.change_index);


    if (found) reported.push(index === null ? found : { ...found, result_key: found.key, key: `change:${index}`, change_index: index });
  }
  for (const value of array(details.changes)) add(value, `${outcome.name}.changed_block`);
  for (const value of array(details.block_effects)) add(value, `${outcome.name}.block_effect`);
  const bucket = details.bucket_effect;
  if (outcome.name === "use" && ["place", "collect"].includes(bucket?.kind)

    && (bucket.inventory_confirmed === true || bucket.creative_confirmed === true) && bucket.location_confirmed === true && bucket.changed === true
    && point(bucket.expected_position) && point(bucket.after?.position)
    && keyOf({ dimension: "", position: bucket.expected_position }) === keyOf({ dimension: "", position: bucket.after.position }))
    add(bucket, "use.verified_bucket_change");
  if (outcome.name === "place") add({ changed: details.changed, actual: details.actual, before: details.block_before }, "place.changed_block");
  if (details.block_changed === true) add({ changed: true, after: details.block_after || details.block, before: details.block_before }, `${outcome.name}.changed_block`);
  if (outcome.name === "use" && !bucket) {
    const before = knownBlock(details.block_before), after = knownBlock(details.block_after);
    if (before && after && distinctState(before, after)) add({ changed: true, before, after }, "use.observed_block_change");
  }



  const seq = new Map();
  for (const { key } of [...reported, ...summarized]) if (!seq.has(key)) seq.set(key, seq.size);
  const evidence = new Map(), latestIndexed = new Map();

  for (const { key, result_key, ...value } of reported) {
    if (value.change_index === undefined || evidence.has(key)) continue;
    evidence.set(key, { ...value, seq: seq.get(key) });
    latestIndexed.set(result_key, key);
  }



  for (const { key, ...value } of [...summarized, ...reported.filter(value => value.change_index === undefined)]) {
    const target = latestIndexed.get(key) ?? key, existing = evidence.get(target);
    if (!existing) evidence.set(target, { ...value, seq: seq.get(key) });
    else if (!existing.before.state_known && value.before.state_known)
      evidence.set(target, existing.change_index === undefined ? { ...value, seq: existing.seq } : { ...existing, before: value.before });
  }
  return [...evidence.values()].sort((a, b) => a.seq - b.seq);
}

const changeKey = change => `${change.action_id}:${sequence(change.change_index) ?? stateKey(change.after)}`;
const sequence = value => Number.isInteger(value) && value >= 0 ? value : null;

const changeOrder = (a, b) => a.at.localeCompare(b.at) || (a.seq ?? 0) - (b.seq ?? 0) || changeKey(a).localeCompare(changeKey(b));
const sameState = (a, b) => a.name === b.name && !(a.state_id !== undefined && b.state_id !== undefined && a.state_id !== b.state_id)
  && !Object.entries(a.properties || {}).some(([key, value]) => b.properties?.[key] !== undefined && b.properties[key] !== value);
const sameChange = (a, b) => a.action_id === b.action_id && (sequence(a.change_index) !== null && sequence(b.change_index) !== null
  ? a.change_index === b.change_index : sameState(a.after, b.after));

export function normalizePersonalChanges(values) {
  const locations = new Map();
  for (const value of array(values)) {
    if (!point(value?.position) || typeof value.dimension !== "string" || !value.dimension) continue;
    const location = { position: point(value.position), dimension: value.dimension, changes: [] }, changes = new Map();
    for (const change of array(value.changes)) {
      const after = knownBlock(change?.after, location.position);
      if (!after || keyOf({ ...location, position: after.position }) !== keyOf(location) || !stamp(change.at)
        || typeof change.action_id !== "string" || !change.action_id || typeof change.action !== "string") continue;
      changes.set(changeKey({ ...change, after }), { at: stamp(change.at),
        ...(sequence(change.seq) !== null ? { seq: change.seq } : {}),
        ...(sequence(change.change_index) !== null ? { change_index: change.change_index } : {}), action_id: change.action_id, action: change.action,
        status: change.status || "unknown", evidence: change.evidence || "restored_change_receipt",
        session_id: change.session_id || null, actor_name: change.actor_name || null,
        before: change.before?.state_known === false ? copy(change.before) : beforeBlock(change.before, location.position),
        after, intention: activityContext(change.intention) });
    }
    location.changes = [...changes.values()].sort(changeOrder);
    if (!location.changes.length) continue;
    const latest = location.changes.at(-1), observed = value.last_observed;
    const block = knownBlock(observed?.block, location.position);
    location.last_observed = block && stamp(observed.at) && stamp(observed.at) >= latest.at
      && keyOf({ ...location, position: block.position }) === keyOf(location)
      ? { at: stamp(observed.at), block, source: observed.source || "restored_observation", ...(observed.action_id ? { action_id: observed.action_id } : {}) }
      : { at: latest.at, block: copy(latest.after), source: "confirmed_own_change", action_id: latest.action_id };
    const previous = locations.get(keyOf(location));
    if (previous) {
      for (const change of previous.changes) if (!changes.has(changeKey(change))) changes.set(changeKey(change), change);
      location.changes = [...changes.values()].sort(changeOrder);
      if (previous.last_observed.at > location.last_observed.at) location.last_observed = previous.last_observed;
    }
    locations.set(keyOf(location), location);
  }
  return [...locations.values()];
}

export function rememberPersonalChanges(world, worldId, outcome, context = {}, progress = []) {
  const scope = outcome.details?.scope, at = stamp(outcome.finished_at), dimension = scope?.dimension || context.dimension;
  if (!worldId || world.world_id !== worldId || scope?.world_id != null && scope.world_id !== worldId
    || !at || typeof dimension !== "string" || !dimension || !outcome.id) return [];
  const updated = [];
  const evidence = personalChangeEvidence(outcome, progress);
  for (const fact of evidence) {
    const location = { dimension, position: fact.after.position };
    let entry = world.personal_changes.find(value => keyOf(value) === keyOf(location));
    if (!entry) { entry = { ...location, changes: [] }; world.personal_changes.push(entry); }
    const change = { at, seq: fact.seq, ...(fact.change_index !== undefined ? { change_index: fact.change_index } : {}),
      action_id: outcome.id, action: outcome.name, status: outcome.status,
      session_id: context.session_id || null, actor_name: context.actor_name || null,
      before: fact.before, after: fact.after, evidence: fact.evidence,
      intention: activityContext(context.activity_context ?? outcome.activity_context) };
    const existing = entry.changes.find(value => sameChange(value, change));
    if (!existing) { entry.changes.push(change); entry.changes.sort(changeOrder); updated.push({ ...location, change: copy(change) }); }
    else {



      if (!existing.intention && change.intention) existing.intention = change.intention;
      if (!existing.before.state_known && change.before.state_known) existing.before = change.before;
      if (existing.after.state_id === undefined && change.after.state_id !== undefined) existing.after.state_id = change.after.state_id;
      if (!existing.after.properties && change.after.properties) existing.after.properties = change.after.properties;
      if (sequence(existing.seq) === null) { existing.seq = change.seq; entry.changes.sort(changeOrder); }
    }
    if (!entry.last_observed || entry.last_observed.at <= at)
      entry.last_observed = { at, block: copy(fact.after), source: "confirmed_own_change", action_id: outcome.id };
  }
  if (evidence.length) revisions.set(world, (revisions.get(world) || 0) + 1);
  return updated;
}

export const personalChangeRevision = world => revisions.get(world) || 0;

export function observePersonalBlocks(world, { dimension, blocks = [], at, source, action_id } = {}) {
  at = stamp(at);
  if (!at || !dimension || !world.personal_changes?.length) return false;
  let changed = false;
  let locations;
  for (const value of blocks) {
    if (source === "action_receipt" && !["direct_view", "self_interaction"].includes(value?.knowledge?.source)) continue;
    const block = knownBlock(value);
    if (!block) continue;


    if (!locations) {
      locations = new Map();
      for (const item of world.personal_changes) {
        const key = keyOf(item);
        if (!locations.has(key)) locations.set(key, item);
      }
    }
    const entry = locations.get(keyOf({ dimension, position: block.position }));
    if (!entry || entry.last_observed?.at > at) continue;


    const own = source === "action_receipt" && action_id && entry.changes.findLast(change => change.action_id === action_id && change.at === at);
    if (own && !sameState(own.after, block)) continue;
    const next = { at, block, source, ...(action_id ? { action_id } : {}) };
    if (JSON.stringify(entry.last_observed) !== JSON.stringify(next)) {


      changed ||= !entry.last_observed || stateKey(entry.last_observed.block) !== stateKey(block)
        || entry.last_observed.source !== source || entry.last_observed.action_id !== action_id;
      entry.last_observed = next;
    }
  }
  return changed;
}

export function visiblePersonalBlocks(observation) {
  if (!observation?.connected) return [];
  const blocks = [];
  for (const group of array(observation.visible_blocks)) {
    for (const hit of [...array(group.nearby), ...array(group.distant).map(part => part.representative)]) {
      const block = knownBlock({ ...hit, name: group.name });
      if (block) blocks.push(block);
    }
  }
  const target = knownBlock(observation.block_view?.target);
  if (target) blocks.push(target);
  return blocks;
}




const projectedBlock = block => ({ name: block.name,
  ...(block.properties && Object.keys(block.properties).length ? { properties: copy(block.properties) } : {}) });



export const personalIntentionId = intention => "i_" + createHash("sha256")
  .update(JSON.stringify([intention.intent, intention.reason || null])).digest().subarray(0,8).toString("base64url");



export function stabilizeProjectedIntentions(personal) {
  const ids = new Map(), intentions = new Map();
  for (const { id, ...value } of personal.intentions || []) {
    const stable = personalIntentionId(value), prior = intentions.get(stable);
    if (prior && JSON.stringify(prior) !== JSON.stringify({ id: stable, ...value })) throw new Error("Personal intention ID collision.");
    intentions.set(stable,{ id: stable, ...copy(value) }); ids.set(id,stable);
  }
  return { ...copy(personal), intentions: [...intentions.values()], locations: (personal.locations || []).map(location => ({ ...copy(location),
    changes: (location.changes || []).map(change => {
      if (change.intention_id != null && !ids.has(change.intention_id)) throw new Error("Unresolved personal intention reference.");
      return { ...copy(change), intention_id: change.intention_id == null ? null : ids.get(change.intention_id) };
    }) })) };
}
function projectedChange(change, intentionId) {
  const seen = change.before?.last_seen;
  const before = change.before?.state_known ? { state_known: true, ...projectedBlock(change.before) }
    : { state_known: false, ...(seen ? { last_seen: { ...projectedBlock(seen), ...(seen.at ? { at: seen.at } : {}) } } : {}) };
  return { at: change.at, action: change.action, status: change.status, before, after: projectedBlock(change.after),
    intention_id: intentionId(change.intention) };
}

export function projectPersonalChanges(world, observation, activity) {
  const dimension = observation?.world?.dimension, center = observation?.self?.position;
  const at = stamp(observation?.meta?.captured_at), visible = new Map(visiblePersonalBlocks(observation).map(block =>
    [keyOf({ dimension, position: block.position }), block]));
  const cell = center && [center.x, center.y, center.z].every(Number.isFinite)
    ? { x: Math.floor(center.x), y: Math.floor(center.y), z: Math.floor(center.z) } : null;


  const signature = JSON.stringify([revisions.get(world) || 0, world.personal_changes.length, dimension, cell, activity?.intent, [...visible.keys()].sort()]);
  let cached = projections.get(world);
  if (cached?.signature !== signature) {
    const recent = [...world.personal_changes].sort((a, b) => b.changes.at(-1).at.localeCompare(a.changes.at(-1).at));
    const recentKeys = new Set(recent.filter(value => !dimension || value.dimension === dimension).slice(0, 8).map(keyOf));
    const ranked = world.personal_changes.map(entry => ({ entry, key: keyOf(entry), rank: [entry.dimension === dimension ? 1 : 0,
      visible.has(keyOf(entry)) ? 1 : 0, recentKeys.has(keyOf(entry)) ? 1 : 0,
      activity?.intent && entry.changes.some(change => change.intention?.intent === activity.intent) ? 1 : 0,
      cell ? -Math.hypot(cell.x - entry.position.x, cell.y - entry.position.y, cell.z - entry.position.z) : 0,
      Date.parse(entry.changes.at(-1).at)] }));
    ranked.sort((a, b) => {
      for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return b.rank[i] - a.rank[i];
      return a.key.localeCompare(b.key);
    });
    cached = { signature, selected: ranked.slice(0, PERSONAL_CHANGE_LIMIT).map(value => value.entry) };
    projections.set(world, cached);
  }
  const selected = cached.selected;


  const intentions = new Map();
  const intentionId = intention => {
    if (!intention) return null;
    const id = personalIntentionId(intention), value = { id, intent: intention.intent,
      ...(intention.reason ? { reason: intention.reason } : {}) };
    if (intentions.has(id) && JSON.stringify(intentions.get(id)) !== JSON.stringify(value)) throw new Error("Personal intention ID collision.");
    intentions.set(id,value);
    return id;
  };
  const locations = selected.map(entry => {
    const changes = entry.changes.length <= 3 ? entry.changes : [entry.changes[0], ...entry.changes.slice(-2)];
    const visibleNow = visible.get(keyOf(entry));
    const current = visibleNow && at && at >= entry.changes.at(-1).at
      ? { at, block: projectedBlock(visibleNow), source: "direct_view" } : null;
    const observed = entry.last_observed;

    return { dimension: entry.dimension, position: copy(entry.position),
      changes: changes.map(change => projectedChange(change, intentionId)),
      ...(entry.changes.length > changes.length ? { omitted_change_count: entry.changes.length - changes.length } : {}),
      ...(current ? { current_observation: current }
        : { last_observed: observed ? { at: observed.at, block: projectedBlock(observed.block), source: observed.source } : null }) };
  });
  return { intentions: [...intentions.values()], locations, total_locations: world.personal_changes.length,
    omitted_locations: world.personal_changes.length - selected.length };
}
