import { Vec3 } from "vec3";
import pkg from "mineflayer-pathfinder";
const { pathfinder, goals, Movements } = pkg;

const EDIBLE_FOODS = [
  "cooked_beef", "cooked_porkchop", "cooked_mutton", "cooked_chicken", "cooked_cod", "cooked_salmon",
  "bread", "golden_carrot", "golden_apple", "apple", "baked_potato", "carrot", "melon_slice",
  "sweet_berries", "pumpkin_pie", "beetroot_soup", "mushroom_stew", "rabbit_stew", "cookie"
];

/**
 * Action Executor for AiPC
 * Executes AI decisions and player commands inside Minecraft with optimized cached Movements.
 */
export class ActionExecutor {
  constructor(bot, schematicManager, memoryBank = null) {
    this.bot = bot;
    this.schematicManager = schematicManager;
    this.memoryBank = memoryBank;
    this.travelMovements = null;
    this.miningMovements = null;
    this.onPlaceSaved = null;
    this.currentTask = "idle";
    this.recentResults = [];

    if (!this.bot.pathfinder) {
      this.bot.loadPlugin(pathfinder);
    }
    this.initMovements();
  }

  initMovements() {
    try {
      const registry = this.bot.registry;

      // Tune Pathfinder CPU limits to prevent lag spikes and rubberbanding
      this.bot.pathfinder.thinkTimeout = 2500;
      this.bot.pathfinder.tickTimeout = 35;

      // 1. Travel Movements: Non-destructive (for following & waypoint navigation)
      this.travelMovements = new Movements(this.bot);
      this.travelMovements.canDig = false;
      this.travelMovements.allow1by1towers = false;
      this.travelMovements.allowParkour = true;
      this.travelMovements.allowSprinting = true;
      this.travelMovements.maxDropDown = 4;
      this.travelMovements.liquidCost = 1;
      this.addHazardAvoidance(this.travelMovements, registry);

      // 2. Mining/Building Movements: Allows careful digging & scaffolding
      this.miningMovements = new Movements(this.bot);
      this.miningMovements.canDig = true;
      this.miningMovements.digCost = 5;
      this.miningMovements.placeCost = 4;
      this.miningMovements.allow1by1towers = true;
      this.miningMovements.allowParkour = true;
      this.miningMovements.allowSprinting = true;
      this.miningMovements.maxDropDown = 4;
      this.miningMovements.liquidCost = 1;
      this.addHazardAvoidance(this.miningMovements, registry);

      if (registry && registry.blocksByName) {
        const scaffoldNames = ["dirt", "cobblestone", "oak_planks", "stone", "netherrack"];
        this.miningMovements.scafoldingBlocks = scaffoldNames
          .map((n) => registry.blocksByName[n]?.id)
          .filter((id) => id != null);
      }

      // Apply non-destructive travel movements by default
      this.bot.pathfinder.setMovements(this.travelMovements);
    } catch (err) {
      console.warn("[ActionExecutor] Failed to initialize movements:", err.message);
    }
  }

  addHazardAvoidance(movements, registry) {
    if (!registry || !registry.blocksByName) return;
    const hazards = ["lava", "fire", "soul_fire", "campfire", "soul_campfire", "cactus", "sweet_berry_bush", "magma_block", "wither_rose", "cobweb"];
    for (const name of hazards) {
      const b = registry.blocksByName[name];
      if (b) movements.blocksToAvoid.add(b.id);
    }
  }

  useTravelMovements() {
    if (!this.travelMovements) this.initMovements();
    if (this.travelMovements) this.bot.pathfinder.setMovements(this.travelMovements);
  }

  useMiningMovements() {
    if (!this.miningMovements) this.initMovements();
    if (this.miningMovements) this.bot.pathfinder.setMovements(this.miningMovements);
  }

