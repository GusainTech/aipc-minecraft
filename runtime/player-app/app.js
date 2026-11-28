import { EventEmitter } from "node:events";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import {
  readJSON,
  writeJSON,
  listFiles,
  safeId,
  promptName,
  atomicWrite,
  isObject,
  errorInfo,
  deletionTargets,
} from "../files.js";
import { discoverNodes, publicNodes } from "../registry.js";
import { CHARACTER_FOLDER, OBSERVATION_FOLDER, PIPELINE_FILE, PROMPT_FOLDER, PROMPT_SUFFIX } from "../workspace.js";
import {
  readPipeline,
  writePipeline,
  validatePipeline,
  pipelineNeedsApiKey,
  listPipelines,
  promptReferences,
} from "../pipeline.js";
import { SaveStore } from "../../memory/player-app/save.js";
import { TraceLog } from "./trace.js";
import { Runner } from "./runner.js";
import { MinecraftGame, MINECRAFT_VERSION } from "../../minecraft/player-app/game.js";
import { minecraftSupport } from "../../minecraft/minecraft-versions.js";
import { createLLM } from "../../decision/llm.js";
import { REASONING_EFFORTS, withCharacterDefaults } from "../../decision/llm-options.js";
import { systemClock } from "../../conversation/conversation.js";
import { OBSERVATION_OPTIONS, observationSettings } from "../../observation/player-app/observation-settings.js";
import { modelObservation } from "../../observation/player-app/observation-format.js";
import { WorldRegistry } from "../../memory/player-app/world-identity.js";
import { conversationTranscript } from "../../memory/memory-format.js";

