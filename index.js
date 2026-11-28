#!/usr/bin/env node

/**
 * AiPC - AI Powered Character for Minecraft
 * Unified Autonomous Minecraft AI Companion with YouTube/Spotify styled Web UI
 */

import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mineflayer from "mineflayer";
import { PermissionGuard } from "./src/permission-guard.js";
import { SchematicManager } from "./src/schematic-manager.js";
import { AIProvider } from "./src/ai-provider.js";
import { Perception } from "./src/perception.js";
import { ActionExecutor } from "./src/action-executor.js";
import { IdleAgent } from "./src/idle-agent.js";
import { MemoryBank } from "./src/memory-bank.js";
import { WebServer } from "./src/web-server.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, "config.json");

// Helper: parse CLI arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        options[key] = next;
        i++;
      } else {
        options[key] = true;
      }
    }
  }
  return options;
}

function loadConfig() {
  const examplePath = path.join(__dirname, "config.example.json");
  try {
    if (fsSync.existsSync(CONFIG_PATH)) {
      return JSON.parse(fsSync.readFileSync(CONFIG_PATH, "utf8"));
    }
    if (fsSync.existsSync(examplePath)) {
      console.log("[Config] config.json not found — using config.example.json defaults. Save settings in the Web UI to create config.json.");
      return JSON.parse(fsSync.readFileSync(examplePath, "utf8"));
    }
  } catch (err) {
    console.warn(`[Config] Failed to read config: ${err.message}`);
  }
  return {};
}

class AiPCController {
  constructor(cliArgs = {}) {
    this.cliArgs = cliArgs;
    this.config = loadConfig();
    this.memoryBank = new MemoryBank();
    this.schematicManager = new SchematicManager();

    this.bot = null;
    this.perception = null;
    this.actionExecutor = null;
    this.idleAgent = null;
    this.permissionGuard = null;
    this.aiProvider = null;

    this.chatHistory = [];
    this.isRunning = false;
    this.isConnected = false;
    this.webServer = null;
    this.statusTicker = null;

    this.initSubsystems();
  }

  initSubsystems() {
    const allowed = this.config.bot?.allowed_players || [];
    this.permissionGuard = new PermissionGuard({ allowed_players: allowed });

    const aiCfg = this.config.ai || {};
    this.aiProvider = new AIProvider({
      provider: aiCfg.provider || "gemini",
      model: aiCfg.model,
      api_key: aiCfg.api_key,
      base_url: aiCfg.base_url,
      temperature: aiCfg.temperature,
      max_tokens: aiCfg.max_tokens,
    });
  }

  updateConfig(newConfig) {
    this.config = newConfig;
    this.initSubsystems();
    if (this.idleAgent && this.config.bot?.idle_mode) {
      this.idleAgent.setMode(this.config.bot.idle_mode);
    }
  }

  getStatus() {
    let position = { x: 0, y: 0, z: 0 };
    let health = 0;
    let food = 0;
    let dimension = "overworld";
    let inventory = [];

    if (this.bot && this.bot.entity) {
      position = (this.bot.vehicle && this.bot.vehicle.position)
        ? this.bot.vehicle.position
        : this.bot.entity.position;
      health = this.bot.health;
      food = this.bot.food;
      dimension = this.bot.game?.dimension || "overworld";

      if (this.bot.inventory) {
        inventory = this.bot.inventory.items().map(i => ({
          name: i.name,
          displayName: i.displayName,
          count: i.count
        }));
      }
    }

    return {
      running: this.isRunning,
      connected: this.isConnected,
      username: this.config.bot?.username || "AiPlayer",
      server: {
        host: this.config.server?.host || "127.0.0.1",
        port: this.config.server?.port || 25565
      },
      health,
      food,
      position,
      dimension,
      inventory,
      activeModel: {
        provider: this.config.ai?.provider || "gemini",
        model: this.config.ai?.model || "gemini-2.5-flash"
      },
      allowedPlayers: this.permissionGuard ? this.permissionGuard.getAllowedPlayers() : [],
      idleMode: this.config.bot?.idle_mode || "follow_master"
    };
  }

