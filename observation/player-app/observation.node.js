import { runtimePolicies } from "../../runtime/player-app/runtime-policy.js";

export const prepare_observation = {
  kind: "task",
  label: "Prepare observation",
  color: "blue",
  description: "Before an idle decision, briefly waits for a worker view matching the current pose. Active actions, chat and important game changes proceed immediately. Freezes the observation and its decision version together. Unavailable camera views remain unknown; the separate Nearby threats channel intentionally includes server-tracked positions beyond the camera and through walls. Inspect its runtime policy below.",
  runtimePolicies: runtimePolicies().filter(policy => policy.id.startsWith("observation.")),
  inputs: { timeout_ms: { type: "number", default: 750 } },
  outputs: { observation: "object", status: "string", reason: "string|null", waited_ms: "number" },
  executionOutputs: ["done"],
  async run({ timeout_ms }, context) {
    if (!Number.isFinite(timeout_ms) || timeout_ms < 0 || timeout_ms > 750)
      throw new Error("Observation preparation timeout must be between 0 and 750 milliseconds.");
    const { game, play, signal } = context;
    signal.throwIfAborted();
    if (context.hasObservationSnapshot?.()) return { data: { observation: context.observation,
      status: "skipped", reason: "already_frozen", waited_ms: 0 }, exit: "done" };
    const versions = { ...play?.versions };
    const skipReason = () => {
      if (context.trigger?.urgent || context.hasPendingUrgentEvent?.()) return "urgent_event";
      if (play?.actions?.active || play?.actions?.queue?.length) return "action_in_progress";
      if (play?.enabled && (play.closed || play.status !== "active")) return "play_unavailable";
      if (Object.keys(versions).some(key => versions[key] !== play.versions[key])) return "situation_changed";
      return null;
    };
    let observation;
    const capture = value => { observation = context.captureObservationSnapshot(value); };
    const reason = skipReason();
    if (reason || typeof game.prepareObservation !== "function") {
      capture(game.observe());
      return { data: { observation, status: "skipped", reason: reason || "preparation_unavailable", waited_ms: 0 }, exit: "done" };
    }
    const result = await game.prepareObservation({ signal, timeout_ms,
      shouldStop: () => Boolean(skipReason()), onSnapshot: capture });
    signal.throwIfAborted();
    if (!observation) throw new Error("Observation preparation did not capture its final snapshot.");
    return { data: { observation, status: result.status, reason: result.reason ?? null, waited_ms: result.waited_ms }, exit: "done" };
  },
};
