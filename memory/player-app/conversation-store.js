import path from "node:path";
import { mkdir, open, readFile } from "node:fs/promises";
import { writeJSON, readJSON } from "../../runtime/files.js";
import { createHash } from "node:crypto";
import { parseConversationText } from "../conversation-archive.js";
import { createConversationSnapshot, canonicalSnapshotJSON } from "../conversation-snapshot.js";

class DeliveryError extends Error {
  constructor(cause) { super(cause.message, { cause }); this.name = "DeliveryError"; }
}

export async function readConversationFile(file, through = Infinity) {
  let text;
  try { text = await readFile(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") throw new Error("Conversation archive missing: " + path.basename(file)); throw error; }
  return parseConversationText(text, through);
}

export class ConversationStore {
  constructor({ file, indexFile, index, session, world }) {
    Object.assign(this, { file, indexFile, index, session, world });
    this.chain = Promise.resolve();
    this.n = 0;
    this.reserved = 0;
    this.speakers = new Map();
    this.scope = null;
    this.failure = null;
    this.pendingEcho = [];
  }
  async init() {
    await mkdir(path.dirname(this.file), { recursive: true });
    await this.writeRows([{ kind: "session", id: this.session.id, started_at: this.session.started_at,
      ...(this.session.legacy_trace ? { legacy_trace: this.session.legacy_trace } : {}),
      world: this.world ? { id: this.world.id, name: this.world.name } : null }]);
    this.index.sessions.push({ id: this.session.id, through: 0,
      ...(this.session.legacy_trace ? { legacy_trace: this.session.legacy_trace, import_complete: false } : {}) });
    this.index.active_session = this.session.id;
    await writeJSON(this.indexFile, this.index);
    return this;
  }
  async writeRows(rows) {
    const handle = await open(this.file, "a");
    try { await handle.writeFile(rows.map(row => JSON.stringify(row)).join("\n") + "\n"); await handle.sync(); }
    finally { await handle.close(); }
  }
  append(message, send, beforeSend) {

    const n = ++this.reserved;
    message.archive = { session: this.session.id, n };
    const job = this.chain.then(async () => {
      if (this.failure) throw this.failure;
      const date = message.at.slice(0, 10);
      const dimension = message.dimension || null;
      const nextScope = date + "|" + dimension;
      const rows = [];
      if (this.scope !== nextScope)
        rows.push({ kind: "scope", world: this.world ? { id: this.world.id, name: this.world.name } : null, dimension, date });
      const personId = message.player_id || "local:" + (this.world?.id || "unknown") + ":" + message.speaker;
      const speakerId = personId + "|" + message.speaker;
      let speaker = this.speakers.get(speakerId);
      if (!speaker) {
        speaker = "p" + (this.speakers.size + 1);
        rows.push({ kind: "speaker", key: speaker, name: message.speaker, person_id: personId,
          identity: message.identity || "name_in_world" });
      }
      rows.push({ kind: send ? "outgoing" : "message", n, speaker, at: message.at.slice(11).replace(/Z$/, ""),
        text: message.text, direction: message.direction });
      await this.writeRows(rows);
      this.scope = nextScope;
      this.speakers.set(speakerId, speaker);
      await writeJSON(this.indexFile, { ...this.index, sessions: this.index.sessions.map(item =>
        item.id === this.session.id ? { ...item, through: n } : item) });
      this.n = n;
      this.index.sessions.find(item => item.id === this.session.id).through = n;
      let confirmed = false;
      if (send) {
        let receipt;
        try {


          beforeSend?.();
          this.pendingEcho.push({ n, text: message.text });
          receipt = await send();
        }
        catch (error) { throw new DeliveryError(error); }
        confirmed = receipt?.confirmed === true;
        await this.writeRows([{ kind: "sent", n, confirmed }]);
      }
      return { ...message, player_id: personId, session_id: this.session.id, session_started_at: this.session.started_at,
        world_id: this.world?.id || null, world_name: this.world?.name || null,
        ...(send ? { delivery: confirmed ? "echoed" : "submitted" } : {}),
        archive: { session: this.session.id, n } };
    });
    this.chain = job.catch(error => { if (!(error instanceof DeliveryError)) this.failure = error; });
    return job;
  }
  echo(text) {
    const index = this.pendingEcho.findIndex(item => item.text === text);
    if (index < 0) return Promise.resolve();
    const { n } = this.pendingEcho.splice(index, 1)[0];
    const job = this.chain.then(() => this.writeRows([{ kind: "echo", n }]));
    this.chain = job.catch(error => { this.failure = error; });
    return job;
  }
  async reference(conversation, binding) {
    await this.flush();
    const index = await readJSON(this.indexFile);
    const parsed = new Map();
    for (const session of new Set([this.session.id, ...conversation.messages.map(message => message.archive?.session)])) {
      if (!Number.isSafeInteger(session) || session < 1) throw new Error("Conversation snapshot has an unarchived message.");
      parsed.set(session, parseConversationText(await readFile(path.join(path.dirname(this.file), "s" + session + ".jsonl"), "utf8")));
    }
    return createConversationSnapshot(conversation, index, parsed, { binding,
      hash: value => createHash("sha256").update(canonicalSnapshotJSON(value)).digest("hex") });
  }
  async flush() { await this.chain; if (this.failure) throw this.failure; }
  async close() {
    await this.flush();
    this.index.active_session = null;
    await writeJSON(this.indexFile, this.index);
  }
}
