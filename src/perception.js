/**
 * Perception Engine for AiPC
 * Extracts dense, grounded, hallucination-resistant state snapshots from Mineflayer.
 */
export class Perception {
  constructor(bot, memoryBank = null, actionExecutor = null) {
    this.bot = bot;
    this.memoryBank = memoryBank;
    this.actionExecutor = actionExecutor;
  }

  getSnapshot() {
    if (!this.bot || !this.bot.entity) {
      return { status: "not_spawned" };
    }

    // Use live vehicle position if riding a boat (since player entity.position lags behind boat entity)
    const pos = (this.bot.vehicle && this.bot.vehicle.position)
      ? this.bot.vehicle.position
      : this.bot.entity.position;
    const health = Math.round((this.bot.health ?? 20) * 10) / 10;
    const food = Math.round((this.bot.food ?? 20) * 10) / 10;

    // 1. Inventory summary (item -> count)
    const inventory = {};
    for (const item of this.bot.inventory.items()) {
      inventory[item.name] = (inventory[item.name] || 0) + item.count;
    }

    // 2. Nearby entities categorized accurately
    const nearbyPlayers = [];
    const nearbyHostiles = [];
    const nearbyAnimals = [];
    const nearbyBoats = [];
    const nearbyDrops = [];

    const HOSTILE_NAMES = new Set([
      "creeper", "zombie", "skeleton", "spider", "cave_spider", "witch", "enderman",
      "phantom", "drowned", "husk", "stray", "pillager", "ravager", "hoglin", "piglin_brute", "warden", "slime"
    ]);

    for (const id in this.bot.entities) {
      const entity = this.bot.entities[id];
      if (!entity || entity === this.bot.entity) continue;

      const dist = +pos.distanceTo(entity.position).toFixed(1);
      if (dist > 32) continue;

      const entityName = entity.username || entity.name || "unknown";
      const entityData = {
        name: entityName,
        distance: dist,
        pos: {
          x: Math.round(entity.position.x),
          y: Math.round(entity.position.y),
          z: Math.round(entity.position.z),
        },
      };

      if (entity.type === "player") {
        const speed = entity.velocity ? Math.hypot(entity.velocity.x, entity.velocity.z) : 0;
        const pBlock = this.bot.blockAt(entity.position);
        const inWater = Boolean(pBlock && pBlock.name === "water");
        const isRiding = Boolean(entity.vehicle);
        let activity = "standing";
        if (isRiding) activity = `riding_${entity.vehicle.name || "vehicle"}`;
        else if (inWater) activity = "swimming";
        else if (speed > 0.18) activity = "running";
        else if (speed > 0.03) activity = "walking";

        nearbyPlayers.push({
          ...entityData,
          holding: entity.heldItem?.name || null,
          activity,
          is_in_water: inWater,
          is_riding_vehicle: isRiding,
        });
      } else if (entityName.includes("boat") || entityName.includes("raft")) {
        nearbyBoats.push(entityData);
      } else if (entity.type === "hostile" || HOSTILE_NAMES.has(entityName) || (entity.type === "mob" && entity.kind === "Hostile mobs")) {
        nearbyHostiles.push(entityData);
      } else if (entity.type === "animal" || entity.kind === "Passive mobs") {
        nearbyAnimals.push(entityData);
      } else if (entity.name === "item") {
        nearbyDrops.push(entityData);
      }
    }

    // Sort by closest first
    const byDist = (a, b) => a.distance - b.distance;
    nearbyPlayers.sort(byDist);
    nearbyHostiles.sort(byDist);
    nearbyAnimals.sort(byDist);
    nearbyBoats.sort(byDist);
    nearbyDrops.sort(byDist);

    // 3. Nearby resources & stations (grounded block awareness so LLM never hallucinates trees/ores)
    const resources = this.scanEnvironment(pos);

    // 4. Saved waypoints from MemoryBank
    const savedPlaces = this.memoryBank
      ? this.memoryBank.getAllPlaces().map(p => ({
          name: p.name,
          pos: { x: p.x, y: p.y, z: p.z },
          dimension: p.dimension
        }))
      : [];

    // 5. Current navigation state
    const activeGoal = this.bot.pathfinder?.goal
      ? (this.bot.pathfinder.isMoving() ? "moving_to_goal" : "goal_reached_waiting")
      : "idle";

    const tod = this.bot.time?.timeOfDay ?? 0;
    const mcPhase = tod < 12000 ? "day" : tod < 13000 ? "sunset" : tod < 23000 ? "night" : "sunrise";

    return {
      time: {
        irl_time: new Date().toLocaleTimeString(),
        mc_day: this.bot.time?.day ?? 0,
        mc_time_of_day: tod,
        mc_phase: mcPhase,
      },
      bot: {
        username: this.bot.username,
        position: {
          x: Math.round(pos.x),
          y: Math.round(pos.y),
          z: Math.round(pos.z),
        },
        health,
        food,
        dimension: this.bot.game?.dimension || "overworld",
        is_in_water: this.bot.entity.isInWater || false,
        is_sleeping: Boolean(this.bot.isSleeping),
        is_sneaking: Boolean(this.bot.getControlState?.("sneak")),
        is_sprinting: Boolean(this.bot.getControlState?.("sprint")),
        is_riding_vehicle: Boolean(this.bot.vehicle),
        vehicle_name: this.bot.vehicle?.name || null,
        vehicle_passengers: this.bot.vehicle?.passengers?.map(p => p.username || p.name).filter(Boolean) || [],
        active_navigation: activeGoal,
        current_task: this.actionExecutor?.currentTask || "idle",
        held_item: this.bot.heldItem?.name || null,
      },
      recent_action_results: this.actionExecutor?.recentResults || [],
      inventory,
      nearby_players: nearbyPlayers.slice(0, 6),
      nearby_hostiles: nearbyHostiles.slice(0, 6),
      nearby_boats: nearbyBoats.slice(0, 4),
      nearby_animals: nearbyAnimals.slice(0, 5),
      nearby_drops_count: nearbyDrops.length,
      nearby_trees: resources.trees,
      nearby_ores: resources.ores,
      nearby_stations: resources.stations,
      saved_places: savedPlaces,
    };
  }

