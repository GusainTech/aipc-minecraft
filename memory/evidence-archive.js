import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";

export const EVIDENCE_TYPES = Object.freeze(["action_receipt", "event", "personal_change", "facility", "visited_region", "dialogue", "memory"]);
export const EVIDENCE_POLICY = Object.freeze({ raw_query_until_acknowledged: true,
  compact_acknowledged_query_only_if_durably_archived: true, recall_action: "recall", maximum_response_characters: 16000 });
export const MAX_RECALL_CHARACTERS = EVIDENCE_POLICY.maximum_response_characters;
const copy = value => JSON.parse(JSON.stringify(value));
const canonical = value => value && typeof value === "object"
  ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const segmentId = value => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
const notice = "Original content is preserved. Join each evidence's original_json parts by offset before parsing; use next_cursor with the same search to continue.";




export class EvidenceArchive {
  constructor({ directory = null, restored = null } = {}) {
    this.directory = directory;
    if (restored != null && (restored.version !== 1 || !Array.isArray(restored.segments))) throw new Error("Invalid evidence archive reference.");
    this.segments = copy(restored?.segments || []);
    const ids = new Set();
    for (const segment of this.segments) {
      if (!segmentId(segment.id) || !Number.isSafeInteger(segment.through) || segment.through < 0 || ids.has(segment.id)) throw new Error("Invalid evidence segment range.");
      ids.add(segment.id);
    }
    this.active = { id: randomUUID(), through: 0 };
    this.records = new Map();
    this.tail = Promise.resolve();
    this.loaded = false;
    this.failure = null;
  }
  file(id) { return path.join(this.directory, id + ".jsonl"); }
  async load() {
    if (this.loaded) return;
    if (!this.directory && this.segments.length) throw new Error("Saved evidence needs its archive directory.");
    for (const segment of this.segments) {
      const text = await readFile(this.file(segment.id), "utf8"), lines = text.split("\n");
      if (lines.length - 1 < segment.through) throw new Error("Evidence archive is shorter than its saved range.");
      for (let index = 0; index < segment.through; index++) {
        const row = JSON.parse(lines[index]);
        if (row.version !== 1 || !row.evidence || row.evidence.id !== evidenceId(row.evidence)) throw new Error("Evidence archive integrity check failed.");
        this.records.set(row.evidence.id, row.evidence);
      }
    }
    this.loaded = true;
  }
  append(value) {
    const evidence = makeEvidence(value);
    const operation = this.tail.then(async () => {
      if (this.failure) throw this.failure;
      await this.load();
      if (this.records.has(evidence.id)) return evidence.id;
      if (this.directory) {
        await mkdir(this.directory, { recursive: true });
        const handle = await open(this.file(this.active.id), "a");
        try { await handle.writeFile(JSON.stringify({ version: 1, evidence }) + "\n"); await handle.sync(); }
        finally { await handle.close(); }
      }
      this.records.set(evidence.id, evidence);
      this.active.through++;
      return evidence.id;
    });


    this.tail = operation.catch(error => { this.failure = error; });
    return operation;
  }
  async flush() {
    await this.tail;
    if (this.failure) throw this.failure;
    try { await this.load(); }
    catch (error) { this.failure = error; throw error; }
  }
  snapshot() {
    return { version: 1, segments: copy([...this.segments, ...(this.active.through ? [this.active] : [])]) };
  }
  has(id) { return this.records.has(id) && !this.failure; }
  describe() {
    return { available: !this.failure, persisted: Boolean(this.directory), evidence_count: this.records.size,
      loaded: this.loaded, types: EVIDENCE_TYPES, recall_action: "recall", maximum_response_characters: MAX_RECALL_CHARACTERS };
  }
  async query(request = {}, scope = {}) {
    await this.flush();
    const world = scope.world_id ?? null, dimension = scope.dimension ?? null;
    if (typeof world !== "string" || !world || typeof dimension !== "string" || !dimension)
      return { available: false, reason: "A known current world and dimension are required for recall.", scope: { world_id: world, dimension }, results: [], next_cursor: null, notice };
    const ids = request.ids ?? [], types = request.types ?? [], query = request.query ?? "";
    if (!Array.isArray(ids) || ids.length > 16 || ids.some(id => typeof id !== "string" || id.length > 100)) throw new Error("Recall accepts at most 16 evidence IDs.");
    if (!Array.isArray(types) || types.some(type => !EVIDENCE_TYPES.includes(type))) throw new Error("Unknown recall evidence type.");
    if (typeof query !== "string" || query.length > 500) throw new Error("Recall search must be at most 500 characters.");
    const limit = request.limit ?? 4, budget = request.max_characters ?? 8000;
    if (!Number.isInteger(limit) || limit < 1 || limit > 8 || !Number.isInteger(budget) || budget < 1024 || budget > MAX_RECALL_CHARACTERS) throw new Error("Invalid recall result limit.");
    const words = query.toLocaleLowerCase("en-US").split(/\s+/u).filter(Boolean);
    const matching = [...this.records.values()].filter(row => row.world_id === world && row.dimension === dimension
      && (!ids.length || ids.includes(row.id)) && (!types.length || types.includes(row.type))
      && words.every(word => JSON.stringify(row).toLocaleLowerCase("en-US").includes(word)))
      .reverse();
    const fingerprint = hash({ world, dimension, ids, types, query, matches: matching.map(row => row.id) });
    let index = 0, offset = 0;
    if (request.cursor) {
      let cursor;
      try { cursor = JSON.parse(Buffer.from(request.cursor, "base64url").toString("utf8")); } catch { throw new Error("Invalid recall cursor."); }
      if (cursor.fingerprint !== fingerprint || !Number.isSafeInteger(cursor.index) || cursor.index < 0 || cursor.index >= matching.length
        || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) throw new Error("Recall cursor no longer matches this search; repeat it without the cursor.");
      ({ index, offset } = cursor);
    }
    const response = { available: true, scope: { world_id: world, dimension }, notice,
      search: { ids, query, types, matching: "All search words must occur literally; newest appended evidence first." },
      matched_evidence: matching.length, missing_ids: ids.filter(id => !matching.some(row => row.id === id)),
      results: [], next_cursor: null, remaining_evidence: matching.length - index, response_character_limit: budget };
    const cursorFor = (i, part) => Buffer.from(JSON.stringify({ fingerprint, index: i, offset: part })).toString("base64url");
    while (index < matching.length && response.results.length < limit) {
      const row = matching[index], original = JSON.stringify(row);
      if (offset >= original.length) throw new Error("Recall cursor is outside its evidence.");
      let low = 0, high = Math.min(original.length - offset, budget), chosen = null;
      while (low <= high) {
        const length = Math.floor((low + high) / 2), complete = offset + length === original.length;
        const part = { id: row.id, type: row.type, original_json: { offset, total_characters: original.length,
          text: original.slice(offset, offset + length), complete } };
        const next = complete ? index + 1 : index;
        const candidate = { ...response, results: [...response.results, part],
          next_cursor: next < matching.length ? cursorFor(next, complete ? 0 : offset + length) : null,
          remaining_evidence: matching.length - next };
        if (JSON.stringify(candidate).length <= budget) { chosen = candidate; low = length + 1; }
        else high = length - 1;
      }
      if (!chosen || !chosen.results.at(-1).original_json.text.length) break;
      Object.assign(response, chosen);
      const part = response.results.at(-1).original_json;
      if (part.complete) { index++; offset = 0; } else { offset += part.text.length; break; }
    }
    if (index < matching.length) response.next_cursor = cursorFor(index, offset);
    if (!response.results.length && matching.length) throw new Error("Recall response limit is too small for this search metadata; shorten the query or raise max_characters.");
    if (JSON.stringify(response).length > budget) throw new Error("Recall metadata exceeds max_characters; shorten the query or raise the limit.");
    return response;
  }
}

function evidenceId(value) {
  const { id, ...content } = value;
  return "ev_" + hash(content).slice(0, 32);
}
export function makeEvidence(value) {
  if (!EVIDENCE_TYPES.includes(value?.type)) throw new Error("Unknown evidence type.");
  if (value.world_id != null && (typeof value.world_id !== "string" || !value.world_id)) throw new Error("Invalid evidence world.");
  if (value.dimension != null && (typeof value.dimension !== "string" || !value.dimension)) throw new Error("Invalid evidence dimension.");
  if (!Object.hasOwn(value, "content") || value.content === undefined) throw new Error("Evidence must retain its original content.");
  const record = copy({ type: value.type, world_id: value.world_id ?? null, dimension: value.dimension ?? null,
    at: value.at ?? null, provenance: value.provenance ?? null, content: value.content });
  return { id: evidenceId(record), ...record };
}
