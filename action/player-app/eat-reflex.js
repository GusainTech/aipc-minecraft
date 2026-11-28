




























export const EAT_POLICY = Object.freeze({

  start_hunger_points: 14,


  hurt_below_health_hp: 14,
  hurt_start_hunger_points: 17,

  fill_hunger_points: 18,
  max_items_per_meal: 4,


  last_resort_hunger_points: 6,
  last_resort: Object.freeze(["rotten_flesh", "chicken"]),


  never_eat: Object.freeze(["spider_eye", "poisonous_potato", "pufferfish", "chorus_fruit", "suspicious_stew",
    "golden_apple", "enchanted_golden_apple", "golden_carrot"]),

  threat_clear_blocks: 12,

  pause_actions: Object.freeze(["move", "move_xz", "follow", "surface", "dig_down"]),

  no_meal_before: Object.freeze(["combat", "flee", "shield", "consume", "control"]),

  pauses_per_action: 3,
  consume_timeout_ms: 8000,

  retry_ms: 15000,
});
export const EAT_ORIGIN = "eat";
const CLIMBABLE = /^(ladder|vine|weeping_vines|weeping_vines_plant|twisting_vines|twisting_vines_plant|cave_vines|cave_vines_plant|scaffolding)$/;
const finite = Number.isFinite;
const blockName = value => typeof value === "string" ? value : value?.name ?? null;


export function foodValues(registry) {
  return Object.fromEntries(Object.entries(registry?.foodsByName || {})
    .filter(([, food]) => finite(food?.foodPoints))
    .map(([name, food]) => [name, { points: food.foodPoints, saturation: finite(food.saturation) ? food.saturation : 0 }]));
}

export const startHunger = (health, policy = EAT_POLICY) =>
  finite(health) && health < policy.hurt_below_health_hp ? policy.hurt_start_hunger_points : policy.start_hunger_points;



