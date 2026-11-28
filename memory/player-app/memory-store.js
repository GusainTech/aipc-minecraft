import path from "node:path";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readJSON, writeJSON, listFiles, safeId, clone } from "../../runtime/files.js";
import { ConversationStore, readConversationFile } from "./conversation-store.js";
import { TraceBlobDecoder } from "../../runtime/player-app/trace-codec.js";

const empty = () => ({ version: 1, generation: randomUUID(), sessions: [], active_session: null, legacy_imported: true });
function validateIndex(value) {
  if (value.version !== 1 || !Array.isArray(value.sessions)) throw new Error("Invalid conversation index.");
  const seen = new Set();
  for (const item of value.sessions) {
    if (!Number.isSafeInteger(item.id) || item.id < 1 || seen.has(item.id)) throw new Error("Invalid conversation session.");
    if (!Number.isSafeInteger(item.through) || item.through < 0) throw new Error("Invalid conversation range.");
    seen.add(item.id);
  }
  if (value.active_session != null && !seen.has(value.active_session)) throw new Error("Active conversation session is missing.");
}

export class MemoryStore {
  constructor(root) { this.root = root; this.indexLoads = new Map(); }
  folder(id) { return path.join(this.root, "data", safeId(id)); }
  indexFile(id) { return path.join(this.folder(id), "conversation-index.json"); }
  file(id, session) {
    if (!Number.isSafeInteger(session) || session < 1) throw new Error("Invalid conversation session.");
    return path.join(this.folder(id), "conversations", "s" + session + ".jsonl");
  }
  async index(id) {
    if (this.indexLoads.has(id)) return this.indexLoads.get(id);
    const job = this.loadIndex(id);
    this.indexLoads.set(id, job);
    try { return await job; }
    finally { this.indexLoads.delete(id); }
  }
  async loadIndex(id) {
    const value = await readJSON(this.indexFile(id), null);
    if (value) {
      validateIndex(value);
      if (value.legacy_imported === false) await this.importTraces(id, value);
      return value;
    }
    const initial = { ...empty(), legacy_imported: false };
    await writeJSON(this.indexFile(id), initial);
    await this.importTraces(id, initial);
    return readJSON(this.indexFile(id));
  }
  async read(id, index = null) {
    index ||= await this.index(id);
    validateIndex(index);
    const messages = [], delivery_unknown = [];
    for (const ref of index.sessions) {
      const result = await readConversationFile(this.file(id, ref.id), index.active_session === ref.id ? Infinity : ref.through);
      if (index.active_session === ref.id) ref.through = result.last;
      messages.push(...result.messages);
      delivery_unknown.push(...result.delivery_unknown);
    }
    return { messages, history: index.sessions.map(item => ({ ...item })), revision: messages.length, delivery_unknown };
  }
  async nextId(id) {
    const files = await listFiles(path.join(this.folder(id), "conversations"), ".jsonl");
    return Math.max(0, ...files.map(file => /^s(\d+)\.jsonl$/.exec(file)).filter(Boolean).map(match => Number(match[1]))) + 1;
  }
  async start(id, world, startedAt) {
    const index = await this.index(id);
    const history = await this.read(id, index);
    const session = { id: await this.nextId(id), started_at: startedAt };
    const archive = await new ConversationStore({ file: this.file(id, session.id), indexFile: this.indexFile(id),
      index, session, world }).init();
    archive.owner = id;
    return { archive, ...history };
  }
  async snapshot(id) {
    const index = await this.index(id);
    await this.read(id, index);
    return { ...clone(index), active_session: null };
  }
  async restore(id, snapshot) {
    const value = snapshot ? clone(snapshot) : empty();
    value.active_session = null;
    await this.read(id, value);
    value.generation = randomUUID();
    await writeJSON(this.indexFile(id), value);
  }
  async reset(id) { await writeJSON(this.indexFile(id), empty()); }
  async legacySnapshot(id, savedAt) {
    await this.index(id);
    const snapshot = empty();
    const cutoff = Date.parse(savedAt);
    if (!Number.isFinite(cutoff)) return snapshot;

    const files = await listFiles(path.join(this.folder(id), "conversations"), ".jsonl");
    const latest = new Map();
    for (const name of files) {
      const session = Number(/^s(\d+)\.jsonl$/.exec(name)?.[1]);
      if (!session) continue;
      const result = await readConversationFile(this.file(id, session));
      if (!result.session.legacy_trace) continue;
      const previous = latest.get(result.session.legacy_trace);
      if (!previous || previous.session.id < session) latest.set(result.session.legacy_trace, result);
    }
    for (const result of latest.values()) {
      const beforeSave = result.messages.filter(message => Date.parse(message.at) <= cutoff);
      if (beforeSave.length) snapshot.sessions.push({ id: result.session.id, through: Math.max(...beforeSave.map(message => message.archive.n)) });
    }
    snapshot.sessions.sort((a, b) => a.id - b.id);
    return snapshot;
  }
  async summary(id) {
    const index = await this.index(id);
    const result = await this.read(id, index);
    return { message_count: result.messages.length, sessions: index.sessions.length, history: result.history };
  }
  async importTraces(id, index) {
    const traces = await listFiles(path.join(this.folder(id), "traces"), ".jsonl");
    for (const name of traces) {
      if (index.sessions.some(ref => ref.legacy_trace === name && ref.import_complete)) continue;
      index.sessions = index.sessions.filter(ref => ref.legacy_trace !== name);
      index.active_session = null;
      await writeJSON(this.indexFile(id), index);
      const text = await readFile(path.join(this.folder(id), "traces", name), "utf8");
      const lines = text.split("\n").filter(Boolean);
      const events = [], decoder = new TraceBlobDecoder();
      for (let i = 0; i < lines.length; i++) {
        let event;
        try { event = JSON.parse(lines[i]); }
        catch (error) { if (i !== lines.length - 1 || text.endsWith("\n")) throw error; continue; }

        event = decoder.record(event);
        if (event) events.push(event);
      }
      const seen = new Set();
      const messages = events.filter(event => {
        if (!["conversation_received", "conversation_sent"].includes(event.kind) || !event.message) return false;
        const key = event.id || JSON.stringify(event);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (!messages.length) continue;
      const session = { id: await this.nextId(id), started_at: messages[0].message.at, legacy_trace: name };
      const archive = await new ConversationStore({ file: this.file(id, session.id), indexFile: this.indexFile(id),
        index, session, world: null }).init();
      for (const event of messages)
        await archive.append({ ...event.message,
          ...(event.kind === "conversation_sent" ? { player_id: "companion:" + id, identity: "companion" } :
            !event.message.player_id ? { player_id: "legacy:" + session.id + ":" + event.message.speaker, identity: "unknown" } : {}),
          direction: event.kind === "conversation_sent" ? "sent" : "received" });
      index.sessions.find(ref => ref.id === session.id).import_complete = true;
      await archive.close();
    }
    index.legacy_imported = true;
    await writeJSON(this.indexFile(id), index);
  }
}
