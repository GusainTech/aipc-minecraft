import pkg from "mineflayer-pathfinder";
const { goals } = pkg;

const EDIBLE_FOODS = [
  "cooked_beef", "cooked_porkchop", "cooked_mutton", "cooked_chicken", "cooked_cod", "cooked_salmon",
  "bread", "golden_carrot", "golden_apple", "apple", "baked_potato", "carrot", "melon_slice",
  "sweet_berries", "pumpkin_pie", "beetroot_soup", "mushroom_stew", "rabbit_stew", "cookie"
];

const BURN_HAZARDS = ["lava", "fire", "soul_fire"];
const CONTACT_HAZARDS = ["campfire", "soul_campfire", "cactus", "sweet_berry_bush", "wither_rose", "magma_block"];

const HOSTILE_MOBS = [
  "creeper", "zombie", "skeleton", "spider", "cave_spider", "witch", "enderman", "phantom",
  "drowned", "husk", "stray", "pillager", "ravager", "hoglin", "piglin_brute", "warden"
];

/**
 * Idle Agent for AiPC
 * Manages autonomous survival reflexes, obstacle-aware threat evasion, eating, and smooth following.
 */
export class IdleAgent {
  constructor(bot, permissionGuard, actionExecutor = null, config = {}) {
    this.bot = bot;
    this.permissionGuard = permissionGuard;
    this.actionExecutor = actionExecutor;
    this.idleMode = config.idle_mode || "follow_master";
    this.timer = null;
    this.busy = false;
    this.fleeingUntil = 0;

    // Unstuck tracking
    this.lastPos = null;
    this.stuckCount = 0;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 2000);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setMode(mode) {
    this.idleMode = mode;
  }

  setBusy(isBusy) {
    this.busy = isBusy;
  }