  async execute(actionObj, sender = null) {
    const { action, params = {} } = actionObj;
    console.log(`[ActionExecutor] Executing: ${action}`, params);
    this.currentTask = `${action}${params.target ? ` (${params.target})` : params.name ? ` (${params.name})` : ""}`;

    let result;
    switch (action) {
      case "follow":
        result = await this.follow(params.target || sender, sender); break;
      case "chop_tree":
      case "chop":
        result = await this.chopTree(params); break;
      case "collect":
        result = await this.collect(params); break;
      case "move_to":
        result = await this.moveTo(params.x, params.y, params.z); break;
      case "stop":
        result = this.stop(); break;
      case "dig":
        result = await this.dig(params); break;
      case "place":
        result = await this.place(params); break;
      case "craft":
        result = await this.craft(params.item_name, params.count); break;
      case "build_schematic":
        result = await this.buildSchematic(params.filename, params.origin); break;
      case "combat":
        result = await this.combat(params.target); break;
      case "equip":
        result = await this.equip(params.item_name, params.destination); break;
      case "eat":
        result = await this.eat(); break;
      case "mount_boat":
      case "ride_boat":
      case "sit_boat":
      case "boat":
        result = await this.mountBoat(); break;
      case "dismount":
      case "exit_boat":
        result = await this.dismount(); break;
      case "flee":
        result = await this.flee(params); break;
      case "drop":
        result = await this.drop(params.item_name, params.count); break;
      case "sleep":
        result = await this.sleep(); break;
      case "wake":
        result = await this.wake(); break;
      case "remember_place":
        result = await this.rememberPlace(params); break;
      case "goto_place":
        result = await this.gotoPlace(params.name); break;
      case "list_places":
        result = this.listPlaces(); break;
      case "delete_place":
        result = this.deletePlace(params.name); break;
      default:
        console.warn(`[ActionExecutor] Unknown action: ${action}`);
        result = { success: false, reason: "unknown_action" };
    }

    if (action !== "follow" && action !== "flee") {
      this.currentTask = this.bot.pathfinder?.goal ? "navigating" : "idle";
    } else if (action === "stop" || !result?.success) {
      this.currentTask = "idle";
    }

    this.recentResults.push({ action, ...result, at: new Date().toLocaleTimeString() });
    if (this.recentResults.length > 5) this.recentResults.shift();
    return result;
  }

  async follow(playerName, defaultSender = null) {
    let targetName = playerName;
    if (!targetName || targetName.toLowerCase() === "me") {
      targetName = defaultSender;
    }
    if (!targetName) return { success: false, reason: "no_player" };

    // Case-insensitive player lookup
    let player = this.bot.players[targetName]?.entity;
    if (!player) {
      for (const pName in this.bot.players) {
        if (pName.toLowerCase() === targetName.toLowerCase()) {
          player = this.bot.players[pName]?.entity;
          break;
        }
      }
    }
    if (!player) return { success: false, reason: "player_not_found" };

    // Automatically get out of boat/vehicle if sitting in one when told to follow
    if (this.bot.vehicle) {
      await this.dismount();
    }

    // Avoid resetting GoalFollow if already following the same player
    const currentGoal = this.bot.pathfinder.goal;
    if (currentGoal instanceof goals.GoalFollow && currentGoal.entity?.id === player.id) {
      this.useTravelMovements();
      return { success: true, already_following: true };
    }

    this.useTravelMovements();
    this.bot.pathfinder.setGoal(new goals.GoalFollow(player, 2), true);
    return { success: true, target: player.username || targetName };
  }

