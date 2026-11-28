import pathfinderPackage from "mineflayer-pathfinder";
import { clearCombatSight, nearbyHostiles, combatSeparation, combatThreatKind, threatAwareness, exposedToMobs } from "../../observation/threat-monitor.js";
import { COMBAT_STOP_POLICY, COMBAT_WEAPON_POLICY } from "../gameplay-policy.js";

export { FleeGoal, FLEE_ROUTE, fleeStepCost } from "./flee.js";

const { goals } = pathfinderPackage;




export class MeleeSpacingGoal extends goals.Goal {
  constructor(entity, mode) { super(); this.entity = entity; this.mode = mode; this.position = entity.position.clone(); }
  band() { return this.mode === "cooldown_spacing" ? [3.75, 4.75] : [2.25, 2.85]; }
  distance(node) { return Math.hypot(node.x + 0.5 - this.position.x, node.y - this.position.y, node.z + 0.5 - this.position.z); }
  heuristic(node) { const [min,max] = this.band(), d = this.distance(node); return Math.max(min - d, 0, d - max); }
  isEnd(node) { return this.heuristic(node) === 0; }
  hasChanged() {
    if (this.entity.position.distanceTo(this.position) < 0.25) return false;
    this.position = this.entity.position.clone(); return true;
  }
  isValid() { return this.entity.isValid !== false; }
}



const RANKED_WEAPON = new RegExp(`^(${Object.keys(COMBAT_WEAPON_POLICY.material_ranks).join("|")})_(${Object.keys(COMBAT_WEAPON_POLICY.type_bonus).join("|")})$`);
export const weaponScore = item => {
  const name = item?.name || "", match = RANKED_WEAPON.exec(name);
  return match ? COMBAT_WEAPON_POLICY.material_ranks[match[1]] * COMBAT_WEAPON_POLICY.material_weight + COMBAT_WEAPON_POLICY.type_bonus[match[2]]
    : name === "trident" ? COMBAT_WEAPON_POLICY.trident_score : name === "mace" ? COMBAT_WEAPON_POLICY.mace_score : COMBAT_WEAPON_POLICY.unrecognized_score;
};
export function meleeInterval(bot) {
  const attribute = Object.entries(bot.entity?.attributes || {}).find(([name]) => /(^|[.:])attack_speed$/.test(name))?.[1];
  let speed = attribute?.value;
  if (Number.isFinite(speed)) {
    const modifiers = attribute.modifiers || [];
    for (const m of modifiers) if (m.operation === 0) speed += m.amount;
    const base = speed;
    for (const m of modifiers) if (m.operation === 1) speed += base * m.amount;
    for (const m of modifiers) if (m.operation === 2) speed *= 1 + m.amount;
  }


  const name = bot.heldItem?.name || "";
  const fallback = /_sword$/.test(name) ? 625 : /_axe$/.test(name) ? 1250 : /trident/.test(name) ? 910 : name === "mace" ? 1667 : 500;
  return Math.max(fallback, Number.isFinite(speed) && speed > 0 ? Math.ceil(1000 / speed) : fallback) + 50;
}


const STOP_WHY = { creeper: "a creeper was close", low_health: "my health was low", no_weapon: "I had no weapon in my hand",
  outnumbered: "too many hostile mobs were close to me", ranged_without_shield: "it was shooting from a distance and I had no shield" };







