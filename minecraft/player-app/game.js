import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import mineflayer from "mineflayer";
import prismarineBlock from "prismarine-block";
import { BlockKnowledge, placementSeen } from "./block-knowledge.js";
import { normalizeAttributeNames } from "../../observation/player-app/attributes.js";
import { correctChatChecksum } from "../../conversation/player-app/chat-checksum.js";
import prismarineChat from "prismarine-chat";
import { Observations } from "../../observation/observation.js";
import { collectGameDetails } from "../../observation/player-app/game-observation.js";
import { BlockVision } from "../../observation/player-app/block-vision.js";
import { readMinecraftCamera } from "../../observation/player-app/minecraft-camera.js";
import { DEFAULT_CAMERA } from "../../observation/player-app/block-visibility.js";
import { EntityObservations } from "../../observation/player-app/entity-observation.js";
import { PlayerLocator, locatePlayer, playerIsHere } from "../../observation/player-app/player-locator.js";
import { multiplayerOf } from "../../multiplayer/player-app/multiplayer.js";
import { droppedItemInfo } from "../../observation/player-app/dropped-item.js";
import { ActivityObservations } from "../../observation/player-app/activity-observation.js";
import { NearbyObjects } from "../../observation/player-app/nearby-objects.js";
import { observationSettings } from "../../observation/player-app/observation-settings.js";
import { createActionAdapter } from "../../action/player-app/index.js";
import { IdleSurfaceReflex } from "../../action/player-app/idle-surface-reflex.js";
import { MOVEMENT_POLICY, PORTAL_POLICY, SELF_PRESERVATION_POLICY } from "../../action/gameplay-policy.js";
import { breathPlan, carriedDigSeconds, carriedPocket } from "../../action/player-app/breath-escape.js";
import { fallStop } from "../../action/player-app/fall-check.js";
import { foodValues, hungerWarning } from "../../action/player-app/eat-reflex.js";
import { ThreatMonitor, threatAwareness, exposedToMobs, GAME_MODE_THREAT_NOTE, THREAT_SENSING_POLICY, THREAT_MONITOR_POLICY, THREAT_AWARENESS_SOURCE } from "../../observation/threat-monitor.js";
import { DEFAULT_MINECRAFT_VERSION, detectMinecraftVersion } from "../minecraft-versions.js";
import { hasInstalledGameFiles } from "./minecraft-block-models.js";
import { WalkTrails } from "../../observation/player-app/walk-trails.js";
import { recordRegistry, selfRiding } from "../../observation/player-app/entity-traits.js";
import { TeleportWatch } from "../../observation/player-app/teleport-watch.js";
import { PortalWatch } from "../../observation/player-app/portal-watch.js";
import { FireballWatch, dimensionHazards, breathClouds } from "../../observation/player-app/dimension-hazards.js";
import { breathEscapeTarget } from "../../action/player-app/breath-avoid.js";
import { scanPortals } from "../../observation/player-app/portal-scan.js";
import { answerEndCredits } from "./end-credits.js";
import { installEndermanGaze } from "../../action/player-app/enderman-gaze.js";


export const MINECRAFT_VERSION = DEFAULT_MINECRAFT_VERSION;

const JOIN_IDLE_MS = 15_000;
const JOIN_MAX_MS = 45_000;

const JOIN_PROGRESS_CHUNK_LIMIT = 8192;
const joinClock = { now: () => performance.now(), setTimeout, clearTimeout };

function deathNotice(bot, packet) {
  if (packet.playerId !== bot.entity?.id) return null;
  try {
    const message = prismarineChat(bot.registry || MINECRAFT_VERSION).fromNotch(packet.message);
    const json = message.json || message;
    const translation = json.translate || message.translate;
    const raw = translation?.startsWith("death.fell.") ? "fall"
      : translation?.startsWith("death.attack.") ? translation.split(".")[2] : null;
    const cause = raw ? ({ player: "player_attack", mob: "mob_attack", generic: "unknown",
      genericKill: "generic_kill", hotFloor: "hot_floor", inFire: "in_fire", onFire: "on_fire",
      inWall: "in_wall", flyIntoWall: "fly_into_wall", badRespawnPoint: "bad_respawn_point" })[raw] || raw : null;
    return { cause: cause === "unknown" ? null : cause,
      cause_source: cause && cause !== "unknown" ? "server_death_translation" : null,
      notice: message.toString(), notice_source: "server_death_packet",
      translation_key: translation || null };
  } catch { return null; }
}





