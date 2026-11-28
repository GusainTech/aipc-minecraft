import { clone } from "../../runtime/files.js";
import { runtimePolicies } from "../../runtime/player-app/runtime-policy.js";

export const configure_reflexes = {
  kind: "task",
  label: "Configure reflexes",
  color: "blue",
  description: "Configures automatic water support, self-preservation escapes from low air and lava (and eating carried food when hungry), and bounded defense for this session. Defense can interrupt ordinary work for a confirmed attacker or a hostile mob in close sight, using the same single action owner. It fights with a combat action that stops and flees when any stop_when condition is met, and uses the flee action for explosives such as creepers or a flee still under way. A player's hit is not answered by defense: it wakes a decision, and Aro chooses how to answer it. Sleep-together goes to bed (a free bed near, then farther, then a carried bed put down) when the server says a player lies in bed and too few do, and picks up a bed it put down once it is up. Policy, threat, control ownership, the current response (combat or flee) and results are visible in play state and trace.",
  runtimePolicies: runtimePolicies().filter(policy => ["play.reflexes", "play.self_preservation", "play.eating", "play.sleep_together", "play.defense_bounds", "play.environment_interrupts", "action.movement_safety", "action.water_exit", "action.player_travel", "action.point_arrival", "action.combat_stop_when", "action.flee", "action.combat_weapon_selection", "action.execution_bounds", "action.collect_selection", "action.craft_plan", "observation.threat_awareness"].includes(policy.id)),
  inputs: { idle_surface: { type: "boolean", default: false }, self_preservation: { type: "boolean", default: false }, defensive_combat: { type: "boolean", default: false }, sleep_together: { type: "boolean", default: false } },
  outputs: { reflexes: "object" },
  executionOutputs: ["done"],
  consumesPendingAtNext: true,
  run({ idle_surface, self_preservation, defensive_combat, sleep_together }, { play, record }) {
    return { data: { reflexes: play.configureReflexes({ idle_surface, self_preservation, defensive_combat, sleep_together }, record) }, exit: "done" };
  },
};

export const on_play_event = {
  kind: "event",
  label: "Play event",
  color: "blue",
  description: "Starts a fresh decision after a batch finishes or stops, an important game change, or a recovery retry. Successful intermediate batch steps are recorded without waking another decision. Also receives revisit timers when this pipeline has no on_revisit node. Ordinary observation sampling does not trigger it.",
  runtimePolicies: runtimePolicies().filter(policy => ["play.initiative", "play.recovery", "play.environment_interrupts"].includes(policy.id)),
  inputs: {},
  outputs: { event: "object" },
  executionOutputs: ["done"],
  coalesce: true,
  snapshotInputs: ["observation", "play"],
  subscribe({ play }, emit) { return play.subscribe(emit); },
};

export const validate_decision = {
  kind: "task",
  label: "Validate decision",
  color: "blue",
  runtimePolicies: runtimePolicies().filter(policy => policy.id === "play.environment_interrupts"),
  description: "Checks the decision against the snapshot used for its latest inference or semantic review. Expected successful action progress remains valid. Chat arriving after a semantic review is left to the next decision; other new dialogue, observations or unexpected results defer speech and actions together to a fresh flow. Lifecycle and urgent hazard changes always invalidate it.",
  inputs: { decision: "object", play: "object" },
  outputs: { decision: "object", valid: "boolean", reason: "string|null" },
  executionOutputs: ["valid", "invalid"],
  run({ decision }, { play, decisionTicket }) {
    const normalized = { ...clone(decision), activity: decision.activity ?? null, action: decision.action ?? null };
    const validation = play.validate(normalized, decisionTicket);
    if (!validation.valid) play.rejectDecision(decisionTicket, validation.reason);
    return { data: { decision: normalized, ...validation }, exit: validation.valid ? "valid" : "invalid" };
  },
};

export const apply_play_decision = {
  kind: "task",
  label: "Apply play decision",
  color: "blue",
  runtimePolicies: runtimePolicies().filter(policy => ["play.environment_interrupts", "action.movement_safety", "action.water_exit", "action.player_travel", "action.point_arrival", "action.combat_stop_when", "action.flee", "action.combat_weapon_selection", "action.execution_bounds", "action.collect_selection", "action.craft_plan"].includes(policy.id)),
  description: "Persists the current activity and sends action requests to the background runner. It rechecks validity before applying effects and does not wait for a game action to finish.",
  inputs: { decision: "object", validation: "object" },
  outputs: { applied: "boolean", should_speak: "boolean", chat: "string|null",
    revisit_after_seconds: "number|null", task_state: "object" },
  executionOutputs: ["done", "discarded"],
  async run({ decision, validation }, { play, decisionTicket, task_state }) {
    const result = validation.valid ? await play.applyDecision(decision, decisionTicket) : { applied: false };
    return { data: { applied: result.applied, should_speak: result.applied && decision.should_speak,
      chat: result.applied ? decision.chat : null,
      revisit_after_seconds: result.applied ? decision.revisit_after_seconds : null,
      task_state: result.task_state || clone(task_state) }, exit: result.applied ? "done" : "discarded" };
  },
};