  async tick() {
    if (!this.bot || !this.bot.entity) return;

    const now = Date.now();
    const currentPos = this.bot.entity.position;

    // Skip if currently recovering from a retreat
    if (now < this.fleeingUntil) return;

    // 1. Reflex: Burn & Contact Hazard Evasion (Lava, Fire, Cactus, Magma)
    const blockAtFeet = this.bot.blockAt(currentPos);
    const blockAtHead = this.bot.blockAt(currentPos.offset(0, 1, 0));

    const isBurning = (blockAtFeet && BURN_HAZARDS.includes(blockAtFeet.name)) ||
                      (blockAtHead && BURN_HAZARDS.includes(blockAtHead.name));
    const isContactHazard = (blockAtFeet && CONTACT_HAZARDS.includes(blockAtFeet.name));

    if (isBurning || isContactHazard) {
      console.warn(`[IdleAgent] Hazard detected (${blockAtFeet?.name || blockAtHead?.name}). Escaping...`);
      if (this.bot.pathfinder) this.bot.pathfinder.setGoal(null);

      // Only place water bucket for actual fire/lava, never for cactus/bushes
      if (isBurning && blockAtFeet && blockAtFeet.name !== "lava") {
        const waterBucket = this.bot.inventory.items().find(i => i.name === "water_bucket");
        if (waterBucket) {
          try {
            await this.bot.equip(waterBucket, "hand");
            await this.bot.activateBlock(blockAtFeet);
            return;
          } catch {}
        }
      }

      // Sprint & jump away briefly, then clear control states
      this.fleeingUntil = now + 1500;
      this.bot.setControlState("jump", true);
      this.bot.setControlState("back", true);
      this.bot.setControlState("sprint", true);
      setTimeout(() => {
        if (this.bot) this.bot.clearControlStates();
      }, 1200);
      return;
    }

    // 2. Reflex: Hostile Mob Evasion & Self-Defense
    const nearestHostile = this.bot.nearestEntity(
      (e) => e && e.type === "mob" &&
             HOSTILE_MOBS.some(h => e.name === h || e.name?.includes(h)) &&
             e.position.distanceTo(currentPos) < 10
    );

    if (nearestHostile) {
      const mobDist = currentPos.distanceTo(nearestHostile.position);
      const isCreeper = nearestHostile.name === "creeper" || nearestHostile.name?.includes("creeper");

      // Creeper or Low HP: Use GoalInvert to pathfind away cleanly around obstacles
      if ((isCreeper && mobDist < 6) || (this.bot.health < 8 && mobDist < 8)) {
        console.warn(`[IdleAgent] Fleeing from ${nearestHostile.name} (${mobDist.toFixed(1)}m)!`);
        this.fleeingUntil = now + 2500;
        if (this.actionExecutor) this.actionExecutor.useTravelMovements();
        const fleeGoal = new goals.GoalInvert(new goals.GoalFollow(nearestHostile, 12));
        this.bot.pathfinder.setGoal(fleeGoal, false);
        setTimeout(() => {
          if (this.bot?.pathfinder?.goal === fleeGoal) {
            this.bot.pathfinder.setGoal(null);
          }
        }, 2400);
        return;
      }

      // Melee Self Defense: Only fight if enemy is right on top of us, healthy, and not mid-task
      if (!this.busy && mobDist < 3.2 && this.bot.health >= 8 && !this.bot.vehicle) {
        const weapon = this.bot.inventory.items().find(i => i.name.endsWith("_sword") || i.name.endsWith("_axe"));
        if (weapon && (!this.bot.heldItem || this.bot.heldItem.type !== weapon.type)) {
          try { await this.bot.equip(weapon, "hand"); } catch {}
        }
        await this.bot.lookAt(nearestHostile.position.offset(0, 1.2, 0));
        await this.bot.attack(nearestHostile);
        return;
      }
    }

    // 3. Reflex: Smart Auto-Eat Food (when not actively swimming or fighting)
    const shouldEat = (this.bot.food <= 16) || (this.bot.health < 20 && this.bot.food <= 18);
    if (shouldEat && !this.busy && !this.bot.entity.isInWater) {
      const food = this.bot.inventory.items().find(i => EDIBLE_FOODS.includes(i.name));
      if (food) {
        try {
          await this.bot.equip(food, "hand");
          await this.bot.consume();
          return;
        } catch {}
      }
    }

    // 4. Reflex: True Stuck Detection (only when pathfinding, not digging, and not in a boat)
    if (this.bot.pathfinder?.isMoving() && !this.bot.targetDigBlock && !this.bot.vehicle) {
      if (this.lastPos && currentPos.distanceTo(this.lastPos) < 0.25) {
        this.stuckCount++;
        if (this.stuckCount === 4) {
          // Gentle nudge: jump + sideways strafe without cancelling active GoalFollow
          console.warn("[IdleAgent] Minor obstacle detected. Jumping & strafing around...");
          const dir = Math.random() > 0.5 ? "left" : "right";
          this.bot.setControlState("jump", true);
          this.bot.setControlState(dir, true);
          setTimeout(() => {
            if (this.bot) {
              this.bot.setControlState("jump", false);
              this.bot.setControlState(dir, false);
            }
          }, 450);
        } else if (this.stuckCount >= 8) {
          console.warn("[IdleAgent] Pathfinder wedged for 16s. Resetting path cleanly...");
          this.bot.pathfinder.setGoal(null);
          this.bot.clearControlStates();
          this.stuckCount = 0;
          return;
        }
      } else {
        this.stuckCount = 0;
      }
      this.lastPos = currentPos.clone();
    } else {
      this.stuckCount = 0;
      this.lastPos = null;
    }

    // Do not interrupt active AI actions, existing pathfinder goals, or boat riding
    if (this.busy || this.bot.vehicle || this.bot.pathfinder?.goal) return;

    // 5. Autonomous Idle Behavior (Only engages when pathfinder has NO active goal)
    if (this.idleMode === "follow_master") {
      const allowed = this.permissionGuard.getAllowedPlayers();
      if (allowed.length === 0) return;

      let master = null;
      for (const name of allowed) {
        for (const pName in this.bot.players) {
          if (pName.toLowerCase() === name.toLowerCase()) {
            master = this.bot.players[pName]?.entity;
            break;
          }
        }
        if (master) break;
      }

      if (!master) return;

      const dist = currentPos.distanceTo(master.position);
      if (dist > 3.5) {
        if (this.actionExecutor) this.actionExecutor.useTravelMovements();
        this.bot.pathfinder.setGoal(new goals.GoalFollow(master, 2), true);
      }
    } else if (this.idleMode === "patrol") {
      if (!this.bot.pathfinder?.isMoving()) {
        const yaw = (Math.random() * 2 - 1) * Math.PI;
        this.bot.look(yaw, 0, false);
      }
    }
  }
}