export function dayPhase(ticks) {
  if (!Number.isFinite(ticks)) return null;
  const t = ((ticks % 24000) + 24000) % 24000;
  return t >= 13188 && t < 22812 ? "night" : t >= 22812 || t < 1000 ? "dawn" : t < 6000 ? "morning" : t < 12000 ? "day" : "dusk";
}
function gameTime(ticks) {
  if (!Number.isFinite(ticks)) return null;
  const minutes = Math.floor((((ticks + 6000) % 24000) / 24000) * 1440);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function hungerLine(bot, counts, foods) {
  const warning = counts && foods ? hungerWarning({ hunger: bot.food, health: bot.health, counts, foods,
    difficulty: bot.game?.difficulty, gameMode: bot.game?.gameMode }) : null;
  return warning ? { hunger_warning: warning } : {};
}

function invitationError(error, port) {
  const failures = error instanceof AggregateError ? error.errors : [error];
  const refused = failures.length > 0 && failures.every(failure => failure?.code === "ECONNREFUSED");
  let message;
  if (refused) {
    message = `Could not connect to Minecraft at localhost:${port}: connection refused. Open the world to LAN and enter the port shown in Minecraft chat. Keep the world open.`;
  } else if (error instanceof AggregateError) {
    const reasons = [...new Set(failures.map(failure =>
      failure?.message || failure?.code || String(failure)).filter(Boolean))];
    message = `Could not connect to Minecraft at localhost:${port}. ${reasons.join("; ") || error.message || "No connection error details were provided."}`;
  } else return error;
  const result = new Error(message, { cause: error });
  if (error.code) result.code = error.code;
  else if (refused) result.code = "ECONNREFUSED";
  return result;
}

export class MinecraftGame extends EventEmitter {
  constructor({ createBot = mineflayer.createBot, detectVersion, clock, camera, dropRules, observationOptions, schematicsDirectory, schematics } = {}) {
    super();
    this.createBot = createBot;

    this.detectVersion = detectVersion || (createBot === mineflayer.createBot ? detectMinecraftVersion : async () => ({ version: MINECRAFT_VERSION, status: "fixture" }));
    this.minecraftVersion = null;
    this.versionSupport = null;
    this.gameFiles = null;
    this.camera = camera;
    this.joinClock = clock ?? joinClock;
    this.bot = null;
    this.alive = false;
    this.lastDeath = null;
    this.lastRespawn = null;
    this.observationSettings = observationSettings(observationOptions || {});
    this.observationState = { inventoryReady: false, chunks: new Set(), dropRules };
    this.observations = new Observations({
      collect: () => this.collectObservation(),
      onChange: (value) => this.emit("observation", value),
      clock,
    });
    this.blockKnowledge = new BlockKnowledge();
    this.knownBlockType = prismarineBlock(MINECRAFT_VERSION);
    this.actionAdapter = createActionAdapter({ getBot: () => this.bot, schematicsDirectory, ...(schematics ? { schematics } : {}),
      getBlockKnowledge: () => this.getBlockKnowledge(),
      prepareBlockKnowledge: options => this.prepareBlockKnowledge(options),
      recordBlockInteraction: (block, { basis, built = false } = {}) => this.blockKnowledge.recordInteraction({ dimension: this.bot?.game?.dimension, block, basis, built }),
      placedBy: position => this.blockKnowledge.placedBy({ dimension: this.bot?.game?.dimension, position }),
      ownBuild: position => this.blockKnowledge.ownBuild({ dimension: this.bot?.game?.dimension, position }),
      getScope: () => ({ session_id: this.observations.sessionId, dimension: this.bot?.game?.dimension }) });
    this.idleSurfaceReflex = new IdleSurfaceReflex({ isAlive: () => this.alive,
      isBusy: () => this.actionAdapter.busy, onChange: state => this.emit("reflex", state) });
    this.threatMonitor = new ThreatMonitor({ onThreat: threat => this.emit("threat", threat) });
    this.walkTrails = new WalkTrails();
    const execute = this.actionAdapter.execute;
    this.actionAdapter.execute = (request, context) => {


      this.idleSurfaceReflex.permit({ allowed: false, reason: "action_in_progress" });
      return execute(request, context);
    };
  }
  get username() {
    return this.bot?.username || "";
  }
  async connect(character, port, { sessionId, signal, nemesisOpponent } = {}) {
    if (this.bot) throw new Error("A companion is already connected.");
    signal?.throwIfAborted();


    this.blockKnowledge = new BlockKnowledge({ now: () => this.observations.clock.now() });
    const username = character.minecraft_username || character.definition.name;
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username))
      throw new Error(
        "Minecraft names must be 3–16 letters, numbers or underscores. Add minecraft_username to this character if its display name is different.",
      );
    if (character.id === "aro-nemesis" && (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(nemesisOpponent?.uuid ?? "")
        || !Number.isSafeInteger(nemesisOpponent.deaths) || nemesisOpponent.deaths < 0))
      throw new Error("Nemesis Aro needs the inviting player's Minecraft identity.");
    let versionSupport;
    try { versionSupport = await this.detectVersion(port); }
    catch (error) { throw invitationError(error, port); }
    signal?.throwIfAborted();


    const version = versionSupport.data_version || versionSupport.version, gameVersion = versionSupport.version;
    this.minecraftVersion = gameVersion;
    this.versionSupport = versionSupport;
    this.gameFiles = this.createBot === mineflayer.createBot ? { version: gameVersion, found: hasInstalledGameFiles(gameVersion) } : null;
    this.knownBlockType = prismarineBlock(version);
    const camera = this.camera || (this.createBot === mineflayer.createBot ? await readMinecraftCamera() : DEFAULT_CAMERA);
    signal?.throwIfAborted();
    const bot = this.createBot({
      host: "localhost",
      port,
      username,
      auth: "offline",
      version,
      respawn: true,
      hideErrors: true,
      plugins: { attribute_names: normalizeAttributeNames, chat_checksum: correctChatChecksum },
    });
    this.bot = bot;
    bot.companionGameVersion = gameVersion;
    if (character.id === "aro-nemesis") bot.nemesis = { opponent: nemesisOpponent.uuid, dead: new WeakSet(),
      localDeaths: nemesisOpponent.deaths, reportedDeaths: nemesisOpponent.deaths, notifiedDeaths: nemesisOpponent.deaths, lastReportAt: 0 };

    installEndermanGaze(bot);
    this.alive = false;
    this.idleSurfaceReflex.attach(bot);
    this.threatMonitor.attach(bot);
    this.walkTrails.attach(bot);
    this.lastDeath = null;
    this.lastRespawn = null;
    const observationState = { inventoryReady: false, chunks: new Set(), vision: null,
      entities: new EntityObservations(() => this.observations.clock.now()),
      activities: new ActivityObservations(() => this.observations.clock.now()),
      nearby: new NearbyObjects(),
      dropRules: this.observationState.dropRules };
    this.observationState = observationState;
    this.observations.stop(false);
    let refreshPending = false, reusePendingCandidates = false, serverWorld = null, pendingDeathNotice = null;
    const refresh = (fromVision = false) => {
      if (refreshPending) { if (fromVision !== true) reusePendingCandidates = false; return; }
      refreshPending = true;
      reusePendingCandidates = fromVision === true;
      queueMicrotask(() => {
        refreshPending = false;
        if (this.bot !== bot) return;


        observationState.reuseCandidates = reusePendingCandidates;
        try { this.observations.refresh(); }
        finally { observationState.reuseCandidates = false; }
      });
    };
    const motionRefresh = () => {
      if (observationState.motionTimer) return;
      observationState.motionTimer = this.observations.clock.setTimeout(() => {
        observationState.motionTimer = null; refresh();
      }, 100);
      observationState.motionTimer?.unref?.();
    };
    let lastSelfMotion = null;
    const vision = new BlockVision({ version, gameVersion, camera, onChange: () => refresh(true),
      now: () => this.observations.clock.now() });
    observationState.vision = vision;

    let readingCamera = false;
    const cameraTimer = !this.camera && this.createBot === mineflayer.createBot ? setInterval(async () => {
      if (readingCamera || this.bot !== bot) return;
      readingCamera = true;
      try {
        const next = await readMinecraftCamera();
        if (this.bot === bot && JSON.stringify(next) !== JSON.stringify(vision.camera)) {
          vision.camera = next; refresh();
        }
      } finally { readingCamera = false; }
    }, 10000) : null;
    cameraTimer?.unref();
    observationState.cameraTimer = cameraTimer;

    bot.on("setWindowItems:0", () => { observationState.inventoryReady = true; refresh(); });
    for (const event of ["setSlot:0", "heldItemChanged", "breath", "game"])
      bot.on(event, refresh);
    for (const event of ["entitySpawn", "playerJoined", "playerLeft"])
      bot.on(event, refresh);
    for (const event of ["entityMoved", "entityUpdate"]) bot.on(event, motionRefresh);
    const selfMotion = () => {
      const key = JSON.stringify([bot.entity?.position, bot.entity?.yaw, bot.entity?.pitch, bot.entity?.velocity,
        bot.entity?.onGround, bot.entity?.isInWater, bot.entity?.isInLava,
        bot.entity?.isCollidedHorizontally, bot.entity?.isCollidedVertically]);
      if (key === lastSelfMotion) return;
      lastSelfMotion = key; motionRefresh();
    };
    bot.on("move", selfMotion);
    bot.on("physicsTick", selfMotion);

    const teleports = new TeleportWatch(() => this.observations.clock.now());


    const portals = new PortalWatch(() => this.observations.clock.now(), { onUse: use => {
      if (this.bot !== bot) return;
      observationState.activities.addEvent({ type: "player_used_portal", player: use.player, portal: use.portal,
        portal_cell: use.portal_cell, likely_dimension: use.likely_dimension, known_by: use.known_by });
      refresh();
      this.emit("portal_use", use);
    } });
    bot.companionPortals = portals;
    observationState.activities.onEvent = value => {
      if (value.type === "player_death") portals.died(value.player);
      else if (value.type === "advancement") portals.advancement(bot, value.player, value.advancement_id);
    };
    bot.on("physicsTick", () => portals.sample(bot));

    const fireballs = new FireballWatch(() => this.observations.clock.now());
    bot.companionFireballs = fireballs;
    bot.on("physicsTick", () => fireballs.sample(bot));

    bot.companionEffectStarts = new Map();
    bot.on("entityEffect", (entity, effect) => { if (entity === bot.entity && Number.isInteger(effect?.id)) bot.companionEffectStarts.set(effect.id, Date.now()); });
    bot.on("entityEffectEnd", (entity, effect) => { if (entity === bot.entity) bot.companionEffectStarts.delete(effect?.id); });
    bot.on("entityDead", entity => { if (entity?.type === "player") portals.died(entity.username); });
    bot.on("entityGone", entity => {
      if (entity?.name === "ender_pearl") teleports.pearlGone(entity.position);
      portals.gone(bot, entity);
      observationState.entities.forget(entity.id); observationState.activities.forget(entity.id); refresh();
    });
    bot.on("physicsTick", () => teleports.sample(bot.entity?.position, bot.game?.dimension));
    bot.on("forcedMove", () => {
      if (this.bot !== bot) return;
      const pearls = Object.values(bot.entities || {}).filter(entity => entity?.name === "ender_pearl").map(entity => entity.position);
      const event = teleports.forced(bot.entity?.position, bot.game?.dimension, { alive: this.alive, pearls });
      if (!event) return;
      observationState.activities.addEvent(event);
      refresh();
    });
    bot.on("entityEquip", refresh);
    bot.on("entitySwingArm", entity => observationState.activities.inferred.swing(entity));


    bot.once("login", () => {
      for (const [method, cellOf] of [["dig", block => block?.position], ["activateBlock", block => block?.position],
        ["_genericPlace", (reference, face) => reference?.position && face ? reference.position.plus(face) : null]]) {
        const original = bot[method];
        if (typeof original !== "function") continue;
        bot[method] = function (...args) { observationState.activities.inferred.own(cellOf(...args)); return original.apply(this, args); };
      }
      for (const method of ["toss", "tossStack"]) {
        const original = bot[method];
        if (typeof original !== "function") continue;
        bot[method] = function (...args) { observationState.activities.inferred.ownDrop(); return original.apply(this, args); };
      }
    });
    bot.on("entityDead", entity => observationState.activities.inferred.death(entity));
    bot.on("message", (message, position) => {
      observationState.activities.message(bot, message, position); refresh();
    });

    for (const [packetName, collect] of [
      ["registry_data", packet => { observationState.activities.registry(packet); recordRegistry(bot, packet); }],
      ["block_break_animation", packet => observationState.activities.breakProgress(bot, packet)],
      ["damage_event", packet => observationState.activities.damage(bot, packet)],
      ["spawn_entity", packet => {
        observationState.activities.spawn(bot, packet);
        if (observationState.itemSightReady) observationState.activities.inferred.item(bot, packet);
      }],
    ]) bot._client?.on(packetName, packet => {
      queueMicrotask(() => {
        if (this.bot !== bot) return;
        collect(packet); refresh();
      });
    });
    bot.on("playerCollect", (actor, item) => {
      const dropped = droppedItemInfo(item);
      queueMicrotask(() => {
        if (this.bot !== bot) return;
        const visible = this.collectObservation().visible_entities?.find(entity => entity.entity_id === actor.id);
        if (visible?.kind === "player" && dropped?.name)
          observationState.activities.impulse(visible, "collecting", { kind: "item", type: dropped.name });
        refresh();
      });
    });
    bot.on("blockUpdate", (previous, block) => {
      if (previous && block && previous.stateId === block.stateId) return;
      const placed = placementSeen(bot, previous, block);
      if (placed) this.blockKnowledge.recordPlacement({ dimension: bot.game?.dimension, position: block.position, ...placed });
      observationState.activities.inferred.block(bot,previous,block,this.observations.value);
      observationState.nearby.invalidate(block?.position);
      vision.block(block); refresh();
    });
    for (const event of ["entityEffect", "entityEffectEnd", "entityCrouch", "entityUncrouch", "entityAttributes"])
      bot.on(event, entity => { if (entity === bot.entity) refresh(); });
    bot._client?.on("map_chunk", packet => {
      const key = `${packet.x},${packet.z}`;
      observationState.chunks.add(key);
      queueMicrotask(() => {
        if (this.bot !== bot) return;
        observationState.nearby.invalidate({ x: packet.x * 16 + 8, y: bot.entity?.position?.y ?? 0, z: packet.z * 16 + 8 });
        vision.chunk(key, bot.world?.getColumnAt?.({ x: packet.x * 16, y: 0, z: packet.z * 16 }));
        refresh();
      });
    });
    bot._client?.on("unload_chunk", packet => {
      observationState.chunks.delete(`${packet.chunkX},${packet.chunkZ}`);
      vision.unload(`${packet.chunkX},${packet.chunkZ}`);
      observationState.nearby.invalidate({ x: packet.chunkX * 16 + 8, y: bot.entity?.position?.y ?? 0, z: packet.chunkZ * 16 + 8 });
      refresh();
    });
    bot._client?.on("login", packet => { serverWorld = packet.worldState; });
    bot._client?.on("death_combat_event", packet => {
      if (this.bot !== bot) return;
      const notice = deathNotice(bot, packet);
      if (!notice) return;
      if (!this.alive && this.lastDeath) {
        Object.assign(this.lastDeath, notice);
        refresh();
      } else pendingDeathNotice = { at: this.observations.clock.now(), notice };
    });
    bot._client?.on("respawn", packet => {
      pendingDeathNotice = null;
      observationState.entities.clear();
      observationState.activities.resetSight();
      observationState.itemSightReady = false;
      observationState.nearby.reset();
      const next = packet.worldState;
      if (!next || !serverWorld || next.name !== serverWorld.name || next.dimension !== serverWorld.dimension) {
        observationState.chunks.clear();
        vision.reset();
      }
      serverWorld = next;
      observationState.inventoryReady = false;
      refresh();
    });
    bot._client?.on("entity_metadata", packet => { if (packet.entityId === bot.entity?.id) refresh(); });
    bot._client?.on("difficulty", packet => {


      queueMicrotask(() => {
        if (this.bot !== bot) return;
        const names = ["peaceful", "easy", "normal", "hard"];
        bot.game.difficulty = typeof packet.difficulty === "number" ? names[packet.difficulty]
          : names.includes(packet.difficulty) ? packet.difficulty : undefined;
        refresh();
      });
    });
    bot._client?.on("entity_velocity", packet => { if (packet.entityId === bot.entity?.id) motionRefresh(); });





    const locator = new PlayerLocator(() => this.observations.clock.now());
    bot.companionLocator = locator;
    let locatorWorld = null;
    bot._client?.on("tracked_waypoint", packet => {
      if (this.bot !== bot) return;
      if (locator.receive(packet, bot.entity?.position)) motionRefresh();
    });
    bot._client?.on("login", packet => { locatorWorld = packet.worldState?.name ?? null; });
    bot._client?.on("respawn", packet => {
      const next = packet.worldState?.name ?? null;
      portals.selfMoved(); locator.selfMoved();
      if (next !== locatorWorld) locator.clear();
      locatorWorld = next;
    });
    bot.on("death", () => locator.selfMoved());




    const fallen = new Set();
    bot.on("entityDead", entity => {
      if (entity?.type !== "player" || entity === bot.entity || entity.id == null) return;
      fallen.add(entity.id);
      const uuid = bot.players?.[entity.username]?.uuid?.toLowerCase();
      if (!bot.nemesis || uuid !== bot.nemesis.opponent || bot.nemesis.dead.has(entity)) return;
      bot.nemesis.dead.add(entity);
      bot.nemesis.localDeaths++;
      this.notifyNemesisDeath(bot);
    });
    bot.on("entityGone", entity => {
      const name = entity?.type === "player" && entity !== bot.entity ? entity.username : null, uuid = name ? bot.players?.[name]?.uuid : null;
      const died = fallen.delete(entity?.id);
      if (!uuid) return;
      if (died || portals.useFor(name, { pending: true })?.pending) locator.forgetSeen(uuid);
      else locator.sawLeave(uuid, entity.position, bot.game?.dimension);
    });
    bot.on("playerLeft", player => { if (player?.uuid) locator.forget(player.uuid); portals.left(player?.username); });


    answerEndCredits(bot);
    let spawned = false,
      disconnected = false;
    const disconnect = (reason, error) => {
      if (!spawned || disconnected) return;
      disconnected = true;
      this.emit("disconnected", reason, error);
    };
    bot.on("kicked", reason => {
      if (!spawned || disconnected || this.bot !== bot) return;
      let text;
      try { text = prismarineChat(bot.registry).fromNotch(reason).toString(); }
      catch { text = typeof reason === "string" ? reason : JSON.stringify(reason); }
      const error = new Error("Minecraft disconnected the companion: " + text);
      error.code = "MINECRAFT_KICKED";
      disconnect(text, error);
    });
    bot.on("error", (error) => {
      if (!spawned || disconnected || this.bot !== bot) return;

      if (["ECONNRESET", "EPIPE"].includes(error.code))
        disconnect("Minecraft connection closed.", error);
      else this.emit("fault", error);
    });
    const clearConnection = () => {
      if (this.bot !== bot) return false;
      this.bot = null;
      this.walkTrails.detach();
      observationState.chunks.clear();
      observationState.inventoryReady = false;
      observationState.entities.clear();
      observationState.activities.clear();
      clearInterval(cameraTimer);
      if (observationState.motionTimer) {
        this.observations.clock.clearTimeout(observationState.motionTimer);
        observationState.motionTimer = null;
      }
      void vision.close();
      this.observations.stop();
      return true;
    };
    bot.on("end", (reason) => {
      if (clearConnection()) disconnect(String(reason || "Connection closed."));
    });
    bot.on("death", () => {
      portals.selfMoved();
      if (!spawned || disconnected || this.bot !== bot || !this.alive) return;
      this.alive = false;
      teleports.died();


      const notice = pendingDeathNotice && this.observations.clock.now() - pendingDeathNotice.at <= 5000
        ? pendingDeathNotice.notice : null;
      pendingDeathNotice = null;
      this.lastDeath = { ...this.eventSnapshot(), cause: null, ...notice };
      this.observations.refresh();
      this.emit("death", structuredClone(this.lastDeath));
    });
    const onSpawn = () => {
      if (disconnected || this.bot !== bot) return;
      const returnedAfterDeath = spawned && !this.alive && this.lastDeath;
      this.alive = true;

      if (returnedAfterDeath) this.lastRespawn = this.eventSnapshot();
      if (this.observations.active) this.observations.refresh();
      else this.observations.start(sessionId);
      if (returnedAfterDeath) this.emit("respawn", structuredClone(this.lastRespawn));
    };
    bot.on("health", () => {
      if (this.bot === bot) this.observations.refresh();
    });
    await new Promise((resolve, reject) => {
      const clock = this.joinClock;
      const startedAt = clock.now(), expiresAt = startedAt + JOIN_MAX_MS;
      const client = bot._client;
      const seenChunks = new Set();
      let lastProgressAt = startedAt, loggedIn = false, positioned = false, timeout, settled = false;
      const deadline = () => Math.min(lastProgressAt + JOIN_IDLE_MS, expiresAt);
      const checkDeadline = () => {
        const endsAt = deadline(), remaining = endsAt - clock.now();
        if (remaining > 0) { timeout = clock.setTimeout(checkDeadline, remaining); return; }
        const reason = endsAt === expiresAt ? "within 45 seconds"
          : seenChunks.size ? "after 15 seconds without new terrain" : "within 15 seconds";
        fail(new Error(`Could not join Minecraft ${version} at localhost:${port} ${reason}. Check the port shown after opening the world to LAN and keep the world open.`));
      };
      const trackProgress = (packet, meta) => {
        if (meta?.state !== "play") return;
        if (meta.name === "login" && Number.isInteger(packet?.entityId)) loggedIn = true;
        if (!loggedIn) return;
        if (meta.name === "position" && [packet?.x, packet?.y, packet?.z].every(Number.isFinite)) positioned = true;
        if (!positioned || meta.name !== "map_chunk" || !Number.isInteger(packet?.x) || !Number.isInteger(packet?.z)
          || seenChunks.size >= JOIN_PROGRESS_CHUNK_LIMIT) return;


        const key = `${packet.x},${packet.z}`, now = clock.now();
        if (seenChunks.has(key) || now >= deadline()) return;
        seenChunks.add(key);
        lastProgressAt = now;
      };
      const cleanup = () => {
        clock.clearTimeout(timeout);
        client?.off("packet", trackProgress);
        signal?.removeEventListener("abort", abort);
        bot.off("spawn", spawn);
        bot.off("error", fail);
        bot.off("kicked", kick);
        bot.off("end", end);
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        clearConnection();
        bot.quit();
        reject(invitationError(error, port));
      };
      const spawn = () => {
        if (clock.now() >= deadline()) { checkDeadline(); return; }
        onSpawn();
        if (settled) return;
        settled = true;
        cleanup();
        spawned = true;
        bot.on("spawn", onSpawn);
        resolve();
      };
      const abort = () => fail(signal.reason);
      const kick = (reason) =>
        fail(
          new Error(
            `Minecraft rejected the invitation: ${typeof reason === "string" ? reason : JSON.stringify(reason)}`,
          ),
        );
      const end = (reason) =>
        fail(
          new Error(
            `Minecraft connection closed before entering the world: ${reason || "Unknown reason"}.`,
          ),
        );
      bot.once("spawn", spawn);
      bot.once("error", fail);
      bot.once("kicked", kick);
      bot.once("end", end);
      client?.on("packet", trackProgress);
      timeout = clock.setTimeout(checkDeadline, JOIN_IDLE_MS);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
  onChat(handler) {
    if (!this.bot) throw new Error("Minecraft is not connected.");
    const bot = this.bot;


    const receive = (speaker, text, translation) => {
      if (translation !== "chat.type.admin") handler(speaker, text);
    };
    bot.on("chat", receive);
    return () => bot.off("chat", receive);
  }









  receiveHostPlayers(report) {
    const bot = this.bot, state = bot?.nemesis;
    if (state && Number.isSafeInteger(report?.at) && report.at > state.lastReportAt && Array.isArray(report.players)) {
      const opponent = report.players.find(player => player.uuid === state.opponent);
      if (Number.isSafeInteger(opponent?.deaths) && opponent.deaths >= state.reportedDeaths) {
        state.lastReportAt = report.at;
        state.reportedDeaths = opponent.deaths;
        this.notifyNemesisDeath(bot);
      }
    }
    return bot?.companionLocator?.receiveHost(report) ?? 0;
  }


  receiveWorldRoles(roles) { return multiplayerOf(this).receiveWorldRoles(roles); }
  chatAttention(clock) { return multiplayerOf(this).attention(clock); }

  nemesisPlayer(bot) {
    return Object.values(bot.players || {}).find(player => player.uuid?.toLowerCase() === bot.nemesis.opponent);
  }

  notifyNemesisDeath(bot) {
    const state = bot.nemesis, count = Math.max(state.localDeaths, state.reportedDeaths);
    if (count <= state.notifiedDeaths) return;
    state.notifiedDeaths = count;
    const player = this.nemesisPlayer(bot);
    this.emit("nemesis_opponent_death", { player: player?.username ?? null, entity_id: player?.entity?.id ?? null });
  }




  chatIdentity(speaker) {
    const bot = this.bot, uuid = bot?.players?.[speaker]?.uuid, here = bot?.game?.dimension || null;
    const where = speaker === bot?.username ? null : locatePlayer(bot, speaker);
    const dimension = speaker === bot?.username || playerIsHere(where) ? here
      : where?.other_dimension ?? bot?.companionPortals?.useFor(speaker)?.likely_dimension ?? null;
    return { ...(uuid ? { player_id: "uuid:" + uuid, identity: "uuid" } : {}), dimension };
  }
  eventSnapshot() {
    const observation = this.collectObservation();
    return {
      at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      position: observation.self.position,
      dimension: observation.world.dimension,
    };
  }
  observe() {
    return this.observations.active
      ? this.observations.snapshot()
      : this.collectObservation();
  }
  configureBlockKnowledge({ worldId, restored, onChange } = {}) {
    this.blockKnowledge = new BlockKnowledge({ worldId, restored, onChange, now: () => this.observations.clock.now() });
    this.refreshObservation();
  }
  exportBlockKnowledge() { return this.blockKnowledge.export(); }
  getBlockKnowledge() {

    this.refreshObservation();
    return this.blockKnowledge.snapshot(this.bot?.game?.dimension);
  }
  async prepareBlockKnowledge(options = {}) {
    await this.prepareObservation(options);
    options.signal?.throwIfAborted();
    return this.getBlockKnowledge();
  }
  recordVisibleBlocks(details) {
    const blocks = [];
    for (const group of details.visible_blocks || []) {
      for (const hit of [...(group.nearby || []), ...(group.distant || []).map(part => part.representative)]) {
        if (!hit?.position) continue;
        const block = Number.isInteger(hit.state_id) ? this.knownBlockType.fromStateId(hit.state_id, 0) : null;
        blocks.push({ position: hit.position, name: group.name, state_id: hit.state_id,
          ...(block ? { properties: block.getProperties() } : {}) });
      }
    }
    if (details.block_view?.target) blocks.push(details.block_view.target);
    this.blockKnowledge.ingest({ dimension: this.bot?.game?.dimension, blocks });
  }


  sleepStatus() {
    const bot = this.bot;
    if (!bot) return null;
    return { notice: this.observationState.activities?.sleepStatus ?? null, self_asleep: !!bot.isSleeping,
      time_of_day: bot.time?.timeOfDay ?? null, thundering: !!bot.isRaining && Number(bot.thunderState) > 0 };
  }
  configureReflexes(policy) { return { idle_surface: this.idleSurfaceReflex.configure(policy) }; }
  setReflexPermission(permission) { return { idle_surface: this.idleSurfaceReflex.permit(permission) }; }
  reflexSnapshot() { return { idle_surface: this.idleSurfaceReflex.snapshot() }; }
  refreshObservation() {
    if (!this.observations.active) return this.observe();



    const reuse = this.observationState.reuseCandidates;
    this.observationState.reuseCandidates = false;
    try { this.observations.refresh(true); }
    finally { this.observationState.reuseCandidates = reuse; }
    return this.observations.snapshot();
  }
  async prepareObservation({ signal, timeout_ms = 750, shouldStop = () => false, onSnapshot } = {}) {
    signal?.throwIfAborted();
    const started = performance.now();


    const budget = Number.isFinite(timeout_ms) ? Math.max(0, Math.min(5000, timeout_ms)) : 750;
    const bot = this.bot, state = this.observationState, vision = state.vision;
    const session = this.observations.sessionId, dimension = bot?.game?.dimension;
    const currentScope = () => this.bot === bot && this.observationState === state &&
      this.observations.sessionId === session && this.bot?.game?.dimension === dimension;
    return new Promise((resolve, reject) => {
      let finished = false, checking = false, timer, stopTimer, unsubscribe;
      const cleanup = () => {
        clearTimeout(timer); clearInterval(stopTimer);
        this.off("observation", changed);
        bot?.off?.("end", changed); bot?.off?.("kicked", changed);
        signal?.removeEventListener("abort", aborted);
        unsubscribe?.();
      };
      const fail = error => {
        if (finished) return;
        finished = true; cleanup(); reject(error);
      };
      const aborted = () => {
        try { signal.throwIfAborted(); } catch (error) { fail(error); }
      };
      const finish = (observation, status, reason) => {
        if (finished) return;
        signal?.throwIfAborted();
        finished = true; cleanup();


        try {
          onSnapshot?.(observation);
          resolve({ observation, status, reason, waited_ms: Math.round(performance.now() - started) });
        } catch (error) { reject(error); }
      };
      const probe = (deadline = false) => {
        if (finished || checking) return;
        checking = true;
        try {
          signal?.throwIfAborted();



          const observation = this.refreshObservation();
          if (shouldStop()) finish(observation, "skipped", "decision_no_longer_idle");
          else if (!currentScope()) finish(observation, "skipped", "scope_changed");
          else if (!observation.connected || !this.observations.active)
            finish(observation, "unavailable", "disconnected");
          else if (!vision || vision.closed) finish(observation, "unavailable", "visibility_unavailable");
          else if (vision.failed || vision.latest?.error) finish(observation, "unavailable", "visibility_worker_failed");
          else if (Array.isArray(observation.visible_blocks)) finish(observation, "ready", "current_view_ready");
          else if (deadline) finish(observation, "timeout", "current_view_not_ready_within_budget");
        } catch (error) { fail(error); }
        finally { checking = false; }
      };
      function changed() { probe(); }
      this.on("observation", changed);
      bot?.on?.("end", changed); bot?.on?.("kicked", changed);
      unsubscribe = vision?.subscribe?.(changed);
      signal?.addEventListener("abort", aborted, { once: true });



      stopTimer = setInterval(() => {
        try {
          if (shouldStop() || !currentScope() || vision?.closed || vision?.failed) probe();
        } catch (error) { fail(error); }
      }, 25);
      timer = setTimeout(() => probe(true), budget);
      probe(budget === 0);
    });
  }
  setObservationSettings(value) {
    this.observationSettings = observationSettings(value);
    this.observations.refresh();
  }
  consumeObservation(collector, model) {
    if (collector?.meta?.session_id !== this.observations.sessionId) return;
    this.observationState.activities?.consume(collector, model);
    this.observations.refresh();
  }
  get isNemesis() { return Boolean(this.bot?.nemesis); }

  collectObservation() {
    const bot = this.bot;
    if (!bot) { this.blockKnowledge.ingest({ dimension: null }); return { connected: false }; }
    const position = bot.entity?.position;
    const details = collectGameDetails(bot, this.observationState);
    this.recordVisibleBlocks(details);
    const threats = threatAwareness(bot, { dead: this.threatMonitor.dead });
    if (details.block_view?.camera) this.observationState.itemSightReady = true;
    const activities = this.observationState.activities?.collect(bot, details) || {};
    const { shelter = null, ...nearby } = this.observationState.nearby?.collect(bot) || {};
    return {
      connected: true,
      ...(bot.nemesis ? { nemesis: { opponent: this.nemesisPlayer(bot)?.username ?? null } } : {}),
      self: {
        username: bot.username,
        is_alive: this.alive,
        last_death: structuredClone(this.lastDeath),
        last_respawn: structuredClone(this.lastRespawn),
        position: position
          ? {
              x: +position.x.toFixed(2),
              y: +position.y.toFixed(2),
              z: +position.z.toFixed(2),
            }
          : null,
        ...(bot.vehicle ? { riding: selfRiding(bot) } : {}),
        health_points: bot.health ?? null,
        hunger_bar: { filled: bot.food ?? null, capacity: 20 },
        ...details.self,
        ...hungerLine(bot, details.self?.inventory?.counts, this.foodValues()?.foods),
      },
      world: {
        dimension: bot.game?.dimension ?? null,
        difficulty: ["peaceful", "easy", "normal", "hard"].includes(bot.game?.difficulty) ? bot.game.difficulty : null,
        time_of_day: gameTime(bot.time?.timeOfDay),
        time_of_day_format: "HH:mm; hours:minutes; 24-hour Minecraft game clock",
        day: Number.isFinite(bot.time?.day) ? bot.time.day : null,
        day_phase: dayPhase(bot.time?.timeOfDay),
        ...details.world,
      },
      block_view: details.block_view,
      visible_blocks: details.visible_blocks,
      ...(details.last_confirmed_view ? { last_confirmed_view: details.last_confirmed_view } : {}),
      nearby_objects: nearby.objects ? nearby : null,
      shelter,
      entity_view: details.entity_view,
      visible_entities: details.visible_entities,
      nearby_threats: threats.slice(0, THREAT_MONITOR_POLICY.observation_limit),
      threat_awareness: {
        source: THREAT_AWARENESS_SOURCE,
        units: "blocks", position_anchor: "entity feet", policy: THREAT_SENSING_POLICY,
        total: threats.length, omitted: Math.max(0, threats.length - THREAT_MONITOR_POLICY.observation_limit),

        ...(exposedToMobs(bot) ? {} : { your_game_mode: bot.game.gameMode, mobs_can_hurt_you: false,
          ...(threats.length ? { game_mode_note: GAME_MODE_THREAT_NOTE[bot.game.gameMode] } : {}) }),
      },

      ...(dimensionHazards(bot, bot.companionFireballs) ? { dimension_hazards: dimensionHazards(bot, bot.companionFireballs) } : {}),
      player_visibility: details.player_visibility,
      entity_candidates: details.entity_candidates,
      ...activities,
      observation_settings: { ...this.observationSettings },
      other_online_player_names: Object.keys(bot.players || {}).filter(
        (name) => name !== bot.username,
      ),
    };
  }


  nearbyPortals() {
    const bot = this.bot, now = this.observations.clock.now();
    if (!bot?.entity?.position || now - (this.portalScanAt ?? -Infinity) < PORTAL_POLICY.scan_interval_ms) return null;
    this.portalScanAt = now;
    return scanPortals(bot);
  }

  loadedBlockName(position) {
    const bot = this.bot;
    if (!bot?.world?.getColumnAt || typeof bot.blockAt !== "function"
      || !this.observationState.chunks?.has(`${Math.floor(position.x / 16)},${Math.floor(position.z / 16)}`)) return null;
    const cell = new Vec3(position.x, position.y, position.z);
    return bot.world.getColumnAt(cell) ? bot.blockAt(cell, false)?.name ?? null : null;
  }





  plannedFall(remembered = null) {
    const bot = this.bot, next = bot?.pathfinder?.kindredNext, feet = bot?.entity?.position;
    const plan = next?.fall ? { next: { x: next.x, y: next.y, z: next.z }, fall: { ...next.fall }, from: "route" }
      : remembered ? { next: remembered.next, fall: remembered.fall, from: "remembered" } : null;
    if (!plan || !feet || typeof bot.blockAt !== "function") return null;
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false), x = Math.floor(plan.next.x), z = Math.floor(plan.next.z);
    const outside = (value, cell) => Math.max(0, cell - value, value - (cell + 1));
    return { ...plan, stop: fallStop(at, feet),
      column_stop: fallStop(at, { x: x + 0.5, y: feet.y, z: z + 0.5 }), off_column: +Math.hypot(outside(feet.x, x), outside(feet.z, z)).toFixed(2) };
  }


  breathEscape() {
    const bot = this.bot, feet = bot?.entity?.position;
    if (!feet || typeof bot.blockAt !== "function") return null;
    return breathEscapeTarget(position => bot.blockAt(new Vec3(position.x, position.y, position.z)), feet, breathClouds(bot, feet));
  }


  hazardEscapeTarget(radius = SELF_PRESERVATION_POLICY.lava_escape_search_blocks) {
    const bot = this.bot, feet = bot?.entity?.position;
    if (!feet || typeof bot.blockAt !== "function") return null;
    const harmful = new Set([...MOVEMENT_POLICY.harmful_blocks, ...MOVEMENT_POLICY.conditional_harmful_blocks]);
    const open = block => block && block.boundingBox === "empty" && !harmful.has(block.name) && !/lava/.test(block.name);
    const lavaAt = cell => /lava/.test(bot.blockAt(cell)?.name || "");


    const water = this.nearestWater();
    const origin = feet.floored();
    let best = null;
    for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (const dy of [0, 1, -1]) {
      const cell = origin.offset(dx, dy, dz), below = bot.blockAt(cell.offset(0, -1, 0)), block = bot.blockAt(cell);
      if (!open(block) || !open(bot.blockAt(cell.offset(0, 1, 0)))) continue;
      if (!below || below.boundingBox !== "block" || harmful.has(below.name)) continue;


      const besideLava = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => lavaAt(cell.offset(x, 0, z)));
      const distance = Math.hypot(cell.x + 0.5 - feet.x, cell.z + 0.5 - feet.z) + Math.abs(dy) * 0.5
        + (besideLava ? 1.5 : 0) - (/water/.test(block.name) ? 3 : 0)
        + (water ? 0.5 * Math.hypot(cell.x + 0.5 - water.x, cell.z + 0.5 - water.z) : 0);
      if (!best || distance < best.distance) best = { distance, position: { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 } };
    }
    return best?.position ?? null;
  }




  nearestWater(radius = SELF_PRESERVATION_POLICY.water_search_blocks) {
    const bot = this.bot, feet = bot?.entity?.position, water = bot?.registry?.blocksByName?.water;
    if (!feet || !water || typeof bot.world?.getBlockStateId !== "function" || typeof bot.blockAt !== "function") return null;
    const origin = feet.floored(), cell = origin.clone();
    let best = null;
    for (let dx = -radius; dx <= radius; dx++) for (let dy = -radius; dy <= radius; dy++) for (let dz = -radius; dz <= radius; dz++) {
      if (dx * dx + dy * dy + dz * dz > radius * radius) continue;
      cell.set(origin.x + dx, origin.y + dy, origin.z + dz);
      const state = bot.world.getBlockStateId(cell);
      if (!(state >= water.minStateId && state <= water.maxStateId)) continue;
      const distance = cell.distanceTo(feet);
      if (best && distance >= best.distance) continue;
      if (bot.blockAt(cell.offset(0, 1, 0))?.boundingBox !== "empty") continue;
      best = { distance, position: { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 } };
    }
    return best?.position ?? null;
  }

  touchingLava() {
    const bot = this.bot, feet = bot?.entity?.position;
    if (!feet || typeof bot.blockAt !== "function") return false;
    const cell = feet.floored();
    return [0, 1, -1].some(dy => /lava/.test(bot.blockAt(cell.offset(0, dy, 0))?.name || ""));
  }




  breathEscapePlan({ exclude = [] } = {}) {
    const bot = this.bot, feet = bot?.entity?.position;
    if (!feet || typeof bot.blockAt !== "function") return null;
    const blockAt = cell => bot.blockAt(feet.floored().set(cell.x, cell.y, cell.z));
    return breathPlan(blockAt, feet, { onGround: bot.entity.onGround === true, digSeconds: carriedDigSeconds(bot), pocket: carriedPocket(bot), exclude });
  }

  waterBucketSupport() {
    const bot = this.bot, feet = bot?.entity?.position;
    if (!feet || typeof bot.blockAt !== "function") return null;
    const cell = feet.floored(), below = bot.blockAt(cell.offset(0, -1, 0)), here = bot.blockAt(cell);
    if (below?.boundingBox !== "block" || !here || here.boundingBox !== "empty" || /water|lava/.test(here.name)) return null;
    return { x: below.position.x, y: below.position.y, z: below.position.z };
  }


  foodValues() {
    const bot = this.bot;
    if (!bot?.registry) return null;
    if (this.foodTable?.registry !== bot.registry) this.foodTable = { registry: bot.registry, foods: foodValues(bot.registry) };
    return { foods: this.foodTable.foods, saturation: Number.isFinite(bot.foodSaturation) ? bot.foodSaturation : null };
  }
  speak(text, { signal, timeout_ms = 10000 } = {}) {
    if (!this.bot) throw new Error("Minecraft disconnected before speaking.");
    signal?.throwIfAborted();
    const bot = this.bot;
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = error => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        bot.off("chat", received); bot.off("end", ended); bot.off("kicked", kicked);
        signal?.removeEventListener("abort", aborted);
        if (error) reject(error); else resolve({ confirmed: true });
      };
      const received = (speaker, message) => {
        if (speaker === bot.username && message === text) finish();
      };
      const ended = () => finish(new Error("Minecraft disconnected before confirming the chat message."));
      const kicked = () => finish(new Error("Minecraft rejected the chat message before confirming it."));
      const aborted = () => finish(signal.reason);
      const timer = setTimeout(() => finish(new Error("Minecraft did not confirm the chat message within " + timeout_ms / 1000 + " seconds.")), timeout_ms);
      bot.on("chat", received); bot.once("end", ended); bot.once("kicked", kicked);
      signal?.addEventListener("abort", aborted, { once: true });
      try { bot.chat(text); } catch (error) { finish(error); }
    });
  }

  walkTrail(walker = null) { return this.walkTrails.trail(walker); }
  async leave() {
    this.walkTrails.detach();
    this.idleSurfaceReflex.detach();
    await this.actionAdapter.release();
    this.observations.stop();
    clearInterval(this.observationState.cameraTimer);
    if (this.observationState.motionTimer) this.observations.clock.clearTimeout(this.observationState.motionTimer);
    this.observationState.chunks.clear();
    this.observationState.inventoryReady = false;
    this.observationState.entities?.clear();
    this.observationState.activities?.clear();
    await this.observationState.vision?.close();
    const bot = this.bot;
    if (!bot) return;
    this.bot = null;
    await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        bot.end();
        resolve();
      }, 2000);
      bot.once("end", () => {
        clearTimeout(timeout);
        resolve();
      });
      bot.quit("Leaving the world.");
    });
  }
}