export async function runCombat(ctx, args, { resolve, navigation, flee, beforeStrike = null }) {
  const bot = ctx.bot, origin = bot.entity.position.clone(), initial = resolve(args.target);
  const stopWhen = [...new Set(args.stop_when || [])];
  let dead = false, strikes = 0, hits = 0, receivedDamageEvents = 0, lastStrike = 0, phase = null, shieldUp = false, unseenSince = null, routePaused = false;
  const began = Date.now(), initialHealth = bot.health, deadline = began + args.duration_ms;
  let cleanupPath = () => {}, maneuver = null, lastStopPolicy = null;
  const onDeath = entity => { if (entity === initial) dead = true; };
  const onDamage = packet => {
    if (packet.entityId === bot.entity.id) receivedDamageEvents++;
    if (packet.entityId === initial.id && packet.sourceCauseId - 1 === bot.entity.id) hits++;
  };
  bot.on("entityDead", onDeath); bot._client?.on("damage_event", onDamage);
  const shield = value => {
    value = value && bot.inventory?.slots?.[45]?.name === "shield";
    if (value === shieldUp) return;
    ctx.check(); if (value) bot.activateItem(true); else bot.deactivateItem(); shieldUp = value;
  };
  const counts = () => ({ stop_when: stopWhen, attempted_strikes: strikes, confirmed_damage_events: hits, received_damage_events: receivedDamageEvents,
    observed_target_death: dead, health_before: initialHealth, health_after: bot.health, elapsed_ms: Date.now() - began, last_phase: phase });
  const summary = (status, message, reason) => ({ status, message, details: { reason, ...counts() } });
  try {
    const shieldAvailable = () => bot.inventory?.slots?.[45]?.name === "shield";
    const rangedWithoutShield = entity => combatThreatKind(entity) === "ranged"
      && entity.position.distanceTo(bot.entity.position) > COMBAT_STOP_POLICY.ranged_without_shield_above_blocks && !shieldAvailable();
    const creeperNearby = () => threatAwareness(bot).some(value => value.name === "creeper" && value.immediate);

    const equipSkipReason = !args.equip_weapon ? "equipment_not_requested" : initial.name === "creeper" && exposedToMobs(bot) ? "selected_creeper"
      : stopWhen.includes("ranged_without_shield") && rangedWithoutShield(initial) ? "ranged_without_shield"
        : creeperNearby() ? "immediate_creeper" : null;
    const heldBeforeSelection = bot.heldItem;
    if (!equipSkipReason) {
      const weapon = (bot.inventory?.items?.() || []).filter(item => weaponScore(item) > 0).sort((a, b) => weaponScore(b) - weaponScore(a))[0];
      ctx.policy?.({ policy_id: "action.combat_weapon_selection", thresholds: COMBAT_WEAPON_POLICY,
        reason: !weapon ? "no_ranked_weapon" : weapon === bot.heldItem ? "highest_ranked_already_held" : "highest_material_and_type_score",
        before: { equip_weapon_requested: args.equip_weapon, held_item: heldBeforeSelection?.name || null },
        after: { selected_item: weapon?.name || null, selected_slot: weapon?.slot ?? null,
          score: weaponScore(weapon), equip_call_selected: !!weapon && weapon !== bot.heldItem } });
      if (weapon && weapon !== bot.heldItem) { await ctx.call(() => bot.equip(weapon, "hand")); lastStrike = Date.now(); }
    } else ctx.policy?.({ policy_id: "action.combat_weapon_selection", thresholds: COMBAT_WEAPON_POLICY, reason: equipSkipReason,
      before: { equip_weapon_requested: args.equip_weapon, held_item: heldBeforeSelection?.name || null },
      after: { selected_item: null, equip_call_selected: false } });
    const nav = navigation(ctx, { dig: "none", max_drop: 3, liquid_cost: 20 });
    let blockedManeuver = null;
    const pathUpdate = path => {
      if (!ctx.signal?.aborted && ["noPath", "timeout"].includes(path.status) && maneuver && blockedManeuver !== maneuver) {
        blockedManeuver = maneuver;
        ctx.emit({ kind: "combat_route_blocked", message: "I couldn't find a walking route for this response. I may need a different way out.", phase, maneuver });
      }
    };
    bot.on("path_update", pathUpdate);
    cleanupPath = () => bot.off("path_update", pathUpdate);
    const getAway = async (entity, reasons, enemies) => {
      shield(false); nav.setGoal(null); maneuver = null; cleanupPath(); phase = "fleeing";
      ctx.emit({ kind: "combat_phase", phase: "fleeing", reason: reasons[0], reasons, target: args.target, health: bot.health,
        nearby_hostiles: enemies.map(e => e.id), progress: { avoiding_targets: [{ entity_id: entity.id, uuid: entity.uuid || null, name: entity.name }] } });
      const fled = await flee(ctx, { target: args.target, distance: null });
      return { status: fled.status === "failed" ? "partial" : fled.status,
        message: `I stopped fighting because ${STOP_WHY[reasons[0]]}. ${fled.message}`,
        details: { reason: "fled", stop_reason: reasons[0], stop_reasons: reasons, ...counts(), last_phase: "fleeing",
          flee: fled.details, escape_assessment: fled.details?.escape_assessment ?? null } };
    };
    while (Date.now() < deadline) {
      ctx.check();
      if (dead) return summary("completed", "I saw that opponent die and stopped fighting.", "target_died");
      const entity = bot.entities?.[initial.id];
      if (!entity || entity !== initial || entity.isValid === false) return summary("partial", "I lost track of that opponent and stopped. I haven't confirmed what happened to them.", "target_lost");
      if (!(bot.health > 0)) return summary("interrupted", "I couldn't keep fighting after I died.", "not_alive");
      const distance = entity.position.distanceTo(bot.entity.position), visible = clearCombatSight(bot, entity);
      const enemies = nearbyHostiles(bot, COMBAT_STOP_POLICY.outnumbered_radius_blocks);
      const exposed = exposedToMobs(bot), creeper = exposed && (entity.name === "creeper" || creeperNearby());
      const met = { low_health: bot.health <= COMBAT_STOP_POLICY.low_health_max_hp, no_weapon: !weaponScore(bot.heldItem),
        outnumbered: enemies.length >= COMBAT_STOP_POLICY.outnumbered_min_hostiles, ranged_without_shield: rangedWithoutShield(entity) };
      const reasons = exposed ? [creeper && "creeper", ...stopWhen.filter(name => met[name])].filter(Boolean) : [];

      const policyKey = reasons.join(",");
      if (policyKey !== lastStopPolicy) {
        lastStopPolicy = policyKey;
        ctx.policy?.({ policy_id: "action.combat_stop_when", thresholds: COMBAT_STOP_POLICY, reason: reasons[0] || (exposed ? "keep_fighting" : "game_mode_cannot_be_hurt"),
          condition: { stop_when: stopWhen, met_conditions: Object.keys(met).filter(name => met[name]), stop_reasons: reasons,
            health_hp: bot.health, nearby_hostile_count: enemies.length, target_name: entity.name, target_distance_blocks: distance,
            creeper_nearby: creeper, game_mode: bot.game?.gameMode ?? null, shield_available: shieldAvailable(), held_item: bot.heldItem?.name || null },
          before: { phase }, after: { phase: reasons.length ? "fleeing" : "fighting" } });
      }
      if (reasons.length) return await getAway(entity, reasons, enemies);
      if (distance > combatSeparation(entity) + 12 || bot.entity.position.distanceTo(origin) > 32) return summary("partial", "I stopped following that fight after moving away from where it began.", "range_limit");
      if (!visible) {
        unseenSince ??= Date.now();
        if (!routePaused) { nav.setGoal(null); maneuver = null; routePaused = true; }
        shield(false);
        if (Date.now() - unseenSince >= 750) return summary("partial", "That opponent went out of sight, so I stopped chasing.", "out_of_sight");
        await ctx.sleep(100); continue;
      }
      unseenSince = null;
      if (phase !== "fighting" || routePaused) {
        phase = "fighting"; routePaused = false; blockedManeuver = null;
        ctx.emit({ kind: "combat_phase", phase, reason: "fighting", target: args.target, health: bot.health, nearby_hostiles: enemies.map(e => e.id) });
      }
      const ready = Date.now() - lastStrike >= meleeInterval(bot);
      const mayStrike = distance <= 3 && ready;
      const setManeuver = value => {
        if (value === maneuver) return;
        maneuver = value; blockedManeuver = null;
        nav.setGoal(value === "strike" ? null : new MeleeSpacingGoal(entity, value), value !== "strike");
        ctx.emit({ kind: "combat_maneuver", phase: "fighting", maneuver: value, target: args.target,
          distance: +distance.toFixed(2), cooldown_remaining_ms: Math.max(0, meleeInterval(bot) - (Date.now() - lastStrike)) });
      };
      setManeuver(mayStrike ? "strike" : ready ? "approach" : "cooldown_spacing");
      if (mayStrike) {
        shield(false);
        await ctx.call(() => bot.lookAt(entity.position.offset(0, (entity.height || 1.8) * 0.65, 0), true));
        ctx.check();
        if (dead) return summary("completed", "I saw that opponent die and stopped fighting.", "target_died");
        if (!(bot.health > 0)) return summary("interrupted", "I couldn't keep fighting after I died.", "not_alive");
        if (bot.entities?.[initial.id] !== initial || initial.isValid === false || !clearCombatSight(bot, entity)
            || entity.position.distanceTo(bot.entity.position) > 3) continue;
        beforeStrike?.(entity);
        bot.attack(entity); lastStrike = Date.now(); strikes++;
        ctx.emit({ kind: "melee_attempt", entity_id: entity.id, strikes });
        if (!dead) setManeuver("cooldown_spacing");
      } else if (maneuver !== "cooldown_spacing" && shieldAvailable() && (distance <= 4 || combatThreatKind(entity) === "ranged")) {

        await ctx.call(() => bot.lookAt(entity.position.offset(0, (entity.height || 1.8) * 0.65, 0), true));
        shield(true);
      } else shield(false);
      await ctx.sleep(100);
    }
    return summary("partial", "I finished that short response to the threat. I need to check what to do next.", "time_limit");
  } finally { cleanupPath(); bot.off("entityDead", onDeath); bot._client?.off("damage_event", onDamage); }
}