  async startBot() {
    if (this.isRunning && this.bot) {
      console.log("[Controller] Bot is already running.");
      return true;
    }

    this.isRunning = true;
    const srv = this.config.server || {};
    const botCfg = this.config.bot || {};

    const host = this.cliArgs.host || srv.host || "127.0.0.1";
    const port = Number(this.cliArgs.port || srv.port || 25565);
    const auth = this.cliArgs.auth || srv.auth || botCfg.auth || "offline";
    const username = this.cliArgs.username || botCfg.username || "AiPlayer";

    console.log(`[Bot] Connecting to ${host}:${port} as "${username}" (Auth: ${auth})...`);

    try {
      this.bot = mineflayer.createBot({
        host,
        port,
        username,
        auth,
        version: srv.version || false,
        hideErrors: true,
      });

      this.setupBotEvents();
      return true;
    } catch (err) {
      console.error(`[Bot] Failed to initiate connection: ${err.message}`);
      this.isRunning = false;
      this.isConnected = false;
      return false;
    }
  }

  setupBotEvents() {
    const bot = this.bot;

    bot.once("spawn", () => {
      this.isConnected = true;
      console.log(`\n[Bot] ✨ Successfully spawned in Minecraft as "${bot.username}"!`);

      this.actionExecutor = new ActionExecutor(bot, this.schematicManager, this.memoryBank);
      this.perception = new Perception(bot, this.memoryBank, this.actionExecutor);
      this.actionExecutor.onPlaceSaved = (place) => {
        console.log(`[Memory] AI autonomously saved place: "${place.name}" (${place.x}, ${place.y}, ${place.z})`);
        if (this.webServer) {
          this.webServer.broadcast("places_updated", this.memoryBank.getAllPlaces());
        }
      };

      this.idleAgent = new IdleAgent(bot, this.permissionGuard, this.actionExecutor, { idle_mode: this.config.bot?.idle_mode });
      this.idleAgent.start();

      // Clean Water Swimming & Collision Jump Assist (Never cancels pathfinder jumps!)
      let wasInWater = false;
      bot.on("physicsTick", () => {
        if (!bot.entity || bot.vehicle) return;

        // 1. Water Swimming: Stay afloat on surface when in water
        if (bot.entity.isInWater) {
          wasInWater = true;
          bot.setControlState("jump", true);
          return;
        } else if (wasInWater) {
          wasInWater = false;
          if (!bot.pathfinder?.isMoving()) {
            bot.setControlState("jump", false);
          }
        }

        // 2. Collision Assist: Only trigger jump if stuck horizontally against a 1-block ledge
        if (bot.pathfinder?.isMoving() && bot.entity.isCollidedHorizontally && bot.entity.onGround) {
          const headBlock = bot.blockAt(bot.entity.position.offset(0, 2, 0));
          if (!headBlock || headBlock.boundingBox === "empty" || headBlock.name === "air") {
            bot.setControlState("jump", true);
          }
        }
      });

      // Realtime High-Performance Status Ticker (350ms)
      let lastState = { hp: -1, food: -1, x: 0, y: 0, z: 0 };
      if (this.statusTicker) clearInterval(this.statusTicker);
      this.statusTicker = setInterval(() => {
        if (!this.bot || !this.bot.entity || !this.isConnected) return;
        const pos = (this.bot.vehicle && this.bot.vehicle.position)
          ? this.bot.vehicle.position
          : this.bot.entity.position;
        const hp = this.bot.health;
        const food = this.bot.food;

        const moved = Math.abs(pos.x - lastState.x) > 0.1 ||
                      Math.abs(pos.y - lastState.y) > 0.1 ||
                      Math.abs(pos.z - lastState.z) > 0.1;
        const vitalsChanged = hp !== lastState.hp || food !== lastState.food;

        if (moved || vitalsChanged) {
          lastState = { hp, food, x: pos.x, y: pos.y, z: pos.z };
          if (this.webServer) {
            this.webServer.broadcast("status", this.getStatus());
          }
        }
      }, 350);

      // Track boat/vehicle mount and dismount events for LLM awareness
      bot.on("mount", () => {
        const vName = bot.vehicle?.name || "boat";
        const passengers = bot.vehicle?.passengers?.map(p => p.username || p.name).filter(Boolean) || [];
        const pos = bot.vehicle?.position || bot.entity.position;
        console.log(`[Bot] 🛶 Mounted ${vName} (${passengers.join(", ")}) at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})`);
        this.chatHistory.push({
          role: "assistant",
          sender: "System",
          text: `Event: I got into ${vName} at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
          results: []
        });
        if (this.chatHistory.length > 12) this.chatHistory.shift();
        if (this.webServer) this.webServer.broadcast("status", this.getStatus());
      });

      bot.on("dismount", (vehicle) => {
        const pos = bot.entity.position;
        console.log(`[Bot] 🚪 Dismounted ${vehicle?.name || "boat"} at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})`);
        this.chatHistory.push({
          role: "assistant",
          sender: "System",
          text: `Event: I got out of ${vehicle?.name || "boat"} at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}).`,
          results: []
        });
        if (this.chatHistory.length > 12) this.chatHistory.shift();
        if (this.webServer) this.webServer.broadcast("status", this.getStatus());
      });

      if (this.webServer) {
        this.webServer.broadcast("status", this.getStatus());
      }
    });

    bot.on("chat", async (sender, message) => {
      if (!sender || sender === bot.username) return;
      await this.handleIncomingChat(sender, message, false);
    });

    bot.on("health", () => {
      if (this.webServer) {
        this.webServer.broadcast("status", this.getStatus());
      }
    });

    bot.on("kicked", (reason) => {
      console.warn("[Bot] Kicked from server:", reason);
      this.isConnected = false;
      if (this.statusTicker) clearInterval(this.statusTicker);
      if (this.webServer) this.webServer.broadcast("status", this.getStatus());
    });

    bot.on("error", (err) => {
      console.error("[Bot Error]", err.message);
    });

    bot.on("end", () => {
      console.log("[Bot] Disconnected from server.");
      this.isConnected = false;
      if (this.statusTicker) clearInterval(this.statusTicker);
      this.idleAgent?.stop();
      if (this.webServer) this.webServer.broadcast("status", this.getStatus());
    });
  }

  async stopBot() {
    this.isRunning = false;
    this.isConnected = false;
    if (this.statusTicker) {
      clearInterval(this.statusTicker);
      this.statusTicker = null;
    }
    if (this.idleAgent) {
      this.idleAgent.stop();
      this.idleAgent = null;
    }
    if (this.bot) {
      try {
        this.bot.quit();
      } catch {}
      this.bot = null;
    }
    console.log("[Bot] Stopped.");
    return true;
  }

  async handleIncomingChat(sender, message, isFromWeb = false) {
    const isWeb = isFromWeb || sender === "WebMaster" || sender === "Master" || sender === "WebUser";

    // 1. Authorization check: SILENT DROP for unauthorized players to save 100% tokens and prevent chat spam
    if (!isWeb && !this.permissionGuard.isAuthorized(sender)) {
      console.log(`[Security] Silently dropped chat from unauthorized player: <${sender}> "${message}"`);
      return { success: false, reason: "unauthorized_silently_dropped" };
    }

    // Ignore server command echo spam (e.g. "Teleported ...", "Gave ...", "Removed ...")
    if (!isWeb && message.endsWith("]") && /^(Teleported|Gave|Removed|Set|Cleared)\b/i.test(message)) {
      console.log(`[Chat] Ignored server command echo: ${message}`);
      return { success: true, ignored_echo: true };
    }

    console.log(`[Chat] <${sender}> ${message}`);

    // 2. Direct Fast Commands
    if (message.startsWith("!")) {
      const parts = message.slice(1).trim().split(/\s+/);
      const cmd = parts[0].toLowerCase();
      const arg = parts.slice(1).join(" ");

      if (cmd === "stop") {
        this.activeLoopToken = (this.activeLoopToken || 0) + 1;
        this.actionExecutor?.stop();
        if (this.bot && this.isConnected) this.bot.chat("Stopped all current actions.");
        return { success: true, command: "stop" };
      }
      if (cmd === "mode" && arg) {
        this.idleAgent?.setMode(arg);
        if (this.bot && this.isConnected) this.bot.chat(`Idle mode updated to: ${arg}`);
        return { success: true, mode: arg };
      }
      if (cmd === "allow" && arg) {
        this.permissionGuard.allowPlayer(arg);
        if (this.bot && this.isConnected) this.bot.chat(`Authorized master added: ${arg}`);
        return { success: true, allowed: arg };
      }
      if (cmd === "schematics") {
        const list = await this.schematicManager.listSchematics();
        const reply = `Available schematics: ${list.length > 0 ? list.join(", ") : "none found in schematics/"}`;
        if (this.bot && this.isConnected) this.bot.chat(reply);
        return { success: true, schematics: list };
      }
    }

    // 3. AI Cognitive Loop with Continuous Re-Planning & Execution Feedback
    const allowedMasters = this.permissionGuard.getAllowedPlayers();
    const effectiveSender = (isWeb && allowedMasters.length > 0) ? allowedMasters[0] : sender;

    const loopToken = (this.activeLoopToken = (this.activeLoopToken || 0) + 1);
    this.chatHistory.push({ role: "user", sender: effectiveSender, text: message });
    if (this.chatHistory.length > 12) this.chatHistory.shift();

    if (this.idleAgent) this.idleAgent.setBusy(true);

    // Snapshot before-command state for accurate state-delta reporting on next turn
    const startMs = Date.now();
    const startObs = this.perception ? this.perception.getSnapshot() : { bot: { position: { x: 0, y: 0, z: 0 }, health: 20, food: 20 }, inventory: {} };

    try {
      const MAX_AUTO_STEPS = 3;
      let lastDecision = null;
      let allActionResults = [];

      // Compute seconds elapsed since previous command finished
      const prevReport = this.lastCommandReport
        ? {
            ...this.lastCommandReport,
            seconds_ago: Math.round((Date.now() - this.lastCommandReport.completed_at_ms) / 1000),
          }
        : null;

      for (let step = 0; step < MAX_AUTO_STEPS; step++) {
        if (loopToken !== this.activeLoopToken) break;

        const observation = this.perception ? this.perception.getSnapshot() : { bot: { position: { x: 0, y: 0, z: 0 } } };
        if (step === 0) {
          console.log(`[AI] Processing command "${message}" via ${this.config.ai?.provider || "gemini"}...`);
        } else {
          console.log(`[AI] Re-evaluating multi-step / recovery (step ${step + 1}/${MAX_AUTO_STEPS})...`);
        }

        const decision = await this.aiProvider.decide(observation, this.chatHistory, prevReport);
        lastDecision = decision;

        if (decision.thought) {
          console.log(`[AI Thought] 💭 ${decision.thought}`);
        }

        if (decision.speech) {
          console.log(`[AI Speech] 💬 ${decision.speech}`);
          if (this.bot && this.isConnected) {
            this.bot.chat(decision.speech);
          }
        }

        const stepResults = [];
        let hasFailure = false;
        if (Array.isArray(decision.actions) && this.actionExecutor) {
          for (const act of decision.actions) {
            if (loopToken !== this.activeLoopToken) break;
            const res = await this.actionExecutor.execute(act, effectiveSender);
            stepResults.push({ action: act.action, result: res });
            allActionResults.push({ action: act.action, result: res });
            console.log(`[ActionExecutor Result] ${act.action} ->`, JSON.stringify(res));
            if (res && res.success === false) hasFailure = true;
          }
        }

        this.chatHistory.push({
          role: "assistant",
          sender: this.bot?.username || "AiPC",
          text: decision.speech || "",
          results: stepResults,
        });
        if (this.chatHistory.length > 12) this.chatHistory.shift();

        // Stop looping if no actions ran, or if user/bot stopped, or if goal is complete
        const ranFollowOrStop = stepResults.some((r) => r.action === "follow" || r.action === "stop");
        const shouldContinue = (decision.continue_goal || hasFailure) && stepResults.length > 0 && !ranFollowOrStop;

        if (!shouldContinue || step + 1 >= MAX_AUTO_STEPS) break;

        // Add synthetic continuation prompt for next step
        this.chatHistory.push({
          role: "user",
          sender: "System",
          text: hasFailure
            ? "The previous action failed. Check the updated observation and results: either try a different approach or inform the master honestly and stop (set continue_goal: false)."
            : "Previous step succeeded. Continue the next step of the master's request, or set actions: [] and continue_goal: false if done.",
        });
        if (this.chatHistory.length > 12) this.chatHistory.shift();

        await new Promise((r) => setTimeout(r, 1000));
      }

      // Compute Before -> After state delta report for the next LLM turn
      if (this.perception) {
        const endObs = this.perception.getSnapshot();
        const invDelta = [];
        const allKeys = new Set([...Object.keys(startObs.inventory || {}), ...Object.keys(endObs.inventory || {})]);
        for (const k of allKeys) {
          const diff = (endObs.inventory?.[k] || 0) - (startObs.inventory?.[k] || 0);
          if (diff !== 0) invDelta.push(`${diff > 0 ? "+" : ""}${diff} ${k}`);
        }
        const sPos = startObs.bot?.position || { x: 0, y: 0, z: 0 };
        const ePos = endObs.bot?.position || { x: 0, y: 0, z: 0 };
        const movedDist = Math.round(Math.hypot(ePos.x - sPos.x, ePos.y - sPos.y, ePos.z - sPos.z));

        this.lastCommandReport = {
          command: message,
          started_irl: startObs.time?.irl_time,
          duration_sec: +((Date.now() - startMs) / 1000).toFixed(1),
          pos_before: sPos,
          pos_after: ePos,
          moved_blocks: movedDist,
          inventory_delta: invDelta,
          actions_summary: allActionResults,
          completed_at_ms: Date.now(),
        };
      }

      return {
        success: true,
        text: lastDecision?.speech || lastDecision?.thought || "Action executed",
        decision: lastDecision,
        actionResults: allActionResults,
      };
    } catch (err) {
      console.error("[AI Error]", err.message);
      if (this.bot && this.isConnected) {
        this.bot.chat(`Error: ${err.message}`);
      }
      return { success: false, error: err.message };
    } finally {
      if (this.idleAgent) this.idleAgent.setBusy(false);
    }
  }
}

async function main() {
  console.log("=========================================");
  console.log("   🤖 AiPC - AI Powered Character   ");
  console.log("   Zero-Cost, Multi-Model Minecraft AI  ");
  console.log("=========================================\n");

  const cliArgs = parseArgs();
  const controller = new AiPCController(cliArgs);

  // Start Web UI Server (unless --no-web flag is set)
  if (!cliArgs["no-web"]) {
    const webPort = parseInt(cliArgs["web-port"] || cliArgs.webPort || controller.config.web_port || "2011", 10);
    controller.webServer = new WebServer(controller);
    await controller.webServer.start(webPort);
    console.log(`[WebUI] Open your browser at http://localhost:${webPort} to manage your AI player.\n`);
  }

  // Optionally auto-connect to Minecraft server if --auto-start or host flag is given
  if (cliArgs["auto-start"] || cliArgs.host) {
    console.log("[Controller] Auto-start requested. Connecting to Minecraft...");
    await controller.startBot();
  } else {
    console.log("[Controller] Web interface ready. Click 'Start Bot' in the Web UI or run with --auto-start to connect immediately.");
  }

  // Graceful shutdown
  const shutdown = async () => {
    console.log("\n[Shutdown] Shutting down AiPC...");
    if (controller.webServer) controller.webServer.stop();
    await controller.stopBot();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Prevent unhandled LLM, network, or pathfinder errors from crashing the process
  process.on("unhandledRejection", (reason) => {
    console.error("[Runtime Guard] Unhandled Promise Rejection:", reason?.message || reason);
  });
  process.on("uncaughtException", (err) => {
    console.error("[Runtime Guard] Uncaught Exception:", err?.message || err);
  });
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
