

import { THREAT_SENSING_POLICY, THREAT_MONITOR_POLICY } from "../../observation/threat-monitor.js";
import { observationSettings } from "../../observation/player-app/observation-settings.js";
import { EVIDENCE_POLICY } from "../../memory/evidence-archive.js";
import { ENVIRONMENT_POLICY, SELF_PRESERVATION_POLICY, MOVEMENT_POLICY, COMBAT_STOP_POLICY, COMBAT_WEAPON_POLICY, FLEE_POLICY, ACTION_EXECUTION_POLICY, COLLECT_POLICY, POINT_ARRIVAL_POLICY } from "../../action/gameplay-policy.js";
import { INFERENCE_RETRY_POLICY, INPUT_WINDOW_POLICY } from "../../decision/inference-policy.js";
import { CRAFT_PLAN_POLICY } from "../../action/gameplay-policy.js";
import { PLAYER_TRAVEL_POLICY } from "../../action/gameplay-policy.js";
import { WATER_EXIT_POLICY } from "../../action/gameplay-policy.js";
import { EXPERIENCE_CACHE_POLICY } from "../../memory/experience-cache.js";
import { POLICY_TEXT } from "./runtime-policy-text.js";
import { SLEEP_TOGETHER_POLICY } from "../../action/player-app/sleep-together.js";
import { EAT_POLICY } from "../../action/player-app/eat-reflex.js";




export const SCHEDULING_POLICY = Object.freeze({ first_revisit_seconds: 3, default_revisit_seconds: 15, in_bed_revisit_seconds: 300 });
export const RECOVERY_POLICY = Object.freeze({ initial_seconds: 1, multiplier: 2, exponent_limit: 6, maximum_seconds: 60 });
export const DEFENSE_POLICY = Object.freeze({
  flee_carryover_ms: 10000, explosive_rearm_ms: 5000,
  reentry_grace_ms: 5000, reentry_memory_ms: 20000,
  meaningful_approach_blocks: 2, emergency_distance_blocks: 6,
  duration_ms: 20000, timeout_ms: 22000,


  stop_when: Object.freeze([...COMBAT_STOP_POLICY.conditions]),




  chosen_first: true, chosen_first_ms: 60000,



  chosen_first_critical_hp: 5,



  chosen_first_ends_on_hit: true,
});


const text = id => POLICY_TEXT[id] ?? "";

