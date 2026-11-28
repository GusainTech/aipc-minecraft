import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const EXPERIENCE_CACHE_POLICY = Object.freeze({ default_enabled: false,
  chunk_characters: 8192, maximum_bank_characters: 256000, maximum_bank_records: 400,
  cached_fields: Object.freeze(["events", "recent_queries", "visited_regions", "personal_changes.intentions", "personal_changes.locations"]),
  live_location_fields: Object.freeze(["current_observation", "last_observed"]),
  record_id_bits: 64, record_id_encoding: "base64url",
  maximum_explicit_breakpoints: 4, preserve_original_snapshot: true,
  fallback_if_additional_conversation_omitted: true });
export const EXPERIENCE_CACHE_NOTICE = "Historical experience records: current_experience_refs in Play state lists, in order, the ids of the records that make up your current experience notes; a dotted field name selects a nested list (for example personal_changes.locations). Read each id as the record with exactly that id, with its own timestamp and evidence_id. Records that no reference selects are older archive entries. current_location_views follows the order of current_experience_refs[personal_changes.locations]; merge each entry into its location to get its current_observation or last_observed with exact timestamps.";
const copy = value => structuredClone(value);
const characters = value => JSON.stringify(value).length;
const canonical = value => value && typeof value === "object" ? Array.isArray(value) ? value.map(canonical)
  : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const recordId = (scope,field,value,version = 3) => {
  const digest = hash({scope,field,value});
  return "mb_" + (version < 3 ? digest.slice(0,32) : Buffer.from(digest,"hex").subarray(0,EXPERIENCE_CACHE_POLICY.record_id_bits/8).toString("base64url"));
};
const fields = EXPERIENCE_CACHE_POLICY.cached_fields;
const get = (value, field) => field.split(".").reduce((node, key) => node?.[key], value);
function replace(value, field, next, remove = false) {
  const keys = field.split("."), last = keys.pop();
  const parent = keys.reduce((node, key) => node[key], value);
  if (remove) delete parent[last]; else parent[last] = next;
}





export class ExperienceCache {
  constructor({ chunkCharacters = EXPERIENCE_CACHE_POLICY.chunk_characters,
    maximumCharacters = EXPERIENCE_CACHE_POLICY.maximum_bank_characters,
    maximumRecords = EXPERIENCE_CACHE_POLICY.maximum_bank_records } = {}) {
    Object.assign(this, { chunkCharacters, maximumCharacters, maximumRecords });
    this.scope = null; this.epoch = -1; this.records = new Map(); this.chunks = []; this.tail = [];
  }
  reset(scope, reason) {
    this.scope = copy(scope); this.epoch++; this.records = new Map(); this.chunks = []; this.tail = [];
    this.resetReason = reason;
    this.lastRequestedChunkCount = 0;
  }
  markRequested(manifest) {
    if (manifest.epoch === this.epoch && isDeepStrictEqual(manifest.scope, this.scope)) this.lastRequestedChunkCount = manifest.chunks.length;
  }
  append(record) {
    const previous = this.records.get(record.id);
    if (previous) {
      if (!isDeepStrictEqual(previous, record)) throw new Error("Experience cache ID collision.");
      return;
    }
    this.records.set(record.id, copy(record)); this.tail.push(record.id);
    if (characters(this.tail.map(id => this.records.get(id))) >= this.chunkCharacters) {
      this.chunks.push(this.tail); this.tail = [];
    }
  }
  prepare(experience, scope) {
    if (!experience || ["events", "recent_queries"].some(field => !Array.isArray(experience[field])))
      return { enabled: false, fallback_reason: "incomplete_experience_shape" };
    if (!scope || [scope.world_id, scope.dimension, scope.session].some(value => typeof value !== "string" || !value))
      return { enabled: false, fallback_reason: "unknown_world_dimension_or_session" };
    if (Object.hasOwn(experience,"current_location_views")) return { enabled: false, fallback_reason: "reserved_location_view_field" };
    if (!isDeepStrictEqual(this.scope, scope)) this.reset(scope, "new_controller_or_scope");
    const active = [], currentRefs = {}, locationViews = [];
    const selectedFields = fields.filter(field => Array.isArray(get(experience, field)));
    for (const field of selectedFields) currentRefs[field] = get(experience, field).map(value => {
      if (field === "personal_changes.locations") {
        const history = copy(value), view = {};
        for (const key of EXPERIENCE_CACHE_POLICY.live_location_fields) if (Object.hasOwn(history,key)) { view[key] = history[key]; delete history[key]; }
        locationViews.push(view); value = history;
      }
      const id = recordId(scope,field,value);
      active.push({ id, field, value: copy(value) }); return id;
    });
    const prospective = new Map(this.records);
    for (const record of active) {
      const prior = prospective.get(record.id);


      if (prior && !isDeepStrictEqual(prior,record)) throw new Error("Experience cache ID collision.");
      prospective.set(record.id, record);
    }
    if (prospective.size > this.maximumRecords || characters([...prospective.values()]) > this.maximumCharacters)
      this.reset(scope, "bounded_epoch_rebase");
    for (const record of active) this.append(record);
    const records = [...this.records.values()];
    if (records.length > this.maximumRecords || characters(records) > this.maximumCharacters) {


      this.reset(scope, "oversized_current_snapshot");
      return { enabled: false, fallback_reason: "current_snapshot_exceeds_bank_limits" };
    }
    const live = copy(experience);
    for (const field of selectedFields) replace(live, field, null, true);
    live.current_experience_refs = currentRefs;
    if (selectedFields.includes("personal_changes.locations")) live.current_location_views = locationViews;
    const manifest = { version: 3, scope: copy(scope), epoch: this.epoch, reset_reason: this.resetReason,
      previous_request_chunk_count: this.lastRequestedChunkCount || 0,
      records: copy(records), chunks: copy(this.chunks), tail_ids: [...this.tail], live_experience: live };
    if (!isDeepStrictEqual(materializeExperienceCache(manifest), experience))
      throw new Error("Experience cache did not preserve the original snapshot.");
    return { enabled: true, manifest, summary: { enabled: true, epoch: this.epoch, reset_reason: this.resetReason,
      active_records: active.length, inactive_records: records.length - new Set(active.map(record => record.id)).size,
      sealed_chunks: this.chunks.length, tail_records: this.tail.length, bank_characters: characters(records),
      original_experience_characters: characters(experience), fallback_reason: null } };
  }
}