export class CompanionApp extends EventEmitter {
  constructor(
    root,
    {

      schematics = null,
      game = new MinecraftGame(schematics ? { schematics } : {}),
      llmFactory = createLLM,
      hasLLMAccess = null,
      dataRoot = root,
      nodeFolders = [],
      examplesFolder = null,
      clock,
      worldInspector,
      remoteConfiguration = null,
      minecraftUsername = null,


      saveMyName = null,
    } = {},
  ) {
    super();
    this.root = root;
    this.minecraftUsername = minecraftUsername;
    this.saveMyName = typeof saveMyName === "function" ? saveMyName : null;
    this.dataRoot = dataRoot;
    this.remoteConfiguration = remoteConfiguration;
    this.pipelineFile = PIPELINE_FILE;

    this.nodeFolders = [root, ...nodeFolders];
    this.pipelineOptions = { examples: examplesFolder };
    this.game = game;
    this.llmFactory = llmFactory;
    this.hasLLMAccess = hasLLMAccess;
    this.clock = clock;
    this.store = new SaveStore(dataRoot);
    this.worlds = new WorldRegistry(dataRoot, worldInspector ? { inspect: worldInspector } : {});
    this.status = {
      connection: "disconnected",
      character_id: null,
      port: null,
      session_id: null,
      queue: 0,
      processing: false,
      last_error: null,
      message_count: 0,
      next_check_at: null,
    };
    this.runner = null;
    this.connectionController = null;
    this.trace = null;
    this.lastDecision = null;
    this.mutations = Promise.resolve();
    this.closing = false;
    game.on("observation", (value) => this.broadcast("observation", this.observationPreview(value)));
    game.on("disconnected", (reason, error) => {
      if (error?.code === "MINECRAFT_KICKED") this.report(error);
      this.endConnection(
        `Disconnected: ${reason}`,
        error || new Error(`Minecraft connection closed: ${reason}`),
        {
          kind: "session_disconnected",
          reason,
          ...(error
            ? { transport: { code: error.code, ...errorInfo(error) } }
            : {}),
        },
      );
    });
    game.on("fault", (error) => {
      this.report(error);
      this.endConnection("Connection error", error);
    });
  }
  endConnection(label, error, event) {
    if (!["connecting", "connected"].includes(this.status.connection)) return;
    const controller = this.connectionController;
    if (!controller || controller.signal.aborted) return;

    controller.abort(error);
    this.status.connection = "leaving";
    this.clearDecision();
    this.broadcast("status", this.status);
    this.runner?.cancel();
    this.mutate(async () => {
      if (this.connectionController !== controller) return;
      if (event) await this.trace.record(event);
      return this.finishSession(label);
    }).catch((error) => this.report(error));
  }
  async init() {
    this.settings = {
      api_key: "",
      default_model: "gpt-6-luna",
      gemini_api_key: "",
      gemini_default_model: "gemini-3.5-flash-lite",
      claude_api_key: "",
      claude_default_model: "claude-haiku-5-5",
      ...await readJSON(path.join(this.dataRoot, "settings.json"), {}),
    };
    let configurations = await this.observationConfigurations();
    if (this.settings.observation && !this.settings.observation_configuration) {

      let id = "imported";
      for (let suffix = 2; configurations.some(item => item.id === id); suffix++)
        id = `imported-${suffix}`;
      const configuration = { id, name: "Imported settings", options: observationSettings(this.settings.observation) };
      await writeJSON(path.join(this.root, OBSERVATION_FOLDER, `${id}.json`), configuration);
      configurations.push(configuration);
      this.settings.observation_configuration = id;
    }
    if (!configurations.length) {
      const configuration = { id: "default", name: "Default", options: observationSettings() };
      await writeJSON(path.join(this.root, OBSERVATION_FOLDER, "default.json"), configuration);
      configurations.push(configuration);
    }
    const configuration = configurations.find(item => item.id === this.settings.observation_configuration)
      || configurations.find(item => item.id === "default") || configurations[0];
    this.settings.observation_configuration = configuration.id;
    this.settings.observation = configuration.options;
    this.game.setObservationSettings?.(this.settings.observation);
    this.registry = await discoverNodes(this.nodeFolders);
    if (!this.remoteConfiguration) {
      await listFiles(path.join(this.root, CHARACTER_FOLDER), ".json");
      await listFiles(path.join(this.root, PROMPT_FOLDER), PROMPT_SUFFIX);
    }
    const characters = await this.characters();
    if (!characters.some(character => character.id === this.settings.default_character))
      this.settings.default_character = characters.find(character => character.id === "rowan")?.id
        || characters[0]?.id || null;
    await this.persistSettings(this.settings);
    return this;
  }
  broadcast(event, data) {
    this.emit("broadcast", event, data);
  }
  clearDecision() {
    this.lastDecision = null;
    this.broadcast("decision", null);
  }
  previewDecision(update) {
    if (this.status.connection !== "connected" || this.connectionController?.signal.aborted) return;
    if (update.error) update = { ...update,
      error: JSON.parse(this.redact(JSON.stringify(update.error))) };
    const at = new Date((this.clock || systemClock).now()).toISOString();
    if (update.status === "running")
      this.lastDecision = { started_at: at, character_id: this.status.character_id, ...structuredClone(update) };
    else {
      if (this.lastDecision?.run_id !== update.run_id || this.lastDecision?.step_id !== update.step_id) return;
      Object.assign(this.lastDecision, structuredClone(update));
      if (update.status) this.lastDecision.completed_at = at;
    }

    this.broadcast("decision", this.lastDecision);
  }
  report(error) {
    this.status.last_error = this.redact(error.message || String(error));
    this.broadcast("status", this.status);
  }
  apiKeys() {
    return [this.settings.api_key, this.settings.gemini_api_key, this.settings.claude_api_key].filter(Boolean);
  }
  redact(text) {
    for (const key of this.apiKeys()) text = text.split(key).join("[REDACTED]");
    return text;
  }
  publicSettings() {
    return {
      has_api_key: Boolean(this.settings.api_key),
      default_model: this.settings.default_model,
      has_gemini_api_key: Boolean(this.settings.gemini_api_key),
      gemini_default_model: this.settings.gemini_default_model,
      has_claude_api_key: Boolean(this.settings.claude_api_key),
      claude_default_model: this.settings.claude_default_model,
      default_character: this.settings.default_character,
      observation_configuration: this.settings.observation_configuration,
      observation: { ...this.settings.observation },
    };
  }
  observationPreview(value = this.game.observe()) {
    if (!value.connected) return value;
    const collector = { ...value, observation_settings: { ...this.settings?.observation } };
    return { ...collector, model_preview: modelObservation(collector) };
  }
  mutate(action) {
    const operation = this.mutations.then(action);
    this.mutations = operation.catch(() => {});
    return operation;
  }
  requireOffline() {
    if (this.status.connection !== "disconnected")
      throw Object.assign(
        new Error(
          "Leave the world before editing settings, files or saved data.",
        ),
        { statusCode: 409 },
      );
  }
  async persistSettings(settings) {
    const { observation, ...stored } = settings;
    await writeJSON(path.join(this.dataRoot, "settings.json"), stored);
  }
  validateObservationConfiguration(configuration) {
    safeId(configuration?.id);
    if (typeof configuration.name !== "string" || !configuration.name.trim() || configuration.name.length > 80)
      throw new Error("Observation configuration needs a name (1–80 characters).");
    if (!isObject(configuration.options))
      throw new Error("Observation configuration needs an options object.");
    return { ...configuration, name: configuration.name.trim(),
      options: observationSettings(configuration.options, { strict: true }) };
  }
  async observationConfigurations() {
    const files = await listFiles(path.join(this.root, OBSERVATION_FOLDER), ".json");
    const configurations = await Promise.all(files.map(async file => {
      const configuration = this.validateObservationConfiguration(await readJSON(path.join(this.root, OBSERVATION_FOLDER, file)));
      if (file !== `${configuration.id}.json`)
        throw new Error(`Observation filename ${file} must match its ID.`);
      return configuration;
    }));
    return configurations.sort((a, b) => Number(b.id === this.settings.observation_configuration)
      - Number(a.id === this.settings.observation_configuration) || a.id.localeCompare(b.id));
  }
  async observationConfiguration(id) {
    safeId(id);
    const configuration = await readJSON(path.join(this.root, OBSERVATION_FOLDER, `${id}.json`), null);
    if (!configuration)
      throw Object.assign(new Error("Observation configuration not found."), { statusCode: 404 });
    const result = this.validateObservationConfiguration(configuration);
    if (result.id !== id) throw new Error("Observation configuration ID does not match the filename.");
    return result;
  }
  publishObservationConfiguration(configuration) {
    if (configuration.id === this.settings.observation_configuration) {
      this.settings.observation = { ...configuration.options };
      this.game.setObservationSettings?.(this.settings.observation);
      this.broadcast("observation", this.observationPreview());
      this.broadcast("observation_settings", this.settings.observation);
    }
    this.broadcast("observation_configuration", { configuration,
      active_id: this.settings.observation_configuration });
  }
  async saveObservationConfiguration(id, value, create = false) {
    return this.mutate(async () => {
      const configuration = this.validateObservationConfiguration(value);
      if (configuration.id !== id) throw new Error("An observation configuration ID is fixed after creation.");
      const exists = (await listFiles(path.join(this.root, OBSERVATION_FOLDER), ".json")).includes(`${id}.json`);
      if (create && exists)
        throw Object.assign(new Error("This observation configuration ID already exists."), { statusCode: 409 });
      if (!create && !exists)
        throw Object.assign(new Error("Observation configuration not found."), { statusCode: 404 });
      await writeJSON(path.join(this.root, OBSERVATION_FOLDER, `${id}.json`), configuration);
      this.publishObservationConfiguration(configuration);
      return configuration;
    });
  }
  async selectObservationConfiguration(id) {
    return this.mutate(async () => {
      const configuration = await this.observationConfiguration(id);
      const next = { ...this.settings, observation_configuration: id, observation: configuration.options };
      await this.persistSettings(next);
      this.settings = next;
      this.publishObservationConfiguration(configuration);
      return this.publicSettings();
    });
  }
  async deleteObservationConfigurations(ids) {
    return this.mutate(async () => {
      const targets = deletionTargets(ids);
      const configurations = await this.observationConfigurations();
      if (targets.some(id => !configurations.some(item => item.id === id)))
        throw Object.assign(new Error("Observation configuration not found."), { statusCode: 404 });
      const remaining = configurations.filter(item => !targets.includes(item.id));
      if (!remaining.length)
        throw Object.assign(new Error("Keep at least one observation configuration."), { statusCode: 409 });
      const active = remaining.find(item => item.id === this.settings.observation_configuration) || remaining[0];
      const next = { ...this.settings, observation_configuration: active.id, observation: active.options };
      await this.persistSettings(next);
      this.settings = next;
      for (const id of targets) await unlink(path.join(this.root, OBSERVATION_FOLDER, `${id}.json`));
      this.broadcast("observation_configurations_deleted", { ids: targets, active_id: active.id });
      this.publishObservationConfiguration(active);
      return { deleted: targets, active_id: active.id };
    });
  }
  async characters() {


    if (this.remoteConfiguration) return structuredClone(this.remoteConfiguration().characters)
      .map((character) => (this.minecraftUsername ? { ...character, minecraft_username: this.minecraftUsername } : character));
    const files = await listFiles(path.join(this.root, CHARACTER_FOLDER), ".json");
    const characters = await Promise.all(
      files.map(async (file) => {
        const character = await readJSON(
          path.join(this.root, CHARACTER_FOLDER, file),
        );
        this.validateCharacter(character);
        if (file !== `${character.id}.json`)
          throw new Error(`Character filename ${file} must match its ID.`);
        return withCharacterDefaults(character);
      }),
    );
    return characters.sort((a, b) => Number(b.id === this.settings.default_character)
      - Number(a.id === this.settings.default_character));
  }
  async setDefaultCharacter(id) {
    return this.mutate(async () => {
      this.requireOffline();
      try {
        await this.character(id);
      } catch (error) {
        if (error.code === "ENOENT")
          throw Object.assign(new Error("Character not found."), { statusCode: 404 });
        throw error;
      }
      const next = { ...this.settings, default_character: id };
      await this.persistSettings(next);
      this.settings = next;
      this.broadcast("character_default", { id });
      return this.publicSettings();
    });
  }
  validateCharacter(character) {
    safeId(character?.id);
    if (!isObject(character.definition))
      throw new Error("Character needs a definition object.");
    if (
      typeof character.definition.name !== "string" ||
      !character.definition.name.trim() ||
      character.definition.name.length > 80
    )
      throw new Error("Character definition needs a name (1–80 characters).");
    if (
      typeof character.runtime_model !== "string" ||
      !character.runtime_model.trim()
    )
      throw new Error("Character needs a runtime_model.");
    if (!["openai", "gemini", "claude"].includes(character.runtime_provider ?? "openai"))
      throw new Error("Character runtime_provider must be openai, gemini or claude.");
    if (character.runtime_reasoning_effort !== undefined && !REASONING_EFFORTS.includes(character.runtime_reasoning_effort))
      throw new Error(`Character runtime_reasoning_effort must be one of: ${REASONING_EFFORTS.join(", ")}.`);
    if (!isObject(character.initial_task_state))
      throw new Error("Character needs an initial_task_state object.");
  }
  async character(id) {
    safeId(id);
    if (this.remoteConfiguration) {
      const character = (await this.characters()).find(item => item.id === id);
      if (!character) throw new Error("Companion not available from the service.");
      return character;
    }
    const character = await readJSON(
      path.join(this.root, CHARACTER_FOLDER, `${id}.json`),
    );
    this.validateCharacter(character);
    if (character.id !== id)
      throw new Error("Character ID does not match the filename.");

    return withCharacterDefaults(this.minecraftUsername ? { ...character, minecraft_username: this.minecraftUsername } : character);
  }
  async validation(pipeline, characterId) {
    const character = characterId
      ? await this.character(characterId)
      : (await this.characters())[0];
    const data = character
      ? await this.store.load(character)
      : { task_state: {}, memory: { memories: [] } };
    return validatePipeline(pipeline, this.registry, this.root, {
      character,
      ...data,
      conversation: {
        now: "2026-01-01T00:00:00Z",
        session_started_at: "2026-01-01T00:00:00Z",
        messages: [],
      },
      observation: {
        connected: true,
        self: {
          username:
            character?.minecraft_username || character?.definition.name || "",
          is_alive: true,
          last_death: null,
          last_respawn: null,
          position: { x: 0, y: 0, z: 0 },
          health_points: 20,
          hunger_bar: { filled: 20, capacity: 20 },
        },
        world: { dimension: "overworld", time_of_day: "06:00" },
        other_online_player_names: [],
      },
    });
  }
  async state() {
    if (this.status.connection === "disconnected")
      this.registry = await discoverNodes(this.nodeFolders);
    const pipeline = await readPipeline(this.root, this.pipelineFile, this.pipelineOptions);
    return {
      app: {
        name: "companion",
        version: "0.5.0",
        minecraft_version: this.game.minecraftVersion || MINECRAFT_VERSION,
        minecraft_data_version: this.game.versionSupport?.data_version ?? null,
        minecraft_game_files: this.game.gameFiles,
        minecraft_support: minecraftSupport(),
      },
      status: { ...this.status },
      settings: this.publicSettings(),
      observation_options: OBSERVATION_OPTIONS,
      observation_configurations: await this.observationConfigurations(),
      characters: await this.characters(),
      nodes: publicNodes(this.registry),
      pipeline,
      pipeline_file: this.pipelineFile,
      pipeline_files: await listPipelines(this.root, this.pipelineOptions),
      prompts: (await listFiles(path.join(this.root, PROMPT_FOLDER), PROMPT_SUFFIX)).filter(
        (name) => /\.(md|txt)$/.test(name),
      ),
      validation: await this.validation(pipeline),
      traces: this.trace?.records || [],
      conversation: this.runner ? this.conversationPreview() : null,
      observation: this.observationPreview(),
      last_decision: this.lastDecision ? structuredClone(this.lastDecision) : null,
      play: this.runner?.play?.snapshot() || null,
    };
  }
  async saveCharacter(id, character, create = false) {
    return this.mutate(async () => {
      this.requireOffline();
      this.validateCharacter(character);
      if (character.id !== id)
        throw new Error("A character ID is fixed after creation.");
      const existing = (await this.characters()).some((item) => item.id === id);
      if (create && existing)
        throw Object.assign(new Error("This character ID already exists."), {
          statusCode: 409,
        });
      if (!create && !existing)
        throw Object.assign(new Error("Character not found."), {
          statusCode: 404,
        });
      await writeJSON(
        path.join(this.root, CHARACTER_FOLDER, `${safeId(id)}.json`),
        character,
      );
      await this.store.load(character);
      if (!this.settings.default_character) {
        const next = { ...this.settings, default_character: id };
        await this.persistSettings(next);
        this.settings = next;
      }
      return character;
    });
  }
  async deleteCharacters(ids) {
    return this.mutate(async () => {
      this.requireOffline();
      const targets = deletionTargets(ids);
      const characters = await this.characters();
      if (targets.some(id => !characters.some(item => item.id === id)))
        throw Object.assign(new Error("Character not found."), { statusCode: 404 });
      const remaining = characters.filter(item => !targets.includes(item.id));
      if (!remaining.length)
        throw Object.assign(new Error("Keep at least one character."), { statusCode: 409 });
      const defaultId = remaining.find(item => item.id === this.settings.default_character)?.id || remaining[0].id;
      const next = { ...this.settings, default_character: defaultId };
      await this.persistSettings(next);
      this.settings = next;
      for (const id of targets) {
        await this.store.deleteCharacter(id);
        await unlink(path.join(this.root, CHARACTER_FOLDER, `${id}.json`));
        this.clearDeletedTrace(id);
      }
      this.broadcast("characters_deleted", { ids: targets, default_character: defaultId });
      return { deleted: targets, default_character: defaultId };
    });
  }
  async savePrompt(name, content, create = false) {
    return this.mutate(async () => {
      this.requireOffline();
      promptName(name);
      if (typeof content !== "string" || content.length > 256000)
        throw new Error("Prompt must be text, up to 256 KB.");
      const exists = (await listFiles(path.join(this.root, PROMPT_FOLDER), PROMPT_SUFFIX)).includes(name);
      if (
        create &&
        exists
      )
        throw Object.assign(
          new Error("A prompt with that filename already exists."),
          { statusCode: 409 },
        );
      if (!create && !exists)
        throw Object.assign(new Error("Prompt not found."), { statusCode: 404 });
      await atomicWrite(path.join(this.root, PROMPT_FOLDER, name), content);
      return { name, content };
    });
  }
  async prompt(name) {
    promptName(name);
    return {
      name,
      content: await readFile(path.join(this.root, PROMPT_FOLDER, name), "utf8"),
    };
  }
  async deletePrompts(names) {
    return this.mutate(async () => {
      this.requireOffline();
      const targets = deletionTargets(names, promptName);
      const existing = await listFiles(path.join(this.root, PROMPT_FOLDER), PROMPT_SUFFIX);
      if (targets.some(name => !existing.includes(name)))
        throw Object.assign(new Error("Prompt not found."), { statusCode: 404 });
      const usedBy = [];
      for (const file of await listPipelines(this.root, this.pipelineOptions)) {
        let references;
        try { references = promptReferences(await readPipeline(this.root, file, this.pipelineOptions)); }
        catch {
          throw Object.assign(new Error(`Cannot check prompt references in ${file}. Fix this workflow before deleting prompts.`), { statusCode: 422 });
        }
        if (targets.some(name => references.has(name))) usedBy.push(file);
      }
      if (usedBy.length)
        throw Object.assign(new Error(`These prompts are used by ${usedBy.join(", ")}. Change those workflow references before deleting them.`), { statusCode: 409 });
      for (const name of targets) await unlink(path.join(this.root, PROMPT_FOLDER, name));
      this.broadcast("prompts_deleted", { names: targets });
      return { deleted: targets };
    });
  }
  async selectPipeline(file = this.pipelineFile) {
    return this.mutate(async () => {
      this.requireOffline();
      const pipeline = await readPipeline(this.root, file, this.pipelineOptions);
      this.registry = await discoverNodes(this.nodeFolders);
      const validation = await this.validation(pipeline);
      if (validation.errors.length)
        throw Object.assign(
          new Error(`Cannot open ${file}. Fix its YAML errors first.`),
          {
            statusCode: 422,
            validation,
          },
        );
      this.pipelineFile = file;
      return { pipeline, pipeline_file: file, validation };
    });
  }
  async savePipeline(pipeline, characterId, file = this.pipelineFile) {
    return this.mutate(async () => {
      this.requireOffline();
      this.registry = await discoverNodes(this.nodeFolders);
      const validation = await this.validation(pipeline, characterId);
      if (validation.errors.length)
        throw Object.assign(
          new Error("Pipeline has errors. Fix them before saving."),
          { statusCode: 422, validation },
        );
      await writePipeline(this.root, pipeline, file, this.pipelineOptions);
      return { pipeline, pipeline_file: file, validation };
    });
  }
  async saveSettings(settings) {
    return this.mutate(async () => {
      this.requireOffline();
      const next = { ...this.settings };
      for (const field of ["api_key", "gemini_api_key", "claude_api_key"]) {
        if (!Object.hasOwn(settings, field)) continue;
        if (
          typeof settings[field] !== "string" ||
          settings[field].length > 512
        )
          throw new Error("Invalid API key.");
        next[field] = settings[field].trim();
      }
      for (const field of ["default_model", "gemini_default_model", "claude_default_model"]) {
        if (!Object.hasOwn(settings, field)) continue;
        if (
          typeof settings[field] !== "string" ||
          !settings[field].trim()
        )
          throw new Error("Enter a model name.");
        next[field] = settings[field].trim();
      }
      await this.persistSettings(next);
      this.settings = next;
      return this.publicSettings();
    });
  }
  async saveObservationSettings(value) {
    return this.mutate(async () => {
      const current = await this.observationConfiguration(this.settings.observation_configuration);
      const configuration = { ...current,
        options: observationSettings(value, { strict: true, base: current.options }) };
      await writeJSON(path.join(this.root, OBSERVATION_FOLDER, `${configuration.id}.json`), configuration);
      this.publishObservationConfiguration(configuration);
      return { observation: configuration.options };
    });
  }
  conversationPreview() {
    const snapshot = this.runner.conversation.preview();
    return { now: snapshot.now, session_started_at: snapshot.session_started_at,
      message_count: snapshot.message_count, restored_message_count: snapshot.restored_message_count,
      history: snapshot.history, revision: snapshot.revision, world: this.status.world,
      messages: snapshot.messages.slice(-50) };
  }
  async conversationHistory(id, { offset = 0, limit = 100, session, world, player, q } = {}) {
    await this.character(id);
    if (this.runner?.character.id === id) await this.runner.conversation.flush();
    const history = await this.store.history.read(id);
    let messages = history.messages;
    if (session) messages = messages.filter(message => String(message.session_id) === String(session));
    if (world) messages = messages.filter(message => message.world_id === world);
    if (player) messages = messages.filter(message => message.player_id === player || message.speaker === player);
    if (q) messages = messages.filter(message => message.text.toLowerCase().includes(q.toLowerCase()));
    offset = Math.max(0, Number(offset) || 0);
    limit = Math.min(200, Math.max(1, Number(limit) || 100));
    const page = messages.slice(offset, offset + limit);
    return { total: messages.length, offset, limit, messages: page, delivery_unknown: history.delivery_unknown,
      transcript: conversationTranscript({ ...history, messages: page }) };
  }
  async invite(characterId, port, file = this.pipelineFile, worldId = null, { signal: invitationSignal, nemesisOpponent, beforePlay } = {}) {
    return this.mutate(async () => {
      invitationSignal?.throwIfAborted();
      this.requireOffline();
      if (this.closing) throw new Error("The app is shutting down.");
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("Enter a LAN port between 1 and 65535.");
      const character = await this.character(characterId);
      const provider = character.runtime_provider ?? "openai";
      const apiKey = this.settings[provider === "openai" ? "api_key" : `${provider}_api_key`];
      const providerName = { openai: "OpenAI", gemini: "Gemini", claude: "Claude" }[provider];
      this.registry = await discoverNodes(this.nodeFolders);
      const pipeline = this.remoteConfiguration ? structuredClone(this.remoteConfiguration().pipeline) : await readPipeline(this.root, file, this.pipelineOptions);
      if (
        pipelineNeedsApiKey(pipeline, this.registry) &&
        !(this.hasLLMAccess ? this.hasLLMAccess(provider) : apiKey)
      )
        throw new Error(
          `This workflow uses an LLM. Add a ${providerName} API key or choose a workflow without LLM nodes.`,
        );
      const validation = await this.validation(pipeline, characterId);
      if (validation.errors.length)
        throw Object.assign(
          new Error("Pipeline has errors. Fix them before inviting."),
          { statusCode: 422, validation },
        );
      const data = await this.store.load(character);
      const world = await this.worlds.resolve(port, worldId);
      invitationSignal?.throwIfAborted();
      this.pipelineFile = file;
      this.trace = new TraceLog(
        this.dataRoot,
        character.id,
        (event, payload) => this.broadcast(event, payload),
        this.apiKeys(),
      );
      await this.trace.init();
      this.trace.prompt_version = this.remoteConfiguration?.().prompt_version;
      this.connectionController = new AbortController();
      const signal = invitationSignal
        ? AbortSignal.any([this.connectionController.signal, invitationSignal])
        : this.connectionController.signal;
      Object.assign(this.status, {
        connection: "connecting",
        character_id: character.id,
        port,
        session_id: this.trace.session_id,
        world,
        last_error: null,
        message_count: 0,
        next_check_at: null,
      });
      this.broadcast("session", { session_id: this.trace.session_id });
      this.clearDecision();
      this.broadcast("status", this.status);
      let offPendingChat = () => {}, sessionHistory = null;
      try {
        await this.trace.record({
          kind: "session_connecting",
          character_id: character.id,
          port,
          pipeline_file: file,
          provider,
        });
        signal.throwIfAborted();
        await this.game.connect(character, port, { sessionId: this.trace.session_id, signal, nemesisOpponent });
        await beforePlay?.();
        signal.throwIfAborted();
        const pendingChat = [];
        offPendingChat = this.game.onChat((speaker, text) => {
          if (speaker !== this.game.username) pendingChat.push({ speaker, text, at: new Date((this.clock || systemClock).now()).toISOString(),
            ...this.game.chatIdentity?.(speaker) });
        });
        let history;
        try { history = await this.store.history.start(character.id, world, new Date((this.clock || systemClock).now()).toISOString()); }
        catch (error) { offPendingChat(); throw error; }
        sessionHistory = history;
        this.status.connection = "connected";
        this.broadcast("status", this.status);
        signal.throwIfAborted();
        this.runner = new Runner({
          root: this.root,
          pipeline,
          registry: this.registry,
          character,
          archive: history.archive,
          history,
          data,
          game: this.game,
          llm: pipelineNeedsApiKey(pipeline, this.registry)
            ? this.llmFactory(apiKey, provider)
            : null,
          clock: this.clock,
          saveMyName: this.saveMyName,
          onError: (error) => this.report(error),
          onDecision: (update) => this.previewDecision(update),
          onPlay: (value) => this.broadcast("play", value),
          observationOptions: () => this.settings.observation,
          onConversation: (update, conversation) => {
            Object.assign(this.status, update);
            this.broadcast("status", this.status);
            this.broadcast("conversation", this.conversationPreview());
          },
          store: this.store,
          trace: this.trace,
          onQueue: (queue, processing) => {
            this.status.queue = queue;
            this.status.processing = processing;
            this.broadcast("status", this.status);
          },
        });
        await this.trace.record({
          kind: "session_connected",
          character_id: character.id,
          minecraft: { version: this.game.minecraftVersion, data_version: this.game.versionSupport?.data_version ?? null,
            status: this.game.versionSupport?.status ?? null, game_files: this.game.gameFiles },
          observation: this.game.observe(),
          warnings: validation.warnings,
        });
        signal.throwIfAborted();
        for (let i = 0; i < pendingChat.length; i++) {
          const message = pendingChat[i];
          const stored = await history.archive.append({ ...message, direction: "received" });
          this.runner.conversation.messages.push(stored);
        }
        offPendingChat();
        this.runner.start();
        signal.throwIfAborted();
        this.broadcast("status", this.status);
        return { status: this.status, validation };
      } catch (error) {
        offPendingChat();
        const cleanupErrors = [];
        const failedRunner = this.runner;
        try { if (failedRunner) await failedRunner.stop(); } catch (failure) { cleanupErrors.push(errorInfo(failure)); }
        try { if (sessionHistory) await sessionHistory.archive.close(); } catch (failure) { cleanupErrors.push(errorInfo(failure)); }
        this.runner = null;
        this.clearDecision();
        try { await this.game.leave(); }
        finally { await failedRunner?.settleDataWrites?.(); }
        this.connectionController = null;
        Object.assign(this.status, {
          connection: "disconnected",
          character_id: null,
          port: null,
          queue: 0,
          processing: false,
          next_check_at: null,
        });
        this.report(error);
        await this.trace.record({
          kind: "session_failed",
          error: errorInfo(error),
          ...(cleanupErrors.length ? { cleanup_errors: cleanupErrors } : {}),
        });
        throw error;
      }
    });
  }
  async finishSession(label = "End of session") {
    if (!this.runner && this.status.connection === "disconnected")
      return { status: this.status };
    this.status.connection = "leaving";
    this.clearDecision();
    this.broadcast("status", this.status);
    const runner = this.runner;
    let failure;
    try {
      if (runner) await runner.stop();
      if (runner) await runner.conversation.archive?.close();
    } catch (error) { failure = error; this.report(error); }
    try {

      try { await this.game.leave(); }
      finally { await runner?.settleDataWrites?.(); }
      if (runner) {
        await this.store.write(runner.character.id, runner.data);
        const save = await this.store.save(runner.character, label, runner.data);
        await this.trace.record({ kind: "session_saved", save_id: save.id, label });
      }
    } catch (error) { failure ||= error; this.report(error); }
    this.runner = null;
    this.connectionController = null;
    Object.assign(this.status, {
      connection: "disconnected",
      character_id: null,
      port: null,
      queue: 0,
      processing: false,
    });
    this.broadcast("status", this.status);
    if (failure) throw failure;
    return { status: this.status };
  }
  async leave() {
    return this.mutate(() => this.finishSession());
  }
  async data(id) {
    const character = await this.character(id);
    const current =
      this.runner?.character.id === id
        ? this.runner.data
        : await this.store.load(character);
    return {
      ...structuredClone(current),
      saves: await this.store.list(id),
      traces: await this.store.traces(id),
      conversation_history: await this.store.history.summary(id),
    };
  }
  async dataAction(id, action, payload = {}) {
    return this.mutate(async () => {
      this.requireOffline();
      const character = await this.character(id);
      if (action === "save") return this.store.save(character, payload.label);
      if (action === "restore")
        return this.store.restore(character, payload.save_id);
      if (action === "reset") return this.store.reset(character);
      if (action === "edit") {
        this.store.validate(payload);
        const current = await this.store.load(character);

        const kept = ["block_knowledge", "personal_changes"].filter(field => !Object.hasOwn(payload, field) && current[field]);
        const edited = this.store.separate({ ...payload, ...Object.fromEntries(kept.map(field => [field, current[field]])) });
        await this.store.write(id, edited);
        return edited;
      }
      throw new Error("Unknown data action.");
    });
  }
  clearDeletedTrace(id, names) {
    if (!this.trace || path.dirname(this.trace.file) !== path.join(this.store.folder(id), "traces")) return;
    if (names && !names.includes(path.basename(this.trace.file))) return;
    this.trace = null;
    this.status.session_id = null;
    this.status.message_count = 0;
    this.broadcast("status", this.status);
    this.broadcast("session", {});
  }
  async deleteTraces(id, names) {
    return this.mutate(async () => {
      this.requireOffline();
      await this.character(id);
      const deleted = await this.store.deleteTraces(id, names);
      this.clearDeletedTrace(id, deleted);
      this.broadcast("traces_deleted", { character_id: id, names: deleted });
      return { deleted };
    });
  }
  async shutdown() {
    this.closing = true;
    await this.leave();
    this.broadcast("shutdown", {});
  }
}