export function runtimePolicies({ scheduling = SCHEDULING_POLICY, reflexes = { idle_surface: false, defensive_combat: false, self_preservation: false, sleep_together: false } } = {}) {
  return [
    { id: "inference.retries", label: "Additional API requests inside one decision", mode: "read_only", values: { ...INFERENCE_RETRY_POLICY },
      description: text("inference.retries") },
    { id: "inference.context_window", label: "Soft conversation input window", mode: "read_only", configured_by: "decide input_budget_tokens; Review inherits the prepared decision context", values: { ...INPUT_WINDOW_POLICY },
      description: text("inference.context_window") },
    { id: "inference.experience_cache", label: "Experimental immutable experience transport", mode: "editable",
      configured_by: "Decide experience_cache; Review inherits that decision context", values: { ...EXPERIENCE_CACHE_POLICY },
      description: text("inference.experience_cache") },
    { id: "memory.query_delivery", label: "Historical query delivery and recall", mode: "read_only", values: { ...EVIDENCE_POLICY },
      description: text("memory.query_delivery") },
    { id: "play.scheduling", label: "Decision timing", mode: "editable", configured_by: "schedule_revisit inputs",
      values: { ...scheduling },
      description: text("play.scheduling") },
    { id: "play.initiative", label: "Unscheduled flow fallback", mode: "read_only",
      values: { default_revisit_seconds: scheduling.default_revisit_seconds },
      description: text("play.initiative") },
    { id: "play.recovery", label: "Failure recovery", mode: "read_only", values: { ...RECOVERY_POLICY },
      description: text("play.recovery") },
    { id: "play.reflexes", label: "Automatic reflex ownership", mode: "editable", configured_by: "configure_reflexes inputs",
      values: { ...reflexes },
      description: text("play.reflexes") },
    { id: "play.self_preservation", label: "Self-preservation escape", mode: "read_only", configured_by: "configure_reflexes self_preservation",
      values: { ...SELF_PRESERVATION_POLICY },
      description: text("play.self_preservation") },
    { id: "play.eating", label: "Eating when hungry", mode: "read_only", configured_by: "configure_reflexes self_preservation",
      values: { ...EAT_POLICY },
      description: text("play.eating") },
    { id: "play.sleep_together", label: "Going to bed when a player does", mode: "read_only", configured_by: "configure_reflexes sleep_together",
      values: { ...SLEEP_TOGETHER_POLICY },
      description: text("play.sleep_together") },
    { id: "play.environment_interrupts", label: "Environmental decision and action interrupts", mode: "read_only", values: { ...ENVIRONMENT_POLICY },
      description: text("play.environment_interrupts") },
    { id: "action.movement_safety", label: "Movement brake and route restrictions", mode: "read_only", values: { ...MOVEMENT_POLICY },
      description: text("action.movement_safety") },
    { id: "action.water_exit", label: "Getting out of water", mode: "read_only", values: { ...WATER_EXIT_POLICY },
      description: text("action.water_exit") },
    { id: "action.point_arrival", label: "Movement arrival tolerance", mode: "read_only", values: { ...POINT_ARRIVAL_POLICY },
      description: text("action.point_arrival") },
    { id: "action.player_travel", label: "Going to a named player at any distance", mode: "read_only", values: { ...PLAYER_TRAVEL_POLICY },
      description: text("action.player_travel") },
    { id: "action.combat_stop_when", label: "Combat stop_when conditions and creeper escape", mode: "read_only", values: { ...COMBAT_STOP_POLICY },
      description: text("action.combat_stop_when") },
    { id: "action.combat_weapon_selection", label: "Combat weapon ranking and equipment bypass", mode: "read_only", values: { ...COMBAT_WEAPON_POLICY },
      description: text("action.combat_weapon_selection") },
    { id: "action.flee", label: "Running away", mode: "read_only", values: { ...FLEE_POLICY, separation: { ...THREAT_SENSING_POLICY.separation } },
      description: text("action.flee") },
    { id: "action.execution_bounds", label: "Action deadlines, batch stops and build limits", mode: "read_only", values: { ...ACTION_EXECUTION_POLICY },
      description: text("action.execution_bounds") },
    { id: "action.collect_selection", label: "Bounded alternative resource candidates and drop pickup wait", mode: "read_only", values: { ...COLLECT_POLICY },
      description: text("action.collect_selection") },
    { id: "action.craft_plan", label: "Craft plan from recipe data", mode: "read_only", values: { ...CRAFT_PLAN_POLICY },
      description: text("action.craft_plan") },
    { id: "play.defense_bounds", label: "Defense timing and reentry", mode: "read_only", values: { ...DEFENSE_POLICY },
      description: text("play.defense_bounds") },
    { id: "observation.threat_awareness", label: "Nearby threat awareness beyond the camera", mode: "read_only",
      configured_by: "Observation settings > Nearby threats controls model input; configure_reflexes controls automatic defense independently",
      values: { ...THREAT_SENSING_POLICY, ...THREAT_MONITOR_POLICY },
      description: text("observation.threat_awareness") },
    { id: "observation.entity_queries", label: "Entity inspection and search source", mode: "read_only",
      values: { input_source: "Mineflayer bot.entities", camera_required: false, hearing_required: false,
        entity_inspection: "tracked entity identity, position, velocity, dimensions, health, metadata, equipment and passengers",
        entity_search: "valid tracked entities within the requested radius, nearest first, bounded by the requested limit" },
      description: text("observation.entity_queries") },
  ];
}



export function observationPolicyTrace(observation) {
  if (!observation?.threat_awareness && !Array.isArray(observation?.nearby_threats)) return null;
  const threats = observation.nearby_threats || [];
  const enabled = observationSettings(observation.observation_settings || {}).nearby_threats;
  return { kind: "observation_policy_applied", policy_id: "observation.threat_awareness",
    policy: { ...THREAT_SENSING_POLICY, ...THREAT_MONITOR_POLICY },
    reason: enabled ? "nearby_threats_enabled" : "nearby_threats_disabled",
    before: { total: observation.threat_awareness?.total ?? threats.length, returned: threats.length,
      omitted: observation.threat_awareness?.omitted ?? 0, targets: threats },
    after: { enabled, returned: enabled ? threats.length : 0, entity_ids: enabled ? threats.map(value => value.entity_id) : [] },
  };
}

export function validateSchedulingPolicy(value) {
  for (const key of Object.keys(SCHEDULING_POLICY)) {
    const minimum = key === "in_bed_revisit_seconds" ? 0 : 1;
    if (!Number.isFinite(value[key]) || value[key] < minimum || value[key] > 86400)
      throw new Error(`${key} must be a finite number between ${minimum} and 86400 seconds.`);
  }
  return { first_revisit_seconds: value.first_revisit_seconds, default_revisit_seconds: value.default_revisit_seconds,
    in_bed_revisit_seconds: value.in_bed_revisit_seconds };
}