export function materializeExperienceCache(manifest) {
  if (manifest?.encoding === "original_json") manifest = decodeExperienceCacheManifest(manifest);
  if (![1,2,3].includes(manifest?.version) || !manifest.live_experience || !Array.isArray(manifest.records))
    throw new Error("Invalid experience cache manifest.");
  const records = new Map();
  for (const record of manifest.records) {
    if (record.id !== recordId(manifest.scope,record.field,record.value,manifest.version))
      throw new Error("Experience cache record does not match its content address.");
    if (records.has(record.id)) throw new Error("Duplicate experience cache record.");
    records.set(record.id, record);
  }
  const experience = copy(manifest.live_experience), refs = experience.current_experience_refs;
  delete experience.current_experience_refs;
  if (["events", "recent_queries"].some(field => !Array.isArray(refs?.[field]))) throw new Error("Missing experience reference list.");
  for (const field of Object.keys(refs || {})) {
    if (!fields.includes(field)) throw new Error("Unknown experience reference field.");
    if (!Array.isArray(refs?.[field])) throw new Error("Missing experience reference list.");
    replace(experience, field, refs[field].map(id => {
      const record = records.get(id);
      if (!record || record.field !== field) throw new Error("Unresolved experience reference.");
      return copy(record.value);
    }));
  }
  if (manifest.version >= 2 && refs["personal_changes.locations"]) {
    const views = experience.current_location_views, locations = experience.personal_changes.locations;
    if (!Array.isArray(views) || views.length !== locations.length) throw new Error("Missing ordered location views.");
    locations.forEach((location,index) => {
      if (!views[index] || typeof views[index] !== "object" || Array.isArray(views[index])
        || Object.keys(views[index]).some(key => !EXPERIENCE_CACHE_POLICY.live_location_fields.includes(key))) throw new Error("Invalid live location view.");
      Object.assign(location,copy(views[index]));
    });
    delete experience.current_location_views;
  }
  return experience;
}




export function encodeExperienceCacheManifest(manifest) {
  const { records, live_experience, ...metadata } = manifest;
  return { ...metadata, encoding: "original_json",
    records: records.map(({ value, ...record }) => ({ ...record, original_json: JSON.stringify(value) })),
    current_refs: copy(live_experience.current_experience_refs),
    live_experience_original_json: JSON.stringify(live_experience) };
}
export function decodeExperienceCacheManifest(encoded) {
  if (encoded?.encoding !== "original_json") return copy(encoded);
  const { encoding, records, current_refs, live_experience_original_json, ...metadata } = encoded;
  const live = JSON.parse(live_experience_original_json);
  if (!isDeepStrictEqual(current_refs, live.current_experience_refs)) throw new Error("Experience cache selection differs from original JSON.");
  return { ...metadata, records: records.map(({ original_json, ...record }) => ({ ...record, value: JSON.parse(original_json) })), live_experience: live };
}

export function experienceCacheParts(manifest) {
  const records = new Map(manifest.records.map(record => [record.id, record]));
  const part = (ids, section) => {
    const selected = ids.map(id => { const record = records.get(id); if (!record) throw new Error("Invalid experience chunk."); return record; });
    const text = "\nHistorical experience records (" + section + "):\n" + JSON.stringify({ scope: manifest.scope, records: selected }) + "\n";
    return { section, text, logged: text };
  };
  return { sealed: manifest.chunks.map((ids, index) => ({ ...part(ids, "experience_bank"),
      cache_reuse_boundary: index === manifest.previous_request_chunk_count - 1 })),
    tail: manifest.tail_ids.length ? part(manifest.tail_ids, "experience_tail") : null };
}

const controllers = new WeakMap();
export function experienceCacheFor(controller) {
  if (!controllers.has(controller)) controllers.set(controller, new ExperienceCache());
  return controllers.get(controller);
}
