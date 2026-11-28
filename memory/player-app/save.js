import path from "node:path";
import { mkdir, stat, unlink, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { persistentValue } from "../../observation/observation.js";
import { MemoryStore } from "./memory-store.js";
import { splitPersonalChanges } from "./play-experience.js";
import {
  readJSON,
  writeJSON,
  listFiles,
  safeId,
  isObject,
  clone,
  traceName,
  deletionTargets,
} from "../../runtime/files.js";



const FIELDS = ["personal_changes", "task_state", "memory", "block_knowledge"];

const OPTIONAL_FIELDS = new Set(["block_knowledge", "personal_changes"]);
const optional = data => Object.fromEntries([...OPTIONAL_FIELDS].filter(field => data[field]).map(field => [field, data[field]]));

export class SaveStore {
  constructor(root) {
    this.root = root;
    this.history = new MemoryStore(root);
  }
  folder(id) {
    return path.join(this.root, "data", safeId(id));
  }

  async load(character) {
    const folder = this.folder(character.id);
    await mkdir(folder, { recursive: true });
    const loadFile = async (file, initial) => {
      try {
        return await readJSON(file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        const value = clone(initial);
        const stored = persistentValue(value, "", { observationKeys: false });
        await writeJSON(file, stored);
        return stored;
      }
    };
    const task_state = await loadFile(
      path.join(folder, "task_state.json"),
      character.initial_task_state,
    );
    const memory = await loadFile(path.join(folder, "memory.json"), {
      memories: [],
    });
    this.validate({ task_state, memory });
    const block_knowledge = await readJSON(path.join(folder, "block_knowledge.json"), null);
    const personal_changes = await readJSON(path.join(folder, "personal_changes.json"), null);
    const data = this.separate({ task_state, memory, ...optional({ block_knowledge, personal_changes }) });
    if (data.task_state !== task_state) {


      await writeJSON(path.join(folder, "personal_changes.json"), data.personal_changes);
      await writeJSON(path.join(folder, "task_state.json"), data.task_state);
    }
    return data;
  }

  validate(data) {
    if (
      !isObject(data?.task_state) ||
      !isObject(data?.memory) ||
      !Array.isArray(data.memory.memories)
    )
      throw new Error(
        "Save data needs a task_state object and a memory object with a memories array.",
      );
    if (data.personal_changes != null && !Array.isArray(data.personal_changes.worlds))
      throw new Error("Saved personal changes need a worlds array.");
  }




  separate(data) {
    const split = splitPersonalChanges(data.task_state, data.personal_changes ?? null);
    return split.moved ? { ...data, task_state: split.task_state, personal_changes: split.personal_changes } : data;
  }

  async write(id, data, { fields = FIELDS } = {}) {
    this.validate(data);
    if (!Array.isArray(fields) || fields.some(field => !FIELDS.includes(field)))
      throw new Error("Save fields must name task_state, memory, block_knowledge, or personal_changes.");
    const selected = new Set(fields);
    if (selected.has("task_state") && selected.has("personal_changes")) data = this.separate(data);


    const stored = persistentValue(Object.fromEntries([...selected].map(field => [field, data[field]])), "", { observationKeys: false });
    for (const field of FIELDS.filter(field => selected.has(field))) {
      const file = path.join(this.folder(id), `${field}.json`);
      if (OPTIONAL_FIELDS.has(field) && !stored[field])
        await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
      else await writeJSON(file, stored[field]);
    }
  }

  async save(character, label = "Manual save", data) {
    data ??= await this.load(character);
    this.validate(data);
    const id = `save-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const snapshot = {
      id,
      label: String(label).trim().slice(0, 120) || "Manual save",
      saved_at: new Date().toISOString(),
      conversation_history: await this.history.snapshot(character.id),
      ...persistentValue(data, "", { observationKeys: false }),
    };
    await writeJSON(
      path.join(this.folder(character.id), "saves", `${id}.json`),
      snapshot,
    );
    return snapshot;
  }

  async list(id) {
    const folder = path.join(this.folder(id), "saves");
    const files = await listFiles(folder, ".json");
    const saves = [];
    for (const file of files.reverse()) {
      const save = await readJSON(path.join(folder, file));
      saves.push({
        id: file.slice(0, -5),
        label: save.label || "Save",
        saved_at: save.saved_at,
      });
    }
    return saves;
  }

  async restore(character, id) {
    safeId(id);
    const snapshot = await readJSON(
      path.join(this.folder(character.id), "saves", `${id}.json`),
    );
    this.validate(snapshot);

    const data = this.separate({ ...snapshot, personal_changes: snapshot.personal_changes ?? null });
    const history = data.conversation_history ?? await this.history.legacySnapshot(character.id, data.saved_at);
    await this.history.read(character.id, { ...history, active_session: null });
    await this.write(character.id, data);
    await this.history.restore(character.id, history);
    return { task_state: data.task_state, memory: data.memory, ...optional(data) };
  }

  async reset(character) {
    const data = {
      task_state: clone(character.initial_task_state),
      memory: { memories: [] },
    };
    await this.write(character.id, data);
    await this.history.reset(character.id);
    return data;
  }

  async traces(id) {
    const folder = path.join(this.folder(id), "traces");
    const files = await listFiles(folder, ".jsonl");
    return Promise.all(
      files
        .reverse()
        .map(async (file) => ({
          name: file,
          size: (await stat(path.join(folder, file))).size,
        })),
    );
  }

  async deleteCharacter(id) {
    const folder = path.resolve(this.folder(id));
    if (path.dirname(folder) !== path.resolve(this.root, "data"))
      throw new Error("Character data must stay inside data/.");
    await rm(folder, { recursive: true, force: true });
  }

  async deleteTraces(id, names) {
    const targets = deletionTargets(names, traceName);
    const folder = path.join(this.folder(id), "traces");
    const existing = await listFiles(folder, ".jsonl");
    if (targets.some(name => !existing.includes(name)))
      throw Object.assign(new Error("Session log not found."), { statusCode: 404 });
    for (const name of targets) {
      await unlink(path.join(folder, name));
      const inputs = path.resolve(folder, name.replace(/\.jsonl$/, ".inputs"));
      if (path.dirname(inputs) !== path.resolve(folder)) throw new Error("Decision inputs must stay inside the traces folder.");
      await rm(inputs, { recursive: true, force: true });
    }
    return targets;
  }
}