export function edibleFood(counts, foods, hunger, policy = EAT_POLICY) {
  return Object.entries(counts || {})
    .filter(([name, count]) => count > 0 && foods?.[name] && !policy.never_eat.includes(name)
      && (!policy.last_resort.includes(name) || hunger <= policy.last_resort_hunger_points))
    .map(([name, count]) => ({ name, count, ...foods[name] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}





export function chooseFood({ counts, foods, hunger, saturation = 0 }, policy = EAT_POLICY) {
  let best = null;
  for (const food of edibleFood(counts, foods, hunger, policy)) {
    const after = Math.min(20, hunger + food.points), gained = after - hunger, wasted = food.points - gained;
    const before = Math.max(0, finite(saturation) ? saturation : 0);
    const saturationGained = Math.max(0, Math.min(after, before + food.saturation) - before);
    const lastResort = policy.last_resort.includes(food.name);
    const score = gained + saturationGained - 2 * wasted - (lastResort ? 100 : 0);
    if (!best || score > best.score) best = { name: food.name, points: food.points, saturation: food.saturation, score: +score.toFixed(2), last_resort: lastResort };
  }
  return best;
}



export function planMeal({ counts, foods, hunger, saturation = 0 }, policy = EAT_POLICY) {
  const left = { ...counts }, bites = [];
  let food = hunger, sat = finite(saturation) ? saturation : 0;
  while (bites.length < policy.max_items_per_meal && (bites.length === 0 || food < policy.fill_hunger_points)) {
    const choice = chooseFood({ counts: left, foods, hunger: food, saturation: sat }, policy);
    if (!choice) break;
    bites.push(choice);
    left[choice.name]--;
    const after = Math.min(20, food + choice.points);
    sat = Math.min(after, sat + choice.saturation);
    food = after;
  }
  return { bites, hunger_after: food };
}

export const consumeRequest = (name, policy = EAT_POLICY) => ({ name: "consume", args: { item: { slot: null, name }, timeout_ms: policy.consume_timeout_ms } });





export function bodyBusy(observation) {
  const self = observation?.self, motion = self?.motion || {};
  if (self?.is_alive === false) return "not_alive";
  if (["creative", "spectator"].includes(self?.game_mode)) return "game_mode";
  if (motion.in_lava === true) return "in_lava";
  if (motion.in_water === true) return "in_water";
  if (motion.on_fire === true) return "on_fire";
  if (self?.view?.pose === "sleeping") return "in_bed";
  if (motion.on_ground !== true) return CLIMBABLE.test(blockName(observation?.world?.body_blocks?.feet_point_block) || "") ? "climbing" : "not_on_ground";
  return null;
}

export const nearestThreat = (observation, policy = EAT_POLICY) => (observation?.nearby_threats || [])
  .filter(threat => finite(threat?.distance) && threat.distance <= policy.threat_clear_blocks)
  .sort((a, b) => a.distance - b.distance)[0] ?? null;









export function hungerWarning({ hunger, health, counts, foods, difficulty, gameMode }, policy = EAT_POLICY) {
  if (!finite(hunger) || difficulty === "peaceful" || ["creative", "spectator"].includes(gameMode) || hunger >= policy.fill_hunger_points) return null;
  const carried = edibleFood(counts, foods, hunger, policy), points = carried.reduce((sum, food) => sum + food.points * food.count, 0);
  const bar = `${hunger}/20 hunger points`, lastResortOnly = !carried.length && edibleFood(counts, foods, 0, policy).length > 0;
  if (lastResortOnly)
    return `You carry only last-resort food (${bar}): the reflex saves it for ${policy.last_resort_hunger_points} hunger points or less.`;
  if (!carried.length) return `You carry no food (${bar}): the reflex cannot eat until you carry some.`;
  if (hunger <= startHunger(health, policy)) return `Hungry (${bar}): you eat your carried food by yourself once no hostile mob is near (${points} hunger points' worth left).`;
  return points < 20 ? `Your carried food is worth ${points} hunger points (${bar}).` : null;
}



export class EatReflex {
  constructor(runtime, policy = EAT_POLICY) {
    this.runtime = runtime;
    this.policy = policy;

    this.episode = null;
    this.retryAt = 0;
    this.last = null;
    this.blockedReason = null;
  }

  state(observation) {
    const values = this.runtime.game.foodValues?.();
    const hunger = observation?.self?.hunger_bar?.filled, counts = observation?.self?.inventory?.counts;
    if (!values?.foods || !finite(hunger) || !counts) return null;
    return { hunger, health: observation.self.health_points ?? null, saturation: values.saturation ?? 0, counts, foods: values.foods };
  }

  due(observation) {
    const runtime = this.runtime, now = runtime.clock.now();
    if (!runtime.reflexPolicy.self_preservation) return { blocked: "disabled" };
    if (!runtime.canDecide()) return { blocked: "play_unavailable" };
    if (!runtime.catalog().some(action => action.name === "consume")) return { blocked: "no_consume_action" };
    if (observation?.world?.difficulty === "peaceful") return { blocked: "peaceful" };
    const state = this.state(observation);
    if (!state) return { blocked: "hunger_unknown" };
    if (this.episode && state.hunger >= this.policy.fill_hunger_points) this.close("filled", state);
    const hungry = state.hunger <= startHunger(state.health, this.policy) || this.episode && state.hunger < this.policy.fill_hunger_points;
    if (!hungry) return { blocked: "not_hungry" };
    const meal = planMeal(state, this.policy);
    if (!meal.bites.length) { if (this.episode) this.close("no_food", state); return { blocked: "no_food", state }; }
    if (now < this.retryAt) return { blocked: "retry_wait", state };
    const body = bodyBusy(observation);
    if (body) return { blocked: body, state };
    const threat = nearestThreat(observation, this.policy);
    if (threat) return { blocked: "hostile_near", state, threat: { name: threat.name, distance: threat.distance } };
    if (runtime.defenseThreat?.immediate === true) return { blocked: "threat", state };
    if (runtime.recentFlee()) return { blocked: "recent_flee", state };
    this.episode ||= { opened_at: new Date(now).toISOString(), hunger: state.hunger, health: state.health };
    return { meal, state };
  }
  close(reason, state) {
    this.runtime.log({ kind: "play_policy_applied", policy_id: "play.eating", phase: "ended", reason,
      condition: { hunger: state?.hunger ?? null, health: state?.health ?? null }, before: { episode: this.episode }, after: { episode: null } });
    this.episode = null;
  }
  note(due, phase) {
    const reason = due.blocked ?? null;
    if (reason === this.blockedReason || ["disabled", "not_hungry", "hunger_unknown", "play_unavailable"].includes(reason) && !this.episode) { this.blockedReason = reason; return; }
    this.blockedReason = reason;
    if (reason) this.runtime.log({ kind: "play_policy_applied", policy_id: "play.eating", phase: "deferred", reason, thresholds: this.policy,
      condition: { hunger: due.state?.hunger ?? null, health: due.state?.health ?? null, threat: due.threat ?? null, at: phase } });
  }
  started(due, how, action = null) {
    this.blockedReason = null;
    this.runtime.log({ kind: "play_policy_applied", policy_id: "play.eating", phase: "meal_started", reason: how, thresholds: this.policy,
      condition: { hunger: due.state.hunger, health: due.state.health, saturation: due.state.saturation, action: action ? { id: action.id, name: action.name } : null },
      after: { bites: due.meal.bites, hunger_after: due.meal.hunger_after } });
  }


  mealFor(action, { paused = false, continuing = false } = {}) {
    if (!action || this.policy.no_meal_before.includes(action.name)
      || ["defensive_combat", "self_preservation", EAT_ORIGIN].includes(action.origin)) return null;
    const observation = this.runtime.game.observe?.();
    const due = this.due(observation);
    if (!due.meal) { this.note(due, paused ? "resume" : "start"); return null; }
    if (!continuing) this.started(due, paused ? "paused_action" : "before_action", action);
    return { requests: due.meal.bites.map(bite => consumeRequest(bite.name, this.policy)) };
  }

  eaten(action, receipts) {
    const ate = receipts.filter(value => value.status === "completed");
    this.last = { at: new Date(this.runtime.clock.now()).toISOString(), action_id: action?.id ?? null, items: ate.map(value => value.item),
      hunger_before: receipts[0]?.food_before ?? null, hunger_after: receipts.at(-1)?.food_after ?? null };

    const failed = !ate.length && receipts.some(value => value.status !== "interrupted");
    if (failed) this.retryAt = this.runtime.clock.now() + this.policy.retry_ms;
    this.runtime.log({ kind: "play_policy_applied", policy_id: "play.eating", phase: "meal_finished", reason: ate.length ? "ate" : failed ? "ate_nothing" : "interrupted",
      condition: { action_id: action?.id ?? null }, after: { receipts, retry_at: failed ? new Date(this.retryAt).toISOString() : null } });
  }

  observed(observation) {
    const actions = this.runtime.actions, active = actions.active;
    if (active && (active.status !== "running" || active.origin === EAT_ORIGIN || !this.policy.pause_actions.includes(active.name)
      || ["defensive_combat", "self_preservation"].includes(active.origin) || (active.pauses || 0) >= this.policy.pauses_per_action)) return;
    if (!active && actions.queue.length) return;
    const due = this.due(observation);
    if (!due.meal) { this.note(due, active ? "pause" : "idle"); return; }
    if (active) {
      if (actions.pauseForMeal(active, "hungry")) this.runtime.log({ kind: "play_policy_applied", policy_id: "play.eating", phase: "pause_requested",
        reason: "hungry", condition: { hunger: due.state.hunger, health: due.state.health, action: { id: active.id, name: active.name } } });
      return;
    }
    this.started(due, "idle");


    actions.enqueue([consumeRequest(due.meal.bites[0].name, this.policy)], { origin: EAT_ORIGIN });
  }

  finished(outcome) {
    if (outcome.origin !== EAT_ORIGIN) return;
    const details = outcome.details || {};
    this.last = { at: outcome.finished_at, action_id: outcome.id, items: outcome.status === "completed" ? [outcome.args?.item?.name] : [],
      hunger_before: details.food_before ?? null, hunger_after: details.food_after ?? null };
    if (!["completed", "interrupted"].includes(outcome.status)) this.retryAt = this.runtime.clock.now() + this.policy.retry_ms;
    if (outcome.status === "completed") queueMicrotask(() => {
      try { this.observed(this.runtime.game.observe?.()); } catch (error) { this.runtime.onError(error); }
    });
  }
  snapshot() {
    return { enabled: this.runtime.reflexPolicy.self_preservation, eating: this.episode !== null, deferred: this.blockedReason, last_meal: this.last ? { ...this.last } : null };
  }
}