  scanEnvironment(pos) {
    const trees = [];
    const ores = [];
    const stations = [];

    const STATION_NAMES = [
      "crafting_table", "furnace", "blast_furnace", "smoker",
      "chest", "trapped_chest", "barrel", "anvil", "enchanting_table", "_bed"
    ];

    try {
      // Find nearest tree logs
      const logPositions = this.bot.findBlocks({
        matching: (b) => b && b.name && (b.name.endsWith("_log") || b.name.endsWith("_stem")),
        maxDistance: 28,
        count: 5,
      });
      for (const p of logPositions) {
        const b = this.bot.blockAt(p);
        if (b) {
          trees.push({
            type: b.name,
            pos: { x: p.x, y: p.y, z: p.z },
            distance: +pos.distanceTo(p).toFixed(1),
          });
        }
      }

      // Find nearest ores
      const orePositions = this.bot.findBlocks({
        matching: (b) => b && b.name && b.name.endsWith("_ore"),
        maxDistance: 20,
        count: 5,
      });
      for (const p of orePositions) {
        const b = this.bot.blockAt(p);
        if (b) {
          ores.push({
            type: b.name,
            pos: { x: p.x, y: p.y, z: p.z },
            distance: +pos.distanceTo(p).toFixed(1),
          });
        }
      }

      // Find nearest crafting/storage stations
      const stationPositions = this.bot.findBlocks({
        matching: (b) => b && b.name && STATION_NAMES.some(s => b.name.includes(s)),
        maxDistance: 16,
        count: 8,
      });
      for (const p of stationPositions) {
        const b = this.bot.blockAt(p);
        if (b) {
          stations.push({
            name: b.name,
            pos: { x: p.x, y: p.y, z: p.z },
            distance: +pos.distanceTo(p).toFixed(1),
          });
        }
      }
    } catch {
      // Ignore unloaded chunk errors
    }

    return { trees, ores, stations };
  }
}