  async moveTo(x, y, z) {
    if (x == null || y == null || z == null) return { success: false, reason: "invalid_coords" };
    try {
      if (this.bot.vehicle) await this.dismount();
      this.useTravelMovements();
      const dist = this.bot.entity.position.distanceTo(new Vec3(x, y, z));
      if (dist > 50) {
        // Long-distance travel: set continuous goal instead of blocking on a single A* pass
        this.bot.pathfinder.setGoal(new goals.GoalNear(x, y, z, 2), false);
        return { success: true, navigating_long_distance: true, distance: Math.round(dist), target: { x, y, z } };
      }
      await this.bot.pathfinder.goto(new goals.GoalNear(x, y, z, 1.5));
      return { success: true, arrived: { x, y, z } };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  stop() {
    this.bot.pathfinder.setGoal(null);
    this.bot.clearControlStates();
    return { success: true };
  }

  async chopTree(params = {}) {
    const LOG_NAMES = [
      "oak_log", "birch_log", "spruce_log", "jungle_log", "acacia_log",
      "dark_oak_log", "mangrove_log", "cherry_log", "pale_oak_log",
      "crimson_stem", "warped_stem"
    ];

    const nearestLog = this.bot.findBlock({
      matching: (b) => b && (LOG_NAMES.includes(b.name) || b.name.endsWith("_log") || b.name.endsWith("_stem")),
      maxDistance: 32
    });

    if (!nearestLog) {
      return { success: false, reason: "no_trees_nearby" };
    }

    await this.equipBestTool("axe");

    try {
      this.useMiningMovements();
      await this.bot.pathfinder.goto(new goals.GoalNear(nearestLog.position.x, nearestLog.position.y, nearestLog.position.z, 2));
    } catch (err) {
      console.warn(`[ActionExecutor] Pathing to tree base warning: ${err.message}`);
    }

    let choppedCount = 0;
    const maxLogs = params.count || 6;

    for (let dy = 0; dy <= 6; dy++) {
      if (choppedCount >= maxLogs) break;
      const targetPos = nearestLog.position.offset(0, dy, 0);
      const block = this.bot.blockAt(targetPos);
      if (block && (LOG_NAMES.includes(block.name) || block.name.endsWith("_log") || block.name.endsWith("_stem"))) {
        await this.equipBestTool("axe");
        try {
          await this.bot.lookAt(block.position.offset(0.5, 0.5, 0.5));
          await this.bot.dig(block);
          choppedCount++;
        } catch (digErr) {
          console.warn(`[ActionExecutor] Dig stop at ${targetPos}: ${digErr.message}`);
          break;
        }
      }
    }

    // Collect dropped logs cleanly
    try {
      this.useTravelMovements();
      await this.bot.pathfinder.goto(new goals.GoalNear(nearestLog.position.x, nearestLog.position.y, nearestLog.position.z, 0.8));
    } catch {}

    return { success: choppedCount > 0, chopped: choppedCount };
  }

  countInventoryItem(itemName) {
    const query = itemName.toLowerCase().trim();
    return this.bot.inventory.items()
      .filter((i) => i.name === query || i.name.includes(query))
      .reduce((sum, i) => sum + i.count, 0);
  }

  expectedDropName(blockQuery) {
    const q = blockQuery.toLowerCase().trim();
    if (q === "grass" || q === "grass_block") return "dirt";
    if (q === "stone") return "cobblestone";
    if (q === "coal" || q === "coal_ore") return "coal";
    if (q === "diamond" || q === "diamond_ore") return "diamond";
    if (q === "iron" || q === "iron_ore") return "raw_iron";
    return q;
  }

  async collect(params = {}) {
    const itemName = (params.item_name || params.block_name || "").toLowerCase().trim();
    const count = Math.min(Math.max(Number(params.count) || 1, 1), 32);
    if (!itemName) return { success: false, reason: "missing_item_name" };

    if (itemName === "wood" || itemName === "tree" || itemName.includes("log")) {
      return this.chopTree({ count });
    }

    const dropName = this.expectedDropName(itemName);
    const startInvCount = this.countInventoryItem(dropName);
    let dugCount = 0;
    let gained = 0;

    // Loop until we verify `count` items gained in inventory (with safety cap)
    for (let attempt = 0; attempt < count * 2; attempt++) {
      const res = await this.dig({ block_name: itemName, count: 1 });
      if (!res.success) break;
      dugCount++;

      // Brief pause to allow item pickup entity absorption
      await new Promise((r) => setTimeout(r, 350));
      gained = this.countInventoryItem(dropName) - startInvCount;
      if (gained >= count || dugCount >= count + 2) break;
    }

    gained = Math.max(0, this.countInventoryItem(dropName) - startInvCount);
    return {
      success: dugCount > 0,
      target_count: count,
      blocks_dug: dugCount,
      collected_in_inventory: gained,
      verified: gained >= count || dugCount >= count,
    };
  }

  async dig(params) {
    // Delegate multi-block dig requests to verified collect loop
    if (params.block_name && Number(params.count) > 1 && params.x == null) {
      return this.collect({ block_name: params.block_name, count: Number(params.count) });
    }

    let targetBlock = null;

    if (params.x != null && params.y != null && params.z != null) {
      targetBlock = this.bot.blockAt(new Vec3(params.x, params.y, params.z));
    } else if (params.block_name) {
      const query = params.block_name.toLowerCase().trim();
      if (query === "tree" || query === "wood" || query === "log") {
        return this.chopTree({ count: params.count || 5 });
      }

      const found = this.bot.findBlock({
        matching: (b) => {
          if (!b || b.name === "air") return false;
          if (b.name === query) return true;
          if (query === "stone" && (b.name === "stone" || b.name === "cobblestone" || b.name === "deepslate")) return true;
          if (query === "dirt" && (b.name === "dirt" || b.name === "grass_block")) return true;
          if (query === "iron" && (b.name === "iron_ore" || b.name === "deepslate_iron_ore")) return true;
          if (query === "coal" && (b.name === "coal_ore" || b.name === "deepslate_coal_ore")) return true;
          return b.name.includes(query);
        },
        maxDistance: 32,
      });
      if (found) targetBlock = found;
    }

    if (!targetBlock || targetBlock.name === "air") {
      return { success: false, reason: "block_not_found" };
    }

    try {
      this.useMiningMovements();
      await this.bot.pathfinder.goto(new goals.GoalNear(targetBlock.position.x, targetBlock.position.y, targetBlock.position.z, 2.5));
      await this.equipBestToolForBlock(targetBlock);
      await this.bot.lookAt(targetBlock.position.offset(0.5, 0.5, 0.5));
      await this.bot.dig(targetBlock);

      try {
        this.useTravelMovements();
        await this.bot.pathfinder.goto(new goals.GoalNear(targetBlock.position.x, targetBlock.position.y, targetBlock.position.z, 0.8));
      } catch {}

      return { success: true, dug: targetBlock.name };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async equipBestTool(toolType) {
    const items = this.bot.inventory.items();
    const tool = items.find((i) => i.name.endsWith(`_${toolType}`));
    if (tool && (!this.bot.heldItem || this.bot.heldItem.type !== tool.type)) {
      try {
        await this.bot.equip(tool, "hand");
      } catch {}
    }
  }

  async equipBestToolForBlock(block) {
    if (!block) return;
    const name = block.name;
    if (name.includes("log") || name.includes("wood") || name.includes("plank") || name.includes("fence")) {
      return this.equipBestTool("axe");
    } else if (name.includes("stone") || name.includes("ore") || name.includes("cobblestone") || name.includes("brick") || name.includes("deepslate")) {
      return this.equipBestTool("pickaxe");
    } else if (name.includes("dirt") || name.includes("grass") || name.includes("sand") || name.includes("gravel") || name.includes("clay")) {
      return this.equipBestTool("shovel");
    }
  }

  async place(params) {
    const item = this.bot.inventory.items().find((i) => i.name === params.item_name);
    if (!item) return { success: false, reason: "item_not_in_inventory" };

    const targetPos = new Vec3(params.x, params.y, params.z);
    try {
      await this.bot.equip(item, "hand");
      const refBlock = this.bot.blockAt(targetPos.offset(0, -1, 0));
      if (refBlock && refBlock.name !== "air") {
        await this.bot.placeBlock(refBlock, new Vec3(0, 1, 0));
        return { success: true };
      }
      return { success: false, reason: "no_supporting_block" };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async craft(itemName, count = 1) {
    if (!itemName) return { success: false, reason: "missing_item_name" };
    const registry = this.bot.registry;
    const item = registry.itemsByName[itemName.toLowerCase().trim()];
    if (!item) return { success: false, reason: `unknown_item_${itemName}` };

    // Try crafting without table first (2x2 grid)
    let recipes = this.bot.recipesFor(item.id, null, 1, null);
    let craftingTable = null;

    if (!recipes || recipes.length === 0) {
      // Check if recipe exists with a crafting table
      craftingTable = this.bot.findBlock({
        matching: (b) => b.name === "crafting_table",
        maxDistance: 16
      });

      if (!craftingTable) {
        return { success: false, reason: "no_crafting_table_nearby_or_missing_materials" };
      }

      this.useTravelMovements();
      await this.bot.pathfinder.goto(new goals.GoalNear(craftingTable.position.x, craftingTable.position.y, craftingTable.position.z, 2.5));
      recipes = this.bot.recipesFor(item.id, null, 1, craftingTable);
    }

    if (!recipes || recipes.length === 0) {
      return { success: false, reason: "missing_ingredients_for_recipe" };
    }

    try {
      await this.bot.craft(recipes[0], count, craftingTable);
      return { success: true, crafted: itemName, count };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async buildSchematic(filename, origin) {
    if (!filename) return { success: false, reason: "missing_filename" };
    try {
      const schematic = await this.schematicManager.loadSchematic(filename);
      const basePos = origin ? new Vec3(origin.x, origin.y, origin.z) : this.bot.entity.position.floored();

      this.useMiningMovements();
      let placed = 0;

      for (const b of schematic.blocks) {
        const placePos = basePos.offset(b.offset.x, b.offset.y, b.offset.z);
        const existing = this.bot.blockAt(placePos);
        if (existing && existing.name === b.name) continue;

        const item = this.bot.inventory.items().find((i) => i.name === b.name);
        if (!item) continue;

        try {
          await this.bot.pathfinder.goto(new goals.GoalNear(placePos.x, placePos.y, placePos.z, 3));
          await this.bot.equip(item, "hand");
          const refBlock = this.bot.blockAt(placePos.offset(0, -1, 0));
          if (refBlock && refBlock.name !== "air") {
            await this.bot.placeBlock(refBlock, new Vec3(0, 1, 0));
            placed++;
          }
        } catch {}
      }

      return { success: true, total: schematic.blocks.length, placed };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async combat(targetName) {
    let target = null;
    if (targetName) {
      target = this.bot.nearestEntity(
        (e) => (e.name === targetName || e.username === targetName) && e.position.distanceTo(this.bot.entity.position) < 16
      );
    } else {
      target = this.bot.nearestEntity(
        (e) => e.type === "mob" && e.position.distanceTo(this.bot.entity.position) < 8
      );
    }

    if (!target) return { success: false, reason: "no_target" };

    try {
      const weapon = this.bot.inventory.items().find((i) => i.name.endsWith("_sword") || i.name.endsWith("_axe"));
      if (weapon) await this.bot.equip(weapon, "hand");

      this.useTravelMovements();
      await this.bot.pathfinder.goto(new goals.GoalFollow(target, 2));
      await this.bot.attack(target);
      return { success: true, attacked: target.name || target.username };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async eat() {
    const food = this.bot.inventory.items().find((i) => EDIBLE_FOODS.includes(i.name));
    if (!food) return { success: false, reason: "no_food_in_inventory" };

    try {
      await this.bot.equip(food, "hand");
      await this.bot.consume();
      return { success: true, food: food.name };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async mountBoat() {
    if (this.bot.vehicle) return { success: true, message: "already_mounted" };

    const boat = this.bot.nearestEntity(
      (e) => (e.name === "boat" || e.name?.includes("boat") || e.name?.includes("raft")) &&
             e.position.distanceTo(this.bot.entity.position) < 16
    );

    if (boat) {
      try {
        // Clear any prior GoalFollow so it doesn't abort goto
        this.bot.pathfinder.setGoal(null);
        this.useTravelMovements();

        const dist = this.bot.entity.position.distanceTo(boat.position);
        if (dist > 3.2) {
          try {
            await this.bot.pathfinder.goto(new goals.GoalNear(boat.position.x, boat.position.y, boat.position.z, 2.8));
          } catch {
            // Even if boat drifted slightly, try mounting if now within reach
          }
        }

        if (this.bot.entity.position.distanceTo(boat.position) <= 4.5) {
          await this.bot.lookAt(boat.position.offset(0, 0.3, 0));
          await this.bot.mount(boat);
          return { success: true, mounted: boat.name };
        }
        return { success: false, reason: "boat_too_far_to_reach" };
      } catch (err) {
        return { success: false, error: err.message };
      }
    }

    const boatItem = this.bot.inventory.items().find(i => i.name.endsWith("_boat") || i.name.endsWith("_raft"));
    if (boatItem) {
      const water = this.bot.findBlock({ matching: (b) => b.name === "water", maxDistance: 6 });
      if (water) {
        try {
          await this.bot.equip(boatItem, "hand");
          await this.bot.activateBlock(water);
          await new Promise(r => setTimeout(r, 600));
          const newBoat = this.bot.nearestEntity(
            (e) => (e.name === "boat" || e.name?.includes("boat") || e.name?.includes("raft")) &&
                   e.position.distanceTo(this.bot.entity.position) < 6
          );
          if (newBoat) {
            await this.bot.mount(newBoat);
            return { success: true, placed_and_mounted: newBoat.name };
          }
        } catch {}
      }
    }

    return { success: false, reason: "no_boat_found" };
  }

  async dismount() {
    if (!this.bot.vehicle) return { success: true, message: "not_mounted" };
    try {
      // Send both standard dismount packet and sneak input for MC 1.21.2+ boat exit compatibility
      this.bot.dismount();
      this.bot.setControlState("sneak", true);
      await new Promise((r) => setTimeout(r, 300));
      this.bot.setControlState("sneak", false);
      return { success: true, exited_vehicle: true };
    } catch (err) {
      this.bot.setControlState("sneak", false);
      return { success: false, error: err.message };
    }
  }

  async flee(params = {}) {
    this.useTravelMovements();
    const target = params.target ? this.bot.players[params.target]?.entity : null;
    const threat = target || this.bot.nearestEntity(e => e.type === "mob" && e.position.distanceTo(this.bot.entity.position) < 14);

    if (threat) {
      // Mindcraft GoalInvert pattern for intelligent obstacle-aware fleeing
      const invertedGoal = new goals.GoalInvert(new goals.GoalFollow(threat, 12));
      this.bot.pathfinder.setGoal(invertedGoal, false);
      setTimeout(() => {
        if (this.bot.pathfinder?.goal === invertedGoal) {
          this.bot.pathfinder.setGoal(null);
        }
      }, 3000);
      return { success: true, fleeing_from: threat.name || threat.username };
    }

    return { success: false, reason: "no_threat_nearby" };
  }

  async equip(itemName, destination = "hand") {
    if (!itemName) return { success: false, reason: "missing_item_name" };
    const query = itemName.toLowerCase().trim();

    const item = this.bot.inventory.items().find((i) =>
      i.name === query ||
      i.name.includes(query) ||
      (query === "axe" && i.name.endsWith("_axe")) ||
      (query === "pickaxe" && i.name.endsWith("_pickaxe")) ||
      (query === "sword" && i.name.endsWith("_sword")) ||
      (query === "shovel" && i.name.endsWith("_shovel"))
    );

    if (!item) return { success: false, reason: "item_not_found" };

    // Auto-resolve armor slots if caller passed "hand" or omitted destination for armor
    let slot = destination || "hand";
    if (slot === "hand") {
      if (item.name.endsWith("_helmet")) slot = "head";
      else if (item.name.endsWith("_chestplate")) slot = "torso";
      else if (item.name.endsWith("_leggings")) slot = "legs";
      else if (item.name.endsWith("_boots")) slot = "feet";
    }

    try {
      await this.bot.equip(item, slot);
      return { success: true, equipped: item.name, slot };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async drop(itemName, count = 1) {
    const item = this.bot.inventory.items().find((i) => i.name === itemName || i.name.includes(itemName));
    if (!item) return { success: false, reason: "item_not_found" };

    try {
      await this.bot.toss(item.type, null, count);
      return { success: true, dropped: item.name, count };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async sleep() {
    const bed = this.bot.findBlock({ matching: (b) => b.name.endsWith("_bed"), maxDistance: 16 });
    if (!bed) return { success: false, reason: "no_bed_nearby" };

    try {
      this.useTravelMovements();
      await this.bot.pathfinder.goto(new goals.GoalLookAtBlock(bed.position, this.bot.world));
      await this.bot.sleep(bed);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async wake() {
    try {
      await this.bot.wake();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async rememberPlace(params) {
    if (!this.memoryBank) return { success: false, reason: "no_memory_bank" };

    const pos = (params.x != null && params.y != null && params.z != null)
      ? { x: params.x, y: params.y, z: params.z }
      : (this.bot.entity?.position || { x: 0, y: 0, z: 0 });

    let name = params.name;
    if (!name || !name.trim()) {
      name = `waypoint_x${Math.round(pos.x)}_z${Math.round(pos.z)}`;
    }
    name = name.trim();

    const saved = this.memoryBank.rememberPlace(
      name,
      pos.x,
      pos.y,
      pos.z,
      this.bot.game?.dimension || "overworld",
      params.description || `Autonomous waypoint created at ${new Date().toLocaleTimeString()}`
    );

    if (typeof this.onPlaceSaved === "function") {
      this.onPlaceSaved(saved);
    }

    return { success: true, place: saved };
  }

  async gotoPlace(name) {
    if (!this.memoryBank) return { success: false, reason: "no_memory_bank" };
    const place = this.memoryBank.recallPlace(name);
    if (!place) return { success: false, reason: "place_not_found" };
    return this.moveTo(place.x, place.y, place.z);
  }

  listPlaces() {
    if (!this.memoryBank) return { success: false, reason: "no_memory_bank" };
    return { success: true, places: this.memoryBank.getAllPlaces() };
  }

  deletePlace(name) {
    if (!this.memoryBank) return { success: false, reason: "no_memory_bank" };
    const deleted = this.memoryBank.deletePlace(name);
    return { success: deleted };
  }
}
