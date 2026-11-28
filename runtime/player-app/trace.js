import path from "node:path";
import { mkdir, appendFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { persistentValue } from "../../observation/observation.js";
import { traceConversation } from "../../memory/memory-format.js";
import { TraceBlobEncoder, requestPromptText, shareDecisionInput, DECISION_INPUT_SHARED_FOLDER } from "./trace-codec.js";
import { createTraceWorkBudget } from "./trace-work-budget.js";

const STEP_RECORDS = new Set(["step_started", "step_completed", "step_cancelled", "step_failed"]);
const CONTEXT_FIELDS = ["play", "prompt"];
const fingerprint = value => createHash("sha256")
  .update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");

export class TraceLog {
  constructor(root, characterId, broadcast, apiKey = "") {
    this.characterId = characterId;
    this.session_id = `session-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    this.file = path.join(
      root,
      "data",
      characterId,
      "traces",
      `${this.session_id}.jsonl`,
    );
    this.broadcast = broadcast;
    this.apiKeys = Array.isArray(apiKey) ? apiKey.filter(Boolean) : [apiKey].filter(Boolean);
    this.chain = Promise.resolve();
    this.records = [];
    this.savedContext = new Map();


    this.blobs = new TraceBlobEncoder();
    this.sharedInputs = new Map();
    this.remoteContexts = new Map();
    this.remoteCatalogs = new Set();
    this.workBudget = createTraceWorkBudget();
  }


  linkDecisionInput({ request_id, prompt_version, context, play, run_id }) {
    if (!this.prompt_version) return null;
    this.remoteContexts.set(`${run_id}:${fingerprint(play ?? {})}`, { request_id, confirmed: false });
    while (this.remoteContexts.size > 64) this.remoteContexts.delete(this.remoteContexts.keys().next().value);
    const text = JSON.stringify(context);
    return { trace_ref: "gateway_decision_context", request_id, prompt_version,
      sha256: fingerprint(text), bytes: Buffer.byteLength(text) };
  }
  finishDecisionInput({ request_id, confirmed }) {
    for (const entry of this.remoteContexts.values()) if (entry.request_id === request_id) entry.confirmed = confirmed === true;
  }
  referenceRemoteContext(record) {
    if (!STEP_RECORDS.has(record.kind) || !record.run_id) return record;
    const starting = record.kind === "step_started" && (record.node === "decide"
      || record.node === "review_decision" && record.input?.required);
    const swap = holder => {
      if (!holder || typeof holder !== "object" || Array.isArray(holder)) return holder;
      let next = holder;
      const play = holder.play;
      if (play && typeof play === "object" && !play.trace_ref && !play.kind) {
        const linked = this.remoteContexts.get(`${record.run_id}:${fingerprint(play)}`);
        const request_id = linked?.confirmed ? linked.request_id : null;


        if (starting || request_id) {
          const { catalog, ...context } = play, text = JSON.stringify(context);
          const reference = { trace_ref: "gateway_decision_context.context.play", sha256: fingerprint(text), bytes: Buffer.byteLength(text),
            fallback_sha256: fingerprint(traceConversation(persistentValue(context))),
            ...(request_id ? { request_id } : {}) };
          if (catalog !== undefined) {
            const text = JSON.stringify(catalog), sha256 = fingerprint(text);
            reference.catalog = this.remoteCatalogs.has(sha256)
              ? { trace_ref: "play.catalog", sha256, bytes: Buffer.byteLength(text), prompt_version: this.prompt_version } : catalog;
            reference.catalog_index = Object.keys(play).indexOf("catalog");
          }
          next = { ...holder, play: reference };
        }
      }
      const context = swap(next.context);
      return context === next.context ? next : { ...next, context };
    };
    let result = record;
    for (const part of ["input", "output"]) {
      const value = swap(record[part]);
      if (value !== record[part]) result = { ...result, [part]: value };
    }
    return result;
  }




  rememberDecisionContext(payload, input_ref) {
    for (const field of CONTEXT_FIELDS) {
      if (payload[field] == null) continue;
      this.savedContext.set(`${payload.run_id}:${field}:${fingerprint(payload[field])}`, input_ref);
    }
    while (this.savedContext.size > 64) this.savedContext.delete(this.savedContext.keys().next().value);
  }
  referenceDecisionContext(record) {
    if (this.prompt_version) return this.referenceRemoteContext(record);
    if (!STEP_RECORDS.has(record.kind) || !record.run_id || !this.savedContext.size) return record;
    const swap = holder => {
      if (!holder || typeof holder !== "object" || Array.isArray(holder)) return holder;
      let next = holder;
      for (const field of CONTEXT_FIELDS) {
        const value = holder[field];
        if (value == null || !["string", "object"].includes(typeof value)) continue;
        const sha256 = fingerprint(value), input_ref = this.savedContext.get(`${record.run_id}:${field}:${sha256}`);
        if (!input_ref) continue;
        if (next === holder) next = { ...holder };
        next[field] = { kind: "decision_input_ref", field, sha256, input_ref };
      }
      const context = swap(next.context);
      return context === next.context ? next : { ...next, context };
    };
    let result = record;
    for (const part of ["input", "output"]) {
      const value = swap(record[part]);
      if (value !== record[part]) result = { ...result, [part]: value };
    }
    return result;
  }
  async init() {
    await mkdir(path.dirname(this.file), { recursive: true });
    await appendFile(this.file, "");
  }
  async captureDecisionInput(payload) {
    if (this.prompt_version) return null;
    const id = randomUUID();
    const folder = this.file.replace(/\.jsonl$/, ".inputs");
    await mkdir(folder, { recursive: true });


    let encoded = JSON.stringify(payload, (_key, value) => {
      if (typeof value === "string" && value.startsWith("data:image/")) return "[Image omitted]";
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return "[Binary omitted]";
      return value;
    });
    for (const key of this.apiKeys) encoded = encoded.split(key).join("[REDACTED]");


    const { value, shared } = shareDecisionInput(JSON.parse(encoded));
    if (shared.length) {
      await mkdir(path.join(folder, DECISION_INPUT_SHARED_FOLDER), { recursive: true });
      await Promise.all(shared.map(({ hash, text }) => {
        if (!this.sharedInputs.has(hash)) {
          const written = writeFile(path.join(folder, DECISION_INPUT_SHARED_FOLDER, `${hash}.json`), text, "utf8");
          this.sharedInputs.set(hash, written);
          written.catch(() => this.sharedInputs.delete(hash));
        }
        return this.sharedInputs.get(hash);
      }));
      encoded = JSON.stringify(value);
    }
    await writeFile(path.join(folder, `${id}.json`), encoded, "utf8");
    const input_ref = { character_id: this.characterId, trace_file: path.basename(this.file), id };
    this.rememberDecisionContext(payload, input_ref);
    await this.record({ kind: "decision_input_saved", run_id: payload.run_id, step_id: payload.step_id, input_ref });
    return input_ref;
  }
  record(event) {


    const clean = this.workBudget.measure(() => {
      const record = {
        id: randomUUID(),
        session_id: this.session_id,
        timestamp: new Date().toISOString(),
        run_id: null,
        step_id: null,
        ...event,
        ...(this.prompt_version ? { prompt_version: this.prompt_version } : {}),
      };
      const stored = traceConversation(persistentValue(this.referenceDecisionContext(record)));
      if (record.kind === "llm_request" && !record.observation_redacted) {


        stored.request = { model: record.request?.model || record.model,
          omitted: "Inspect the last decision input; no safe request view was supplied." };
        stored.prompt = "[Rendered prompt omitted]";
        stored.observation_redacted = true;
      } else if (record.kind === "llm_request" && typeof stored.prompt === "string"
        && requestPromptText(stored.request) === stored.prompt) {


        delete stored.prompt;
      }
      let encoded = JSON.stringify(stored);
      for (const key of this.apiKeys) encoded = encoded.split(key).join("[REDACTED]");
      encoded = encoded.replace(/sk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]");
      return JSON.parse(encoded);
    });
    const write = this.chain.then(async () => {
      const before = this.workBudget.checkpoint();
      if (before) await before;
      const { lines, added } = this.workBudget.measure(() => this.blobs.encode(clean));
      try { await this.workBudget.measure(() => appendFile(this.file, `${lines.join("\n")}\n`)); }
      catch (error) { this.blobs.forget(added); throw error; }
      this.workBudget.measure(() => {
        this.records.push(clean);
        const noteCatalogs = value => {
          if (!value || typeof value !== "object") return;
          if (value.catalog !== undefined && !value.catalog?.trace_ref) this.remoteCatalogs.add(fingerprint(value.catalog));
          if (!Array.isArray(value)) for (const key of ["input", "output", "context", "play"]) noteCatalogs(value[key]);
        };
        if (this.prompt_version) noteCatalogs(clean);
        if (this.records.length > 2000) this.records.shift();
        this.broadcast("trace", clean);
      });
      const after = this.workBudget.checkpoint();
      if (after) await after;
      return clean;
    });
    this.chain = write.catch(() => {});
    return write;
  }
}
