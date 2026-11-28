import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { clone, errorInfo, isObject } from "../../runtime/files.js";
import { systemClock } from "../../conversation/conversation.js";
import { PlayExperience, compactOutcome, isQuery } from "../../memory/player-app/play-experience.js";
import { activityContext } from "../../memory/player-app/personal-changes.js";
import { combatSeparation, THREAT_SENSING_POLICY, THREAT_MONITOR_POLICY } from "../../observation/threat-monitor.js";
import { ACTION_CATALOG, LOCAL_ACTION_NAMES } from "../catalog.js";
import { EVIDENCE_POLICY } from "../../memory/evidence-archive.js";
import { SCHEDULING_POLICY, RECOVERY_POLICY, DEFENSE_POLICY, runtimePolicies, validateSchedulingPolicy } from "../../runtime/player-app/runtime-policy.js";
import { ENVIRONMENT_POLICY, ACTION_EXECUTION_POLICY, SELF_PRESERVATION_POLICY, OWN_ITEM_POLICY } from "../gameplay-policy.js";
import { pickUpRequest } from "../../memory/player-app/own-items.js";
import { OWN_ITEM_PICKUP_ORIGIN, pickupsBeforeLeaving, movementDestination } from "./own-item-pickup.js";
import { SLEEP_TOGETHER_POLICY, othersAsleep, daytime, sleepRequest, ownBedPickup } from "./sleep-together.js";
import { followsPlannedFall, PLANNED_COLUMN_REACH_BLOCKS } from "./fall-check.js";
import { EatReflex, EAT_ORIGIN } from "./eat-reflex.js";
import { crossesDimension } from "./portal-travel.js";
import { setMyName } from "./my-name.js";

const DEFAULT_REVISIT_SECONDS = SCHEDULING_POLICY.default_revisit_seconds;



const IN_BED_REVISIT_SECONDS = SCHEDULING_POLICY.in_bed_revisit_seconds;
const FIRST_REVISIT_SECONDS = SCHEDULING_POLICY.first_revisit_seconds;
const RESULT_LIMIT = 16;

const FALLING_BLOCK = /^(sand|red_sand|suspicious_sand|gravel|suspicious_gravel)$|_concrete_powder$/;
const ORDINARY_DROP_BLOCKS = ENVIRONMENT_POLICY.ordinary_drop_blocks;
const FLEE_CARRYOVER_MS = DEFENSE_POLICY.flee_carryover_ms;
const EXPLOSIVE_REARM_MS = DEFENSE_POLICY.explosive_rearm_ms;
const DEFENSE_REENTRY_GRACE_MS = DEFENSE_POLICY.reentry_grace_ms;


const DEFENSE_REENTRY_MEMORY_MS = DEFENSE_POLICY.reentry_memory_ms;
const DEFENSE_APPROACH_BLOCKS = DEFENSE_POLICY.meaningful_approach_blocks;
const DEFENSE_EMERGENCY_BLOCKS = DEFENSE_POLICY.emergency_distance_blocks;
const TERMINAL_STATUSES = new Set(["completed", "partial", "interrupted", "failed", "unknown"]);
const MODES = new Set(["keep", "start", "queue", "replace", "stop"]);
const stamp = clock => new Date(clock.now()).toISOString();
const healthBand = value => value <= ENVIRONMENT_POLICY.health_band_upper_hp[0] ? 0
  : value <= ENVIRONMENT_POLICY.health_band_upper_hp[1] ? 1 : value <= ENVIRONMENT_POLICY.health_band_upper_hp[2] ? 2 : 3;
const oxygenBand = value => !Number.isFinite(value) || value < 0 || value > ENVIRONMENT_POLICY.oxygen_capacity ? null
  : value === ENVIRONMENT_POLICY.oxygen_band_upper_points[0] ? 0
    : value <= ENVIRONMENT_POLICY.oxygen_band_upper_points[1] ? 1 : value <= ENVIRONMENT_POLICY.oxygen_band_upper_points[2] ? 2 : 3;
const actionPolicyState = runner => ({
  active: runner.active ? { id: runner.active.id, name: runner.active.name, status: runner.active.status,
    cancel_reason: runner.active.cancel_reason || null } : null,
  queued_actions: runner.queue.map(action => ({ id: action.id, name: action.name })),
});


const breathPlanSummary = plan => plan ? { submerged: plan.submerged, options: clone(plan.options), chosen: plan.chosen ? {
  tactic: plan.chosen.tactic, seconds: plan.chosen.seconds, goal: clone(plan.chosen.route?.goal ?? plan.chosen.dig?.goal ?? plan.chosen.pocket?.goal ?? null),
  route: plan.chosen.route ? clone(plan.chosen.route.route.slice(0, 32)) : null,
  dig: plan.chosen.dig ? { position: clone(plan.chosen.dig.position), name: plan.chosen.dig.name, posture: plan.chosen.dig.posture,
    dig_seconds: plan.chosen.dig.dig_seconds, tool: clone(plan.chosen.dig.tool) } : null,
  pocket: plan.chosen.pocket ? { position: clone(plan.chosen.pocket.position), method: plan.chosen.pocket.method, material: plan.chosen.pocket.material,
    stand_y: plan.chosen.pocket.stand_y, dig_seconds: plan.chosen.pocket.dig_seconds, tool: clone(plan.chosen.pocket.tool) } : null } : null } : null;
const threatKey = target => JSON.stringify([target?.entity_id, target?.uuid]);
const sameThreat = (a, b) => typeof a?.uuid === "string" && a.uuid.length > 0
  && a.uuid === b?.uuid && a.entity_id === b?.entity_id;
const threatKeys = targets => Array.isArray(targets) && targets.length > 0
  && targets.every(target => Number.isSafeInteger(target?.entity_id) && typeof target?.uuid === "string" && target.uuid.length > 0)
  ? [...new Set(targets.map(threatKey))] : null;
const fleeKey = posture => typeof posture?.episode_id === "string" && Number.isSafeInteger(posture.evidence_revision)
  ? `${posture.episode_id}:${posture.evidence_revision}` : null;



const MODEL_HIDDEN_KEYS = new Set(["diagnostics", "stack", "raw_error", "exception", "session_id", "first_session_id",
  "last_session_id", "actor_name", "first_actor_name", "last_actor_name", "state_id", "query_key"]);
function modelValue(value) {
  if (Array.isArray(value)) return value.map(modelValue);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !MODEL_HIDDEN_KEYS.has(key))
    .map(([key, item]) => [key, modelValue(item)]));
}

function withoutEventIds(experience) {
  if (Array.isArray(experience?.events)) experience.events = experience.events.map(({ id, ...event }) => event);
  return experience;
}
const modelExperience = experience => withoutEventIds(modelValue(experience));



export class ActionRunner {
  constructor({ adapter = () => null, clock = systemClock, onChange = () => {}, record = () => {}, onError = () => {}, canRecall = () => false,
    beforeStart = () => null, meal = () => null, mealEaten = () => {} } = {}) {
    Object.assign(this, { getAdapter: adapter, clock, onChange, record, onError, canRecall, beforeStart, meal, mealEaten });
    this.prepared = new WeakSet();
    this.active = null;
    this.queue = [];
    this.results = [];
    this.unreadQueryIds = new Set();
    this.stopped = false;
    this.shutdownController = new AbortController();
    this.releasePending = Promise.resolve();
  }
  log(event) { Promise.resolve(this.record(event)).catch(this.onError); }
  publicAction(action) {
    if (!action) return null;
    const { controller, completion, adapter, run, ...value } = action;
    return clone(value);
  }
  snapshot() {
    return { active: this.publicAction(this.active), queue: this.queue.map(action => this.publicAction(action)),
      results: clone(this.results) };
  }
  changed(kind, action = null, report = null) { this.onChange(kind, this.publicAction(action), report && clone(report)); }
  retainOutcome(outcome) {
    this.latestOutcomeId = outcome.id;
    if (isQuery(outcome)) {
      this.latestQueryId = outcome.id;
      this.unreadQueryIds.add(outcome.id);
    }
    this.results.push(outcome);
    this.compactReadResults();
  }
  compactReadResults() {
    this.results = this.results.map(value => {



      if (EVIDENCE_POLICY.compact_acknowledged_query_only_if_durably_archived && isQuery(value)
        && !this.unreadQueryIds.has(value.id) && value.evidence_id && this.canRecall(value.evidence_id)) {
        const compact = compactOutcome(value);
        if (!value.details?.query_summary) this.log({ kind: "memory_query_compacted", policy_id: "memory.query_delivery",
          action_id: value.id, evidence_id: value.evidence_id, acknowledged: true, original_preserved: true,
          original_characters: JSON.stringify(value).length, delivered_characters: JSON.stringify(compact).length });
        return compact;
      }
      return value.id === this.latestQueryId || value.id === this.latestOutcomeId || this.unreadQueryIds.has(value.id)
        ? value : compactOutcome(value);
    });
    while (this.results.length > RESULT_LIMIT) {
      const index = this.results.findIndex(value => value.id !== this.latestQueryId && value.id !== this.latestOutcomeId && !this.unreadQueryIds.has(value.id));


      if (index < 0) break;
      this.results.splice(index, 1);
    }
  }
  consumeQueryResults(captured, decision = {}) {
    const consumed = [];
    for (const receipt of captured || []) {
      const current = this.results.find(value => value.id === receipt?.id);


      if (!this.unreadQueryIds.has(receipt?.id) || !current || !isQuery(current)
        || !isDeepStrictEqual(modelValue(current), receipt)) continue;
      this.unreadQueryIds.delete(receipt.id);
      consumed.push(receipt.id);
    }
    if (consumed.length) {
      this.compactReadResults();
      this.log({ kind: "play_queries_consumed", query_ids: consumed, latest_query_id: this.latestQueryId, ...clone(decision) });
      this.changed("queries_consumed");
    }
    return consumed;
  }

  enqueue(requests, { origin = null, activity_context = null } = {}) {
    if (this.stopped) return false;



    const actions = this.batch(requests, { origin, activity_context });
    for (const action of actions) {
      this.queue.push(action);
      this.log({ kind: "play_action_queued", action: this.publicAction(action) });
      this.changed("queued", action);
    }
    this.pump();
    return actions[0]?.batch_id ?? false;
  }
  batch(requests, { origin = null, activity_context = null } = {}) {
    const batchId = randomUUID();
    return requests.map((request, batchIndex) => ({ id: randomUUID(), name: request.name, args: clone(request.args || {}),
      batch_id: batchId, batch_index: batchIndex, batch_size: requests.length,
      ...(origin ? { origin } : {}),
      ...(activityContext(activity_context) ? { activity_context: activityContext(activity_context) } : {}),
      status: "queued", phase: null, progress: null, queued_at: stamp(this.clock), started_at: null }));
  }



  prepare(action) {
    if (this.prepared.has(action)) return false;
    this.prepared.add(action);
    let first;
    try { first = this.beforeStart(this.publicAction(action), this.queue.slice(1).map(value => this.publicAction(value))); }
    catch (error) { this.onError(error); return false; }
    if (!first?.requests?.length) return false;
    const actions = this.batch(first.requests, { origin: first.origin, activity_context: action.activity_context });
    for (const value of actions) this.prepared.add(value);
    this.queue.unshift(...actions);
    for (const value of actions) {
      this.log({ kind: "play_action_queued", action: this.publicAction(value), before_action_id: action.id });
      this.changed("queued", value);
    }
    return true;
  }
  settleBatch(action, result) {
    const pending = this.queue.filter(value => value.batch_id === action.batch_id);
    const stopped = result.status !== ACTION_EXECUTION_POLICY.batch_continue_status;
    const batch = { id: action.batch_id, index: action.batch_index, size: action.batch_size,
      status: stopped ? "stopped" : pending.length ? "continuing" : "completed",
      remaining_count: stopped ? 0 : pending.length };
    if (stopped && pending.length) {
      this.log({ kind: "play_policy_applied", policy_id: "action.execution_bounds", thresholds: ACTION_EXECUTION_POLICY,
        reason: "non_completed_step_stops_batch", action_id: action.id,
        condition: { status: result.status, batch_id: action.batch_id },
        before: { pending_action_ids: pending.map(value => value.id), pending_count: pending.length },
        after: { remaining_count: 0, unstarted_action_ids: pending.map(value => value.id) } });
      this.queue = this.queue.filter(value => value.batch_id !== action.batch_id);
      batch.message = "I haven't tried the remaining steps in that sequence because this step didn't finish as planned.";
      batch.unstarted_actions = pending.map(value => ({ id: value.id, name: value.name, args: clone(value.args),
        status: "not_started", blocked_by: action.id }));
      this.log({ kind: "play_action_batch_stopped", batch: clone(batch), trigger_action_id: action.id,
        trigger_status: result.status });
    }
    return batch;
  }
  pump() {
    if (this.stopped || this.active || !this.queue.length) return;
    this.prepare(this.queue[0]);
    const action = this.queue.shift();
    action.controller = new AbortController();
    action.adapter = this.getAdapter();
    action.status = "running";
    action.started_at = stamp(this.clock);
    this.active = action;
    this.log({ kind: "play_action_started", action: this.publicAction(action) });
    this.changed("started", action);
    action.completion = this.execute(action);

    action.completion.catch(this.onError);
  }
  async execute(action) {
    let result;
    const meals = [];
    try {
      if (!action.adapter?.execute) {
        result = { status: "failed", message: "I can't perform that action with the game connection available right now." };
      } else for (;;) {


        const eating = this.eatFirst(action, meals);
        if (eating) await eating;

        action.run = new AbortController();
        result = await action.adapter.execute({ name: action.name, args: clone(action.args) }, {
          signal: AbortSignal.any([action.controller.signal, action.run.signal]), origin: action.origin ?? null,
          batch: { id: action.batch_id, index: action.batch_index, size: action.batch_size },
          report: update => {
            if (this.active !== action || action.controller.signal.aborted || action.run.signal.aborted) return;


            if (update?.kind === "action_policy_applied") {
              const { kind, ...policy } = clone(update);
              this.log({ kind: "play_policy_applied", action_id: action.id, name: action.name, ...policy });
              return;
            }
            if (isObject(update)) {
              if (typeof update.phase === "string") action.phase = update.phase;
              if (update.progress !== undefined) action.progress = clone(update.progress);
              if (typeof update.message === "string") action.message = update.message;
            }
            this.log({ kind: "play_action_progress", action: this.publicAction(action), report: clone(update) });
            this.changed("progress", action, update);
          },
        });
        if (!action.run.signal.aborted || action.controller.signal.aborted || result?.status === "completed") break;
        this.log({ kind: "play_action_paused", action: this.publicAction(action), reason: action.pause_reason ?? null, run_result: clone(result) });
        await this.settled(action.adapter);
      }
      if (!isObject(result) || !TERMINAL_STATUSES.has(result.status) || typeof result.message !== "string")
        throw new Error("The action adapter returned an invalid result.");
      if (action.controller.signal.aborted && result.status === "completed")
        result = { status: "unknown", message: "I stopped that action, but couldn't confirm whether its last step finished." };
      const ate = meals.filter(meal => meal.status === "completed").map(meal => meal.item);
      if (meals.length) result = { ...result, details: { ...result.details, meals: clone(meals) },
        ...(ate.length ? { message: `${result.message} I also stopped to eat (${ate.join(", ")}) because I was hungry.` } : {}) };
    } catch (error) {
      this.log({ kind: "play_action_error", action: this.publicAction(action), error: errorInfo(error) });
      result = action.controller.signal.aborted
        ? { status: "interrupted", message: "I stopped that action before its result could be confirmed." }
        : { status: "unknown", message: "I couldn't finish that action, and its result hasn't been confirmed." };
    }


    const cleanup = await this.release(action.adapter);
    const batch = this.settleBatch(action, result);
    const outcome = { id: action.id, name: action.name, args: clone(action.args), ...clone(result),
      batch,
      ...(batch.message ? { message: `${result.message} ${batch.message}` } : {}),
      ...(action.origin ? { origin: action.origin } : {}),
      ...(action.activity_context ? { activity_context: clone(action.activity_context) } : {}),
      started_at: action.started_at, finished_at: stamp(this.clock),
      ...(action.cancel_reason ? { cancel_reason: action.cancel_reason } : {}) };
    this.retainOutcome(outcome);
    const settling = cleanup?.settled === false;
    if (settling) {
      action.status = "cancelling";
      action.phase = "awaiting_previous_action";
    } else if (this.active === action) this.active = null;
    this.log({ kind: result.status === "interrupted" ? "play_action_cancelled"
      : result.status === "failed" || result.status === "unknown" ? "play_action_failed" : "play_action_completed", outcome });
    this.changed("result", outcome);
    if (settling) {


      if (typeof action.adapter?.whenIdle !== "function") return outcome;
      try { await action.adapter.whenIdle({ signal: this.shutdownController.signal }); }
      catch (error) {
        if (!this.stopped) this.log({ kind: "play_action_cleanup_failed", action: this.publicAction(action), error: errorInfo(error) });
        return outcome;
      }

      const abandoned = action.adapter.abandonedCalls?.();
      if (abandoned) this.log({ kind: "play_action_calls_abandoned", policy_id: "action.execution_bounds", action: this.publicAction(action),
        abandoned: clone(abandoned), thresholds: { settle_abandon_ms: ACTION_EXECUTION_POLICY.settle_abandon_ms } });
      if (this.active === action) this.active = null;
      this.changed("settled", action);
    }
    this.pump();
    return outcome;
  }


  pauseForMeal(action, reason) {
    if (this.active !== action || action.status !== "running" || !action.run || action.run.signal.aborted
      || action.controller.signal.aborted) return false;
    action.pause_reason = reason;
    action.pauses = (action.pauses || 0) + 1;
    action.run.abort(new Error(reason));
    return true;
  }


  async settled(adapter) {
    if (adapter?.busy && typeof adapter.whenIdle === "function")
      await adapter.whenIdle({ signal: this.shutdownController.signal });
  }
  eatFirst(action, meals) {
    let meal = null;
    try { meal = this.meal(this.publicAction(action), { paused: (action.pauses || 0) > 0 }); }
    catch (error) { this.onError(error); }
    if (!meal?.requests?.length || action.controller.signal.aborted) return;
    return this.eatMeal(action, meal, meals);
  }
  async eatMeal(action, meal, meals) {
    const phase = action.phase, receipts = [];
    action.phase = "eating";
    this.changed("meal", action);
    for (let bite = 0; bite < meal.requests.length; bite++) {


      const request = bite === 0 ? meal.requests[0]
        : this.meal(this.publicAction(action), { paused: (action.pauses || 0) > 0, continuing: true })?.requests?.[0];
      if (!request) break;
      const outcome = await action.adapter.execute(clone(request), { signal: action.controller.signal, origin: "eat", batch: null, report: () => {} });
      const details = isObject(outcome?.details) ? outcome.details : {};
      receipts.push({ item: request.args?.item?.name ?? null, status: outcome?.status ?? "unknown", message: outcome?.message ?? null,
        food_before: details.food_before ?? null, food_after: details.food_after ?? null });
      await this.settled(action.adapter);
      if (outcome?.status !== "completed" || action.controller.signal.aborted) break;
    }
    meals.push(...receipts);
    action.phase = phase;
    try { this.mealEaten(this.publicAction(action), clone(receipts)); } catch (error) { this.onError(error); }
    this.log({ kind: "play_action_meal", action: this.publicAction(action), receipts: clone(receipts) });
    this.changed("meal", action);
  }
  async release(adapter = this.active?.adapter || this.getAdapter()) {
    try { return await adapter?.release?.(); }
    catch (error) {
      this.log({ kind: "play_action_cleanup_failed", error: errorInfo(error) });
      this.onError(error);
      return { settled: false };
    }
  }
  cancel(reason = "The action was stopped.", { clearQueue = true, keepActive = false } = {}) {
    if (clearQueue && this.queue.length) {
      const removed = this.queue.splice(0);
      this.log({ kind: "play_queue_cleared", reason, actions: removed.map(action => this.publicAction(action)) });
      this.changed("queue_cleared");
    }
    if (keepActive) return;
    const action = this.active;
    if (!action) return this.release();
    if (action.controller.signal.aborted) return this.releasePending;
    action.cancel_reason = reason;
    action.status = "cancelling";
    action.phase = "releasing_controls";
    action.controller.abort(new Error(reason));
    this.log({ kind: "play_action_cancel_requested", action: this.publicAction(action), reason });
    this.changed("cancelling", action);
    this.releasePending = this.release(action.adapter).then(receipt => {
      if (this.active === action && receipt?.settled === false) {
        action.phase = "awaiting_previous_action";
        this.changed("cancelling", action);
      }
      return receipt;
    });
    return this.releasePending;
  }
  replace(requests, reason, options) {
    this.cancel(reason);
    return this.enqueue(requests, options);
  }
  async stop(reason = "The game session ended.") {
    this.stopped = true;
    this.shutdownController.abort();
    await this.cancel(reason);


    await this.releasePending;
  }
}

export class PlayRuntime {
  constructor({ game, conversation, clock = systemClock, enabled = true, record = () => {}, onChange = () => {},
    onError = () => {}, persistTaskState = async () => {}, getTaskState = () => ({}),
    persistPersonalChanges = async () => {}, getPersonalChanges = () => null, worldId = null,
    defaultRevisitSeconds = DEFAULT_REVISIT_SECONDS, hasRevisitEvent = false, evidenceArchive = null, getMemory = () => null,
    saveMyName = null } = {}) {


    Object.assign(this, { game, conversation, clock, enabled, record, onChange, onError, persistTaskState,
      getTaskState, persistPersonalChanges, worldId, defaultRevisitSeconds, hasRevisitEvent, evidenceArchive, getMemory, saveMyName });
    this.inBedRevisitSeconds = IN_BED_REVISIT_SECONDS;
    this.firstRevisitSeconds = FIRST_REVISIT_SECONDS;

    this.firstRevisit = true;
    this.listeners = new Set();
    this.ticketWatchers = new Set();
    this.stagedQueryReads = new WeakMap();
    this.unsubscribers = [];
    this.status = "active";
    this.pauseReason = null;
    this.closed = false;
    this.revision = 0;
    this.decisionRevision = 0;
    this.versions = { conversation: 0, lifecycle: 0, observation: 0, intent: 0, outcome: 0, hazard: 0 };
    this.outcomeChanges = [];
    this.observationChanges = [];
    this.acceptedFleeProgress = new WeakMap();
    const restored = getTaskState()?.play;
    this.experience = new PlayExperience({ worldId, restored: restored?.experience, personalChanges: getPersonalChanges(),
      now: () => clock.now(), evidenceArchive, onError });

    this.exportedPersonalRevision = 0;
    this.personalChangesWrite = null;



    this.activity = null;
    this.experience.currentActivity = activityContext(this.activity);
    this.recovery = null;
    this.retryTimer = null;
    this.retryAttempt = 0;
    this.pendingWake = null;
    this.pendingDecision = false;
    this.runningFlows = 0;
    this.previousObservation = null;
    this.lastFailedAction = null;
    this.sameFailureCount = 0;
    this.fallEpisode = null;
    this.lastGroundedY = null;
    this.previousVerticalVelocity = null;
    this.lavaPresent = false;
    this.lastOxygenBand = null;
    this.reflexPolicy = { idle_surface: false, defensive_combat: false, self_preservation: false, sleep_together: false };

    this.sleepTogether = { episode: null, status: "idle", attempts: 0, action_id: null, others: null, no_bed_until_day: false, lay_down: false };

    this.ownBed = null;
    this.selfPreservation = null;
    this.breathEpisode = null;
    this.fireEpisode = null;
    this.pouredWater = null;
    this.defenseThreat = null;
    this.defenseYieldUntil = 0;
    this.defenseFlee = null;
    this.defenseSupersededActionId = null;
    this.defenseHandledDamageRevision = 0;
    this.defenseExplosives = new Map();
    this.defenseSuppressedKey = null;
    this.defenseReentries = new Map();
    this.defenseTargetSamples = new Map();
    this.defenseLastResponseTarget = null;

    this.defenseChoice = null;
    this.reflexState = { name: "idle_surface", enabled: false, allowed: false, active: false,
      reason: "disabled", permission_reason: "policy_disabled" };
    this.reflexTransition = null;


    this.ownItemPickupFailures = new Map();


    this.furnaceContents = new Map();
    this.sessionStartedAt = stamp(clock);

    this.eating = new EatReflex(this);
    this.actions = new ActionRunner({ adapter: () => this.adapter(), clock, record, onError,
      canRecall: id => this.evidenceArchive?.has(id) || false,
      beforeStart: (action, queued) => this.beforeAction(action, queued),
      meal: (action, state) => this.eating.mealFor(action, state),
      mealEaten: (action, receipts) => this.eating.eaten(action, receipts),
      onChange: (kind, action, report) => this.actionChanged(kind, action, report) });
  }


  beforeAction(action, queued) {
    const observation = this.game.observe?.();
    const items = pickupsBeforeLeaving({ action, items: this.experience.ownItems({ holdsItems: item => this.furnaceHoldsItems(item) }), observation, queued,
      failures: this.ownItemPickupFailures, now: this.clock.now() });
    if (!items.length) return null;
    this.log({ kind: "play_policy_applied", policy_id: "own_items.pickup_before_leaving", thresholds: OWN_ITEM_POLICY,
      reason: "leaving_temporary_items", action_id: action.id, condition: { action: action.name, args: clone(action.args),
        destination: movementDestination(action, observation), position: clone(observation?.self?.position) },
      after: { pickups: items.map(item => ({ name: item.name, position: item.position, placed_at: item.placed_at })) } });
    return { origin: OWN_ITEM_PICKUP_ORIGIN, requests: items.map(pickUpRequest) };
  }
  furnaceHoldsItems(item) {
    const known = this.furnaceContents.get(`${item.dimension}:${item.position.x},${item.position.y},${item.position.z}`);
    return known ?? item.placed_at < this.sessionStartedAt;
  }

  noteFurnace(outcome) {
    const cell = outcome.details?.station_choice?.position || outcome.args?.target?.position;
    if (![cell?.x, cell?.y, cell?.z].every(Number.isFinite)) return;
    const details = outcome.details || {};
    this.furnaceContents.set(`${this.previousObservation?.dimension}:${Math.floor(cell.x)},${Math.floor(cell.y)},${Math.floor(cell.z)}`,
      outcome.status !== "completed" || [details.input_remaining, details.output_remaining].some(Boolean));
  }
  adapter() {
    const base = this.game.actionAdapter || (typeof this.game.executeAction === "function" ? { catalog: this.game.actionCatalog || [],
      execute: (request, options) => this.game.executeAction(request, options),
      release: () => this.game.releaseActions?.() } : null);







    const local = [...(this.evidenceArchive ? ["recall", "remember_place", "remember_route"] : []),
      ...(this.evidenceArchive || this.saveMyName ? ["set_my_name"] : [])];
    if (!base || !local.length) return base;
    return { catalog: [...(base?.catalog || this.game.actionCatalog || []).filter(action => !LOCAL_ACTION_NAMES.includes(action.name)),
      ...local.map(name => ACTION_CATALOG.find(action => action.name === name))],
      get busy() { return base?.busy || false; },
      release: () => base?.release?.(), whenIdle: (...args) => base?.whenIdle?.(...args), abandonedCalls: () => base?.abandonedCalls?.() ?? null,
      execute: async (request, options) => {

        if (!local.includes(request.name)) return base?.execute?.(request, { ...options,
          routes: this.experience.walkRoutes(this.game.observe()?.world?.dimension) });
        options?.signal?.throwIfAborted();
        if (request.name === "remember_place") {
          const result = this.experience.rememberPlace(request.args, this.game.observe());
          this.log({ kind: "place_remembered", args: clone(request.args), status: result.status, details: clone(result.details) });
          return result;
        }
        if (request.name === "set_my_name") {
          const result = await setMyName({ args: request.args, setter: this.saveMyName, game: this.game, observation: this.game.observe(),
            conversation: this.conversation?.snapshot?.() ?? null, now: this.clock.now(), signal: options?.signal });
          this.log({ kind: "my_name_set", args: clone(request.args), status: result.status, details: clone(result.details) });
          return result;
        }
        if (request.name === "remember_route") {
          const result = this.experience.rememberRoute(request.args, this.game.observe(), walker => this.game.walkTrail?.(walker) ?? []);
          this.log({ kind: "route_remembered", args: clone(request.args), status: result.status, details: clone(result.details) });
          return result;
        }
        await this.archiveRecallSources();
        const details = await this.evidenceArchive.query(request.args,
          { world_id: this.worldId, dimension: this.game.observe()?.world?.dimension });
        options?.signal?.throwIfAborted();
        this.log({ kind: "memory_recalled", query: clone(request.args), scope: details.scope,
          matched_evidence: details.matched_evidence, returned_ids: details.results.map(row => row.id),
          next_cursor: details.next_cursor, response_characters: JSON.stringify(details).length });
        return { status: details.available ? "completed" : "failed",
          message: details.available ? "I retrieved historical evidence from my records." : details.reason, details };
      } };
  }
  async archiveRecallSources() {
    if (!this.evidenceArchive) return;


    for (const message of this.conversation?.messages || [])
      await this.evidenceArchive.append({ type: "dialogue", world_id: message.world_id ?? null, dimension: message.dimension ?? null,
        at: message.at, content: message, provenance: { source: "conversation_archive", archive: message.archive ?? null } });
    for (const memory of this.getMemory()?.memories || [])
      await this.evidenceArchive.append({ type: "memory", world_id: memory?.world_id ?? null, dimension: memory?.dimension ?? null,
        at: memory?.at ?? null, content: memory, provenance: { source: "memory_store", scope_was_not_inferred: true } });
  }
  catalog() { return clone(this.adapter()?.catalog || this.game.actionCatalog || []); }
  recentFlee() {
    const value = this.defenseFlee;
    return value && (this.actions.active?.id === value.action_id || value.until > this.clock.now()) ? value : null;
  }
  clearRecentFlee(reason) {
    if (!this.defenseFlee) return;
    this.log({ kind: "play_defense_flee_cleared", reason, recent_flee: clone(this.defenseFlee) });
    this.defenseFlee = null;
  }
  clearDefenseReentry(reason) {
    if (this.defenseReentries.size) this.log({ kind: "play_defense_reentry_cleared", reason });
    this.defenseReentries.clear();
    this.defenseTargetSamples.clear();
    this.defenseLastResponseTarget = null;
    this.defenseYieldUntil = 0;
  }


  defenseOnly() {
    const actions = [this.actions.active, ...this.actions.queue].filter(Boolean);
    return actions.some(action => action.origin === "defensive_combat")
      && actions.every(action => action.origin === "defensive_combat" || action.origin === EAT_ORIGIN);
  }


  defenseChoiceHolds() {
    const choice = this.defenseChoice, own = action => action?.batch_id === choice?.batch_id;
    return Boolean(choice && this.clock.now() < choice.until && (own(this.actions.active) || this.actions.queue.some(own)));
  }
  rememberDefenseResponse(target, reason, actionId = null) {
    if (!threatKeys([target])) return null;
    const now = this.clock.now(), key = threatKey(target), last = this.defenseTargetSamples.get(key);
    const previous = this.defenseReentries.get(key);
    const sample = last && now - last.at <= DEFENSE_REENTRY_GRACE_MS ? last
      : reason === "explicit_decision" && previous?.expires_at > now ? { at: now, distance: previous.reference_distance } : null;
    const health = this.previousObservation?.health;
    if (!sample || now - sample.at > DEFENSE_REENTRY_GRACE_MS || !Number.isFinite(sample.distance)
      || !Number.isFinite(health)) return null;
    const entry = { target: clone(target), reason, action_id: actionId, recorded_at: now,
      defer_until: now + DEFENSE_REENTRY_GRACE_MS, expires_at: now + DEFENSE_REENTRY_MEMORY_MS,
      reference_distance: sample.distance, health, deferred_logged: false };
    this.defenseReentries.delete(key); this.defenseReentries.set(key, entry);
    while (this.defenseReentries.size > 16) this.defenseReentries.delete(this.defenseReentries.keys().next().value);
    this.defenseLastResponseTarget = clone(target);
    this.log({ kind: "play_defense_reentry_armed", response: clone(entry) });
    return entry;
  }
  defenseReentry(threat, { newDamage = false, explosive = false } = {}) {
    const now = this.clock.now(), key = threatKey(threat.target), entry = this.defenseReentries.get(key);
    const health = this.previousObservation?.health;
    const freshReason = newDamage ? "new_damage" : explosive || threat.target?.expected_name === "creeper" ? "explosive_threat"
      : !Number.isFinite(health) || health <= 5 ? "critical_or_unknown_health"
        : !Number.isFinite(threat.distance) ? "unknown_distance"
          : threat.distance <= DEFENSE_EMERGENCY_BLOCKS ? "close_emergency"
            : !entry ? "new_or_unhandled_target"
              : now >= entry.expires_at ? "response_memory_expired"
                : health < entry.health ? "health_decreased"
                  : entry.reference_distance - threat.distance >= DEFENSE_APPROACH_BLOCKS ? "meaningful_approach" : null;
    if (freshReason) {
      if (entry) this.defenseReentries.delete(key);
      if (entry?.reason === "explicit_decision") this.defenseYieldUntil = 0;
      return { classification: "fresh_hard", reason: freshReason,
        ...(entry ? { reference_distance: entry.reference_distance, recorded_at: entry.recorded_at } : {}) };
    }
    const evidence = { target: clone(entry.target), reason: entry.reason, reference_distance: entry.reference_distance,
      distance: threat.distance, recorded_at: entry.recorded_at, defer_until: entry.defer_until, expires_at: entry.expires_at };
    if (now < entry.defer_until) {
      if (!entry.deferred_logged) {
        entry.deferred_logged = true;
        this.log({ kind: "play_defense_reentry_deferred", evidence });
      }
      return { classification: "deferred", evidence };
    }
    return { classification: "reentry_soft", reason: "same_target_without_escalation", evidence };
  }
  trackFlee(kind, action) {
    if (kind === "started" && action?.origin !== "defensive_combat") {
      this.clearRecentFlee("chosen_action_started");
    }


    const fleeing = action?.name === "flee" && action.args?.target?.entity_id != null;
    if (!(action?.name === "combat" || fleeing) || action.id === this.defenseSupersededActionId
      || !this.reflexPolicy.defensive_combat || !this.canDecide() || !this.previousObservation?.alive) return;
    const flees = kind === "progress" && action.phase === "fleeing"
      || kind === "started" && fleeing
      || kind === "result" && (fleeing || action.details?.last_phase === "fleeing" || this.defenseFlee?.action_id === action.id);
    if (!flees) return;
    const previous = this.defenseFlee?.action_id === action.id ? this.defenseFlee : this.recentFlee();
    const continued = previous && sameThreat(previous.target, action.args?.target);
    const reported = kind === "progress" ? threatKeys(action.progress?.avoiding_targets)
      : kind === "result" ? threatKeys(action.details?.escape_assessment?.threats) : null;
    const knownThreats = continued ? previous.known_threats : [threatKey(action.args?.target)];
    const newThreat = reported?.some(key => !knownThreats.includes(key));
    const unknownThreatSet = kind !== "started" && !reported;
    const first = this.defenseFlee?.action_id !== action.id;
    this.defenseFlee = { response: "flee", action_id: action.id, target: clone(action.args?.target),
      episode_id: continued ? previous.episode_id : randomUUID(),
      evidence_revision: (continued ? previous.evidence_revision : 0)
        + (newThreat || unknownThreatSet && continued && previous.threat_set_confirmed ? 1 : 0),
      known_threats: [...new Set([...knownThreats, ...(reported || [])])].slice(-32),
      threat_set_confirmed: Boolean(reported || kind === "started" && continued && previous.threat_set_confirmed),
      reason: "continue_recent_flee", until: kind === "result" ? this.clock.now() + FLEE_CARRYOVER_MS : null };
    if (first || kind === "result") this.log({ kind: "play_defense_flee_retained", recent_flee: clone(this.defenseFlee),
      handled_damage_revision: this.defenseHandledDamageRevision });
  }
  reflexSnapshot() {
    const active = this.actions.active?.origin === "defensive_combat" ? this.actions.publicAction(this.actions.active) : null;
    const queued = this.actions.queue.find(action => action.origin === "defensive_combat");
    const recent = this.defenseReentries.get(threatKey(this.defenseThreat?.target))
      || this.defenseReentries.get(threatKey(this.defenseLastResponseTarget));
    const escaping = this.actions.active?.origin === "self_preservation" ? this.actions.active : null;
    const bedtime = this.sleepTogether;

    const gameMode = this.previousObservation?.game_mode ?? null;
    const inactiveMode = gameMode !== null && !THREAT_MONITOR_POLICY.active_game_modes.includes(gameMode);
    return { policy: clone(this.reflexPolicy), idle_surface: clone(this.reflexState), self_preservation: {
      enabled: this.reflexPolicy.self_preservation, active: escaping?.status === "running",
      hazard: escaping ? this.selfPreservation?.hazard ?? null : null, action_id: escaping?.id || null,
    }, eating: this.eating.snapshot(), sleep_together: {
      enabled: this.reflexPolicy.sleep_together, active: this.actions.active?.origin === "sleep_together" && this.actions.active.status === "running",
      status: bedtime.status, players_in_bed: clone(bedtime.others), attempts: bedtime.attempts, action_id: bedtime.action_id,
      no_bed_until_day: bedtime.no_bed_until_day, own_bed: clone(this.ownBed),
    }, defensive_combat: {
      enabled: this.reflexPolicy.defensive_combat, active: active?.status === "running",
      phase: active?.status === "running" ? active.phase || "responding" : queued ? "waiting_for_controls"
        : active ? "releasing_controls" : !this.reflexPolicy.defensive_combat ? "disabled"
          : inactiveMode ? "inactive_game_mode"
          : !this.canDecide() ? "unavailable" : this.defenseChoiceHolds() ? "yielding_to_choice"
            : this.clock.now() < this.defenseYieldUntil ? "yielding_to_decision"
            : this.recentFlee() ? "flee_ready" : "watching",
      ...(inactiveMode ? { inactive_reason: `${gameMode} mode: mobs cannot hurt you, so defense does not respond to them` } : {}),
      threat: clone(this.defenseThreat), action_id: active?.id || queued?.id || null,
      response: active?.name === "flee" || active?.phase === "fleeing" ? "flee" : active?.phase === "fighting" ? "combat"
        : this.recentFlee()?.response || null,
      recent_flee: clone(this.recentFlee()),
      recent_disengagement: recent?.expires_at > this.clock.now()
        ? clone(Object.fromEntries(Object.entries(recent).filter(([key]) => key !== "deferred_logged"))) : null,
    } };
  }
  configureReflexes({ idle_surface = false, defensive_combat = false, self_preservation = false, sleep_together = false } = {}, record = this.record) {
    if (typeof idle_surface !== "boolean") throw new TypeError("idle_surface must be a boolean.");
    if (typeof defensive_combat !== "boolean") throw new TypeError("defensive_combat must be a boolean.");
    if (typeof self_preservation !== "boolean") throw new TypeError("self_preservation must be a boolean.");
    if (typeof sleep_together !== "boolean") throw new TypeError("sleep_together must be a boolean.");
    if (this.game.isNemesis) sleep_together = false;
    const before = clone(this.reflexPolicy);
    this.reflexPolicy = { idle_surface, defensive_combat, self_preservation, sleep_together };
    if (!self_preservation && (this.actions.active?.origin === "self_preservation" || this.actions.queue.some(a => a.origin === "self_preservation")))
      this.actions.cancel("Self-preservation was turned off.");
    if (!sleep_together && (this.actions.active?.origin === "sleep_together" || this.actions.queue.some(a => a.origin === "sleep_together")))
      this.actions.cancel("Sleeping when players sleep was turned off.");
    if (!defensive_combat) { this.clearRecentFlee("automatic_defense_disabled"); this.clearDefenseReentry("automatic_defense_disabled"); }
    if (!defensive_combat && (this.actions.active?.origin === "defensive_combat" || this.actions.queue.some(a => a.origin === "defensive_combat")))
      this.actions.cancel("Automatic defense was turned off.");
    this.game.configureReflexes?.({ idle_surface });
    this.syncReflexPermission();
    const reflexes = this.reflexSnapshot();
    this.log({ kind: "play_reflex_policy_configured", policy_id: "play.reflexes", reason: "configure_reflexes_inputs",
      before, after: clone(this.reflexPolicy), policy: clone(this.reflexPolicy), reflexes }, record);
    this.changed();
    return reflexes;
  }
  reflexChanged(value) {
    if (value?.name !== "idle_surface" || isDeepStrictEqual(value, this.reflexState)) return;
    this.reflexState = clone(value);
    this.log({ kind: "play_reflex_changed", reflex: clone(value), policy: clone(this.reflexPolicy) });
    this.changed();
  }
  syncReflexPermission() {
    const current = this.previousObservation;
    const reason = !this.reflexPolicy.idle_surface ? "policy_disabled"
      : !this.enabled ? "play_disabled"
        : this.closed || this.status !== "active" ? "play_unavailable"
          : !current?.connected || !current.connection_confirmed ? "disconnected"
            : !current.alive || !current.life_confirmed ? "not_alive"
              : !current.humans?.length ? "human_presence_unconfirmed"
                : this.reflexTransition ? this.reflexTransition
                  : this.actions.active || this.actions.queue.length ? "action_in_progress"
                    : this.adapter()?.busy !== false ? "adapter_busy" : "idle";
    if (typeof this.game.setReflexPermission !== "function") {
      this.reflexChanged({ name: "idle_surface", enabled: false, allowed: false, active: false,
        reason: "unavailable", permission_reason: reason });
      return;
    }
    this.game.setReflexPermission({ allowed: reason === "idle", reason });
    const actual = this.game.reflexSnapshot?.()?.idle_surface;
    if (actual) this.reflexChanged(actual);
  }
  threatChanged(threat) {
    this.defenseThreat = clone(threat);
    const body = this.previousObservation;
    if (!threat || !this.reflexPolicy.defensive_combat || !this.canDecide()
      || !body?.connection_confirmed || !body?.life_confirmed || !body?.alive || !body.humans?.length
      || this.reflexTransition) return;
    const now = this.clock.now();
    if (threatKeys([threat.target]) && Number.isFinite(threat.distance)) {
      const key = threatKey(threat.target);
      this.defenseTargetSamples.delete(key); this.defenseTargetSamples.set(key, { at: now, distance: threat.distance });
      while (this.defenseTargetSamples.size > 16) this.defenseTargetSamples.delete(this.defenseTargetSamples.keys().next().value);
    }
    for (const [key, seenAt] of this.defenseExplosives) if (now - seenAt >= EXPLOSIVE_REARM_MS) this.defenseExplosives.delete(key);
    const explosive = threat.urgency === "explosive_nearby" && threat.immediate === true;
    const explosiveTargets = Array.isArray(threat.immediate_explosives) ? threat.immediate_explosives
      : explosive ? [threat.target] : [];
    const newExplosives = explosiveTargets.filter(target => !this.defenseExplosives.has(JSON.stringify([target?.entity_id, target?.uuid])));
    const newExplosive = newExplosives.length > 0;


    for (const target of explosiveTargets) this.defenseExplosives.set(JSON.stringify([target?.entity_id, target?.uuid]), now);


    if (newExplosive) {
      this.observationChanged(); this.versions.hazard++;
      this.log({ kind: "play_defense_hazard_escalated", reason: "new_explosive_threat", threat: clone(threat),
        new_explosive_targets: clone(newExplosives) });
      this.changed(); this.requestDecision("new_explosive_threat");
    }



    if (threat.distance >= (threat.separation ?? combatSeparation(threat.target?.expected_name))) return;


    if (this.actions.active?.origin === "self_preservation" && this.selfPreservation?.hazard === "low_oxygen") return;
    const active = this.actions.active;
    const damageRevision = Number.isSafeInteger(threat.damage_revision) ? threat.damage_revision : 0;
    const newDamage = damageRevision > this.defenseHandledDamageRevision;


    if (newDamage) this.clearDefenseReentry("new_damage");




    if (threat.player && !explosive && !explosiveTargets.length && !this.recentFlee()) {
      if (!newDamage) return;
      this.defenseHandledDamageRevision = Math.max(this.defenseHandledDamageRevision, damageRevision);
      this.log({ kind: "play_defense_player_hit", threat: clone(threat), action: this.actions.publicAction(active) });
      this.observationChanged(); this.changed(); this.requestDecision("player_hit");
      return;
    }
    const knownFlee = this.recentFlee();
    if (knownFlee && (newDamage || !knownFlee.known_threats.includes(threatKey(threat.target)))) {


      knownFlee.evidence_revision++;
      knownFlee.known_threats = [...new Set([...knownFlee.known_threats, threatKey(threat.target)])].slice(-32);
    }


    const responding = action => action?.name === "combat" || action?.name === "flee" && action.origin === "defensive_combat";
    if (responding(active) || this.actions.queue.some(responding)) {
      this.defenseHandledDamageRevision = Math.max(this.defenseHandledDamageRevision, damageRevision);
      return;
    }


    if (!explosive && !explosiveTargets.length && ["flee", "shield"].includes(active?.name)) return;


    if (this.defenseChoice) {
      const choice = this.defenseChoice, health = this.previousObservation?.health;
      const critical = Number.isFinite(health) && health <= DEFENSE_POLICY.chosen_first_critical_hp
        && Number.isFinite(threat.distance) && threat.distance <= DEFENSE_EMERGENCY_BLOCKS;
      const reason = critical ? "critical_health_and_close" : !this.defenseChoiceHolds() ? this.clock.now() >= choice.until ? "chosen_first_ms" : "choice_finished"
        : newDamage && DEFENSE_POLICY.chosen_first_ends_on_hit ? "hit_during_choice" : null;
      if (reason) {
        this.defenseChoice = null;
        this.log({ kind: "play_defense_choice_ended", reason, choice: clone(choice), threat: clone(threat), health: health ?? null });
      } else {
        if (!choice.threat_seen) {
          choice.threat_seen = true;
          this.log({ kind: "play_defense_held_for_choice", choice: clone(choice), threat: clone(threat), new_damage: newDamage });
        }
        return;
      }
    }
    const responseName = this.recentFlee() || threat.player || explosive || explosiveTargets.length > 0 ? "flee" : "combat";
    if (!this.catalog().some(action => action.name === responseName)) return;
    const recentFlee = this.recentFlee();
    const reentry = recentFlee ? null : this.defenseReentry(threat, { newDamage, explosive: explosive || explosiveTargets.length > 0 });
    if (reentry?.classification === "deferred") return;





    if (!newDamage && threat.immediate !== true && (recentFlee || damageRevision > 0)) {
      const key = JSON.stringify([threat.target, damageRevision]);
      if (this.defenseSuppressedKey !== key) this.log({ kind: "play_defense_memory_suppressed", threat: clone(threat),
        recent_flee: clone(recentFlee), handled_damage_revision: this.defenseHandledDamageRevision });
      this.defenseSuppressedKey = key;
      return;
    }
    this.defenseSuppressedKey = null;
    this.defenseHandledDamageRevision = Math.max(this.defenseHandledDamageRevision, damageRevision);


    const fleeNow = recentFlee || threat.player || explosive || explosiveTargets.length > 0;
    const request = fleeNow
      ? { name: "flee", args: { target: clone(threat.target), distance: null, timeout_ms: DEFENSE_POLICY.timeout_ms } }
      : { name: "combat", args: { target: clone(threat.target), stop_when: [...DEFENSE_POLICY.stop_when],
        equip_weapon: true, duration_ms: DEFENSE_POLICY.duration_ms, timeout_ms: DEFENSE_POLICY.timeout_ms } };
    const softReentry = reentry?.classification === "reentry_soft" && !newExplosive;
    this.log({ kind: "play_defense_triggered", policy_id: "play.defense_bounds", policy: { ...DEFENSE_POLICY },
      sensing_policy: { id: "observation.threat_awareness", ...THREAT_SENSING_POLICY, ...THREAT_MONITOR_POLICY },
      threat: clone(threat), interrupted_action: this.actions.publicAction(active), action_request: request,
      continuing_flee: Boolean(recentFlee), invalidation: newExplosive || !recentFlee && !softReentry ? "hard" : "review",
      reentry: reentry || { classification: "continuing_flee" },
      trigger: newDamage ? "new_damage" : threat.immediate === true ? "immediate_threat" : "recent_attacker" });
    if (!newExplosive) this.observationChanged(recentFlee && !newDamage && sameThreat(recentFlee.target, threat.target)
      ? fleeKey(recentFlee) : null);
    if (!recentFlee && !newExplosive && !softReentry) this.versions.hazard++;
    this.actions.replace([request], "Something is threatening me; I stopped that work to respond.", { origin: "defensive_combat" });
    this.changed(); this.requestDecision(recentFlee ? "flee_resumed" : "immediate_threat");
  }



  selfPreserve(hazard, observation, trigger = "lower_oxygen_band") {
    if (!this.reflexPolicy.self_preservation || !this.catalog().some(action => action.name === "control")) return false;
    if (hazard === "low_oxygen") return this.surfaceForAir(observation, trigger);
    const before = actionPolicyState(this.actions);


    if (this.actions.active?.origin === "self_preservation" && this.selfPreservation?.hazard === "lava") return true;
    const target = this.game.hazardEscapeTarget?.() ?? null;
    const condition = { hazard, position: clone(observation?.self?.position), oxygen: observation?.self?.oxygen_bar?.filled ?? null,
      in_water: observation?.self?.motion?.in_water ?? null, in_lava: observation?.self?.motion?.in_lava ?? null };
    if (!target) {
      this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_unavailable", reason: "no_safe_cell_nearby",
        thresholds: SELF_PRESERVATION_POLICY, condition, before, after: { ...before, escape_tactic_selected: false } });
      return false;
    }
    const controls = { forward: true, back: false, left: false, right: false, jump: true, sprint: true, sneak: false };
    const duration = SELF_PRESERVATION_POLICY.lava_escape_hold_ms;
    const request = { name: "control", args: { controls, duration_ms: duration,
      look_at: { entity_id: null, position: target, expected_name: null, uuid: null },
      attack: null, dig: null, use_item: false, attack_interval_ms: null, timeout_ms: duration + 5000 } };
    this.startEscape(request, "I'm in lava, so I stopped to get out.", { hazard, target, origin: clone(observation?.self?.position) ?? null });
    this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_started", reason: hazard,
      thresholds: SELF_PRESERVATION_POLICY, condition, before,
      after: { ...actionPolicyState(this.actions), escape_tactic_selected: "run_to_nearest_safe_cell", target, action_request: request } });
    this.changed();
    return true;
  }




  leaveBreath(observation) {
    const under = (observation?.dimension_hazards?.dragon_breath || []).some(cloud => cloud.under_you);
    if (!under || !this.reflexPolicy.self_preservation || observation.self?.is_alive === false || this.actions.active?.origin === "self_preservation") return;
    const target = this.game.breathEscape?.(), before = actionPolicyState(this.actions);
    const condition = { hazard: "dragon_breath", position: clone(observation.self?.position) };
    if (!target) {
      this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_unavailable", reason: "dragon_breath", thresholds: SELF_PRESERVATION_POLICY, condition, before, after: before });
      return;
    }
    const request = { name: "move", args: { stand_on: null, target: { entity_id: null, position: target, expected_name: null, uuid: null }, range: 0, allow_place: false, max_drop: null, may_break: null, timeout_ms: SELF_PRESERVATION_POLICY.water_walk_timeout_ms } };
    this.startEscape(request, "I'm standing in the dragon's breath, so I stepped out of it.", { hazard: "dragon_breath", tactic: "leave_breath", target, origin: clone(observation.self?.position) });
    this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_started", reason: "dragon_breath", thresholds: SELF_PRESERVATION_POLICY,
      condition, before, after: { ...actionPolicyState(this.actions), escape_tactic_selected: "leave_breath", target, action_request: request } });
    this.changed();
  }
  startEscape(request, message, state) {
    this.actions.replace([request], message, { origin: "self_preservation" });
    const action = [this.actions.active, ...this.actions.queue].findLast(value => value?.origin === "self_preservation");
    this.selfPreservation = { ...state, action_id: action?.id ?? null, started_at: stamp(this.clock) };
    return action;
  }
  selfPreservationFinished(outcome) {
    const attempt = this.breathEpisode?.attempts.find(value => value.action_id === outcome.id);
    if (attempt) attempt.status = outcome.status;
    if (!this.selfPreservation?.action_id || this.selfPreservation.action_id === outcome.id) this.selfPreservation = null;
  }








  surfaceForAir(observation, trigger) {
    const self = observation?.self, before = actionPolicyState(this.actions);
    const condition = { hazard: "low_oxygen", trigger, position: clone(self?.position), oxygen: self?.oxygen_bar?.filled ?? null,
      in_water: self?.motion?.in_water ?? null, in_lava: self?.motion?.in_lava ?? null,
      eyes_block: observation?.world?.body_blocks?.eyes_point_block ?? null };
    const escaping = [this.actions.active, ...this.actions.queue].find(action => action?.origin === "self_preservation" && action.status !== "cancelling");
    if (escaping && ["low_oxygen", "lava"].includes(this.selfPreservation?.hazard)) {
      if (this.selfPreservation.hazard === "low_oxygen") this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_continued",
        reason: "low_oxygen", thresholds: SELF_PRESERVATION_POLICY, condition, before,
        after: { ...before, action_id: escaping.id, escape_tactic_selected: this.selfPreservation.tactic ?? null } });
      return this.selfPreservation.hazard === "low_oxygen";
    }
    const episode = this.breathEpisode ||= { started_at: stamp(this.clock), attempts: [], last_start_ms: null };
    const failed = [...new Set(episode.attempts.filter(value => ["partial", "failed", "unknown"].includes(value.status)).map(value => value.tactic))];
    let plan = this.game.breathEscapePlan?.({ exclude: failed }) ?? null;





    if (plan?.submerged === false && trigger !== "lower_oxygen_band") return false;

    if (plan && !plan.chosen && failed.length) plan = this.game.breathEscapePlan({ exclude: [] });


    if (plan && !plan.chosen && trigger !== "lower_oxygen_band") {
      if (!episode.unavailable_logged) this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_unavailable",
        reason: "no_way_to_air", thresholds: SELF_PRESERVATION_POLICY, condition: { ...condition, failed_tactics: failed }, before,
        after: { ...before, escape_tactic_selected: false, plan: breathPlanSummary(plan) } });
      episode.unavailable_logged = true;
      return false;
    }
    const chosen = plan?.chosen ?? null, tactic = chosen?.tactic ?? "swim_up";
    const goal = chosen?.route?.goal ?? chosen?.dig?.goal ?? chosen?.pocket?.goal ?? null;
    const target = goal ? { x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 } : null;
    const duration = plan ? SELF_PRESERVATION_POLICY.breath_escape_ms : SELF_PRESERVATION_POLICY.surface_hold_ms;
    const request = { name: "control", args: {
      controls: { forward: tactic === "swim_to_air", back: false, left: false, right: false,
        jump: tactic === "dig_up" ? chosen.dig.posture === "floating" : tactic === "make_air_pocket" ? chosen.pocket.method === "bucket" : true,
        sprint: false, sneak: false },
      duration_ms: duration, look_at: tactic === "swim_to_air" ? { entity_id: null, position: target, expected_name: null, uuid: null } : null,

      attack: null, dig: tactic === "dig_up" ? { entity_id: null, position: { ...chosen.dig.position }, expected_name: chosen.dig.name, uuid: null }
        : tactic === "make_air_pocket" ? { entity_id: null, position: { ...chosen.pocket.position }, expected_name: "water", uuid: null } : null,
      use_item: false, attack_interval_ms: null, timeout_ms: duration + 5000 } };
    const message = tactic === "dig_up" ? "I'm running out of air under a block, so I stopped to break through it."
      : tactic === "make_air_pocket" ? "I'm running out of air under a block, so I stopped to make a pocket of air under it."
      : tactic === "swim_to_air" ? "I'm running out of air, so I stopped to swim to the nearest open air." : "I'm running out of air, so I stopped to swim up.";
    const action = this.startEscape(request, message, { hazard: "low_oxygen", tactic, target, origin: clone(self?.position) ?? null });
    episode.attempts.push({ action_id: action?.id ?? null, tactic, status: null });
    episode.last_start_ms = this.clock.now();
    this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_started", reason: "low_oxygen",
      thresholds: SELF_PRESERVATION_POLICY, condition: { ...condition, failed_tactics: failed }, before,
      after: { ...actionPolicyState(this.actions), escape_tactic_selected: tactic, target, plan: breathPlanSummary(plan), action_request: request } });
    this.changed();
    return true;
  }







  keepBreathing(observation, current, previous) {
    const self = observation.self, oxygen = current.oxygen;
    if (!current.alive || oxygen === ENVIRONMENT_POLICY.oxygen_capacity) { this.breathEpisode = null; return; }
    if (!this.reflexPolicy.self_preservation || !Number.isFinite(oxygen) || self?.motion?.in_water !== true
      || Number.isFinite(previous?.oxygen) && oxygen > previous.oxygen
      || (self?.status_effects || []).some(effect => ["water_breathing", "conduit_power"].includes(effect?.name))) return;
    if ([this.actions.active, ...this.actions.queue].some(action => action?.origin === "self_preservation" && action.status !== "cancelling")) return;
    if (this.clock.now() - (this.breathEpisode?.last_start_ms ?? -Infinity) < SELF_PRESERVATION_POLICY.breath_retry_ms) return;
    if (oxygen <= ENVIRONMENT_POLICY.oxygen_band_upper_points[2]) { this.selfPreserve("low_oxygen", observation, "still_without_air"); return; }
    if (!(Number.isFinite(previous?.oxygen) && oxygen < previous.oxygen)) return;
    const plan = this.game.breathEscapePlan?.(), left = oxygen * SELF_PRESERVATION_POLICY.air_seconds_per_point;
    if (plan?.chosen && plan.chosen.seconds + SELF_PRESERVATION_POLICY.breath_margin_seconds >= left)
      this.selfPreserve("low_oxygen", observation, "air_runs_out_before_escape");
  }




  extinguish(observation) {
    const self = observation?.self, motion = self?.motion;
    if (self?.is_alive === false || motion?.on_fire !== true) { this.fireEpisode = null; this.retrieveWater(observation); return; }


    if (!this.reflexPolicy.self_preservation || motion.in_lava === true || this.game.touchingLava?.() === true
      || this.actions.active?.origin === "self_preservation") return;

    if ((self.status_effects || []).some(effect => /^fire_?resistance$/i.test(effect?.name || ""))) return;
    const episode = this.fireEpisode ||= { tried: [] }, counts = self.inventory?.counts || {}, before = actionPolicyState(this.actions);
    const point = position => ({ entity_id: null, position, expected_name: null, uuid: null });


    if (observation.world?.dimension === "the_nether") {
      const feet = observation.world?.body_blocks?.feet_point_block, name = typeof feet === "string" ? feet : feet?.name;
      const inFire = /fire/.test(name || ""), target = inFire && !episode.tried.includes("leave_fire") ? this.game.hazardEscapeTarget?.() : null;


      const potion = !target && (!inFire || episode.tried.includes("leave_fire") && this.actions.active?.origin !== "self_preservation")
        && motion.on_ground === true && !episode.tried.includes("fire_resistance")
        && (self.health_points ?? 0) > SELF_PRESERVATION_POLICY.fire_drink_min_hp
        ? (self.inventory?.occupied_slots || []).find(slot => slot?.name === "potion" && /fire_resistance$/.test(slot.potion || "")) : null;
      if (potion) {
        episode.tried.push("fire_resistance");
        const drink = { name: "consume", args: { item: { slot: potion.slot, name: "potion" }, timeout_ms: SELF_PRESERVATION_POLICY.water_walk_timeout_ms } };
        this.startEscape(drink, "I'm still burning, so I drank a fire resistance potion.", { hazard: "fire", tactic: "fire_resistance", target: null, origin: clone(self.position) });
        this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_started", reason: "on_fire_in_nether",
          thresholds: SELF_PRESERVATION_POLICY, condition: { hazard: "on_fire", position: clone(self.position), potion: potion.potion, health: self.health_points }, before,
          after: { ...actionPolicyState(this.actions), escape_tactic_selected: "fire_resistance", action_request: drink } });
        this.changed();
        return;
      }
      if (!target) return;
      episode.tried.push("leave_fire");


      const controls = { forward: true, back: false, left: false, right: false, jump: false, sprint: true, sneak: false };
      const request = { name: "control", args: { controls, duration_ms: SELF_PRESERVATION_POLICY.fire_step_ms,
        look_at: point(target), attack: null, dig: null, use_item: false, attack_interval_ms: null, timeout_ms: SELF_PRESERVATION_POLICY.fire_step_ms + 5000 } };
      this.startEscape(request, "I'm standing in fire, so I stepped out of it.", { hazard: "fire", tactic: "leave_fire", target, origin: clone(self.position) });
      this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_started", reason: "on_fire_in_nether",
        thresholds: SELF_PRESERVATION_POLICY, condition: { hazard: "on_fire", position: clone(self.position), feet_block: name }, before,
        after: { ...actionPolicyState(this.actions), escape_tactic_selected: "leave_fire", target, action_request: request } });
      this.changed();
      return;
    }
    let tactic = null, target = null, request = null;
    if (counts.water_bucket > 0 && !episode.tried.includes("water_bucket") && (target = this.game.waterBucketSupport?.())) {
      tactic = "water_bucket";
      request = { name: "use", args: { target: point(target), item: { slot: null, name: "water_bucket" }, face: "up", sneak: false, hold_ms: 0, timeout_ms: 5000 } };
    } else if (!episode.tried.includes("nearest_water") && (target = this.game.nearestWater?.())) {
      tactic = "nearest_water";
      request = { name: "move", args: { stand_on: null, target: point(target), range: 0, allow_place: false, max_drop: null, may_break: null, timeout_ms: SELF_PRESERVATION_POLICY.water_walk_timeout_ms } };
    }
    const condition = { hazard: "on_fire", position: clone(self.position), water_bucket: counts.water_bucket || 0, tried: [...episode.tried] };


    if (!request && counts.water_bucket > 0 && !episode.tried.includes("water_bucket")) return;

    if (!request && episode.tried.some(tactic => tactic !== "unavailable")) return;
    if (!request) {
      if (!episode.tried.includes("unavailable")) {
        episode.tried.push("unavailable");
        this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_unavailable", reason: "no_water_nearby",
          thresholds: SELF_PRESERVATION_POLICY, condition, before, after: { ...before, escape_tactic_selected: false } });
      }
      return;
    }
    episode.tried.push(tactic);
    if (tactic === "water_bucket") this.pouredWater = { position: { x: target.x, y: target.y + 1, z: target.z } };
    this.startEscape(request, "I'm on fire, so I stopped to put it out.", { hazard: "fire", tactic, target, origin: clone(self.position) });
    this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_started", reason: "on_fire",
      thresholds: SELF_PRESERVATION_POLICY, condition, before,
      after: { ...actionPolicyState(this.actions), escape_tactic_selected: tactic, target, action_request: request } });
    this.changed();
  }



  unbury(observation) {
    const self = observation?.self, eyes = observation?.world?.body_blocks?.eyes_point_block;
    if (!this.reflexPolicy.self_preservation || self?.is_alive === false || !FALLING_BLOCK.test(eyes?.name || "") || !eyes.position
      || ["creative", "spectator"].includes(self?.game_mode) || !this.catalog().some(action => action.name === "control")
      || this.actions.active?.origin === "self_preservation" && ["suffocation", "lava"].includes(this.selfPreservation?.hazard)) return;



    const now = this.clock.now(), key = JSON.stringify(eyes.position);
    const episode = this.buriedEpisode?.key === key ? this.buriedEpisode : (this.buriedEpisode = { key, attempts: 0, last_ms: -Infinity });
    if (episode.attempts >= SELF_PRESERVATION_POLICY.suffocation_attempts || now - episode.last_ms < SELF_PRESERVATION_POLICY.suffocation_retry_ms) return;
    episode.attempts++; episode.last_ms = now;
    const before = actionPolicyState(this.actions), duration = SELF_PRESERVATION_POLICY.suffocation_dig_ms;
    const request = { name: "control", args: { controls: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
      duration_ms: duration, look_at: null, attack: null, dig: { entity_id: null, position: { ...eyes.position }, expected_name: eyes.name, uuid: null },
      use_item: false, attack_interval_ms: null, timeout_ms: duration + 5000 } };
    this.startEscape(request, `${eyes.name.replaceAll("_", " ")} fell on my head, so I stopped to dig myself out.`,
      { hazard: "suffocation", tactic: "dig_head_block", target: clone(eyes.position), origin: clone(self?.position) ?? null });
    this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_started", reason: "buried_head",
      thresholds: SELF_PRESERVATION_POLICY, condition: { hazard: "suffocation", eyes_block: clone(eyes), position: clone(self?.position) }, before,
      after: { ...actionPolicyState(this.actions), escape_tactic_selected: "dig_head_block", action_request: request } });
    this.changed();
  }

  retrieveWater(observation) {
    const counts = observation?.self?.inventory?.counts || {};
    if (!this.pouredWater || !this.reflexPolicy.self_preservation || observation?.self?.is_alive === false
      || this.actions.active?.origin === "self_preservation" || !(counts.bucket > 0)) return;
    const position = this.pouredWater.position, before = actionPolicyState(this.actions);
    this.pouredWater = null;
    const request = { name: "use", args: { target: { entity_id: null, position, expected_name: "water", uuid: null },
      item: { slot: null, name: "bucket" }, face: null, sneak: false, hold_ms: 0, timeout_ms: 5000 } };
    this.startEscape(request, "The fire is out, so I'm picking my water back up.", { hazard: "fire", tactic: "retrieve_water", target: position, origin: clone(observation.self.position) });
    this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_finished", reason: "fire_out",
      thresholds: SELF_PRESERVATION_POLICY, condition: { position: clone(observation.self.position), poured_water: position }, before,
      after: { ...actionPolicyState(this.actions), follow_up: "retrieve_water", action_request: request } });
    this.changed();
  }





  sleepWithPlayers(current) {
    const state = this.sleepTogether, status = this.game.sleepStatus?.() ?? null;
    if (daytime(status)) Object.assign(state, { no_bed_until_day: false, lay_down: false });




    if (status?.self_asleep) { if (state.episode) state.lay_down = true; return; }
    const others = othersAsleep(status, this.clock.now());
    if (!others) {
      if (!state.episode) return;
      const reason = status?.notice?.skipping ? "night_skipping" : daytime(status) ? "day" : "nobody_in_bed";

      if (reason === "nobody_in_bed") state.lay_down = false;



      const going = reason !== "night_skipping" && !current.in_bed
        && [this.actions.active, ...this.actions.queue].some(action => action?.id === state.action_id && action.status !== "cancelling");
      this.log({ kind: "play_policy_applied", policy_id: "play.sleep_together", phase: "ended", reason,
        condition: { notice: clone(status?.notice ?? null) }, before: { status: state.status, action_id: state.action_id },
        after: { sleep_cancelled: going } });
      Object.assign(state, { episode: null, status: "idle", attempts: 0, action_id: null, others: null });
      if (going) this.actions.cancel("The player got up, so I stopped going to bed.");
      this.changed();
      return;
    }
    if (!state.episode) {
      const settle = SLEEP_TOGETHER_POLICY.settle_ms;
      Object.assign(state, { episode: { opened_at: stamp(this.clock), settle_until: this.clock.now() + settle }, status: "pending", attempts: 0, action_id: null });
      this.clock.setTimeout(() => { if (!this.closed && this.previousObservation) this.sleepWithPlayers(this.previousObservation); }, settle);
    }
    state.others = others;

    if (!["pending", "retry", "asleep"].includes(state.status) || !this.reflexPolicy.sleep_together || !this.canDecide()
      || !current.connected || !current.alive || current.in_bed || ![null, "overworld", "minecraft:overworld"].includes(current.dimension)
      || !this.catalog().some(action => action.name === "sleep")) return;
    if (this.clock.now() < state.episode.settle_until) return;
    const before = actionPolicyState(this.actions), pending = [this.actions.active, ...this.actions.queue].filter(Boolean);
    const skip = state.no_bed_until_day ? "no_bed_tonight" : state.lay_down ? "got_up_tonight"
      : pending.some(action => action.name === "sleep") ? "sleep_already_chosen" : null;
    if (skip) {
      state.status = skip;
      this.log({ kind: "play_policy_applied", policy_id: "play.sleep_together", phase: "skipped", reason: skip, condition: { ...others }, before, after: before });
      this.changed();
      return;
    }

    if (pending.some(action => action.origin)) return;
    const request = sleepRequest();
    this.actions.replace([request], "A player went to bed, so I stopped that work to go to bed too.", { origin: "sleep_together" });
    const action = [this.actions.active, ...this.actions.queue].findLast(value => value?.origin === "sleep_together");
    Object.assign(state, { status: "going", attempts: state.attempts + 1, action_id: action?.id ?? null });

    this.observationChanged();
    this.log({ kind: "play_policy_applied", policy_id: "play.sleep_together", phase: "started", reason: "player_in_bed",
      thresholds: SLEEP_TOGETHER_POLICY, condition: { ...others }, before,
      after: { ...actionPolicyState(this.actions), action_request: request, attempt: state.attempts } });
    this.changed();
  }
  sleepFinished(outcome) {
    if (outcome.details?.own_bed_taken_back?.changed === true) this.ownBed = null;
    const state = this.sleepTogether;
    if (outcome.origin !== "sleep_together" || !state.action_id || outcome.id !== state.action_id) return;

    const next = this.actions.active ?? this.actions.queue[0];
    const before = { status: state.status, attempts: state.attempts };
    state.action_id = null;
    if (outcome.status === "completed") state.lay_down = true;
    state.status = outcome.status === "completed" ? "asleep"
      : outcome.status !== "interrupted" ? "failed"
        : ["defensive_combat", "self_preservation"].includes(next?.origin) && state.attempts < SLEEP_TOGETHER_POLICY.attempts ? "retry" : "replaced";
    if (["no_bed_nearby", "no_free_bed"].includes(outcome.details?.reason)) state.no_bed_until_day = true;
    this.log({ kind: "play_policy_applied", policy_id: "play.sleep_together", phase: "finished", reason: outcome.status,
      condition: { action_id: outcome.id, result_reason: outcome.details?.reason ?? null, replaced_by: next?.origin ?? (next ? "decision" : null) },
      before, after: { status: state.status, no_bed_until_day: state.no_bed_until_day } });
  }
  noteOwnBed(report) {
    if (!report.position) return;
    this.ownBed = { name: report.actual.name, foot: clone(report.position), facing: report.actual.properties?.facing ?? null,
      dimension: this.previousObservation?.dimension ?? null };
  }



  pickUpOwnBed(observation, current) {
    const bed = this.ownBed;
    if (!bed || !this.canDecide() || !this.catalog().some(action => action.name === "collect")) return;
    this.ownBed = null;
    const here = observation.self?.position, name = position => this.game.loadedBlockName?.(position);
    const head = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[bed.facing];
    const same = [];
    if (this.game.loadedBlockName) for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      const cell = { x: bed.foot.x + x, y: bed.foot.y + y, z: bed.foot.z + z };
      if ((x || y || z) && name(cell) === bed.name && !(head && y === 0 && x === head[0] && z === head[1])) same.push(cell);
    }
    const reason = bed.dimension !== current.dimension ? "other_dimension"
      : this.game.loadedBlockName && name(bed.foot) !== bed.name ? "bed_gone"
        : here && Math.hypot(here.x - bed.foot.x, here.y - bed.foot.y, here.z - bed.foot.z) > SLEEP_TOGETHER_POLICY.pickup_max_blocks ? "too_far"
          : same.length > (head ? 0 : 1) ? "same_bed_beside_it" : null;
    const request = reason ? null : ownBedPickup(bed);
    if (request) this.actions.enqueue([request], { origin: "sleep_together" });
    this.log({ kind: "play_policy_applied", policy_id: "play.sleep_together", phase: request ? "pickup_started" : "pickup_skipped",
      reason: reason ?? "left_bed", condition: { bed: clone(bed), same_name_beside: same }, after: { action_request: request } });
  }
  log(event, record = this.record) { Promise.resolve(record(event)).catch(this.onError); }
  observationChanged(expectedFlee = null) {
    this.versions.observation++;


    this.observationChanges.push({ revision: this.versions.observation, expected_flee: expectedFlee });
    if (this.observationChanges.length > 128) this.observationChanges.shift();
  }
  changed() {
    this.revision++;
    for (const watcher of this.ticketWatchers) if (!this.isHardCurrent(watcher.ticket)) watcher.invalidate();
    this.onChange(this.snapshot());
  }
  snapshot({ forModel = false } = {}) {
    const { active, queue, results } = this.actions.snapshot();

    const schematics = this.game.actionAdapter?.schematicSummaries?.() ?? null;
    const value = { enabled: this.enabled, status: this.status, paused: this.status === "paused", pause_reason: this.pauseReason,
      catalog: this.catalog(), activity: clone(this.activity),
      active_action: active, queued_actions: queue, recent_outcomes: results,
      unread_query_ids: [...this.actions.unreadQueryIds],
      reflexes: this.reflexSnapshot(),
      ...(schematics ? { schematics } : {}),
      experience: this.experience.snapshot(),
      own_items: this.experience.ownItemsView(undefined, { holdsItems: item => this.furnaceHoldsItems(item) }),
      known_portals: this.experience.knownPortalsView(),
      ...(this.evidenceArchive ? { memory_recall: this.evidenceArchive.describe() } : {}),
      active, queue, recent_results: results, recovery: clone(this.recovery), revision: this.revision,
      decision_revision: this.decisionRevision, versions: clone(this.versions), next_check_at: this.conversation?.nextCheckAt || null };
    if (!forModel) return { ...value, runtime_policies: runtimePolicies({ scheduling: this.schedulingPolicy(), reflexes: this.reflexPolicy }) };
    delete value.active;
    delete value.queue;
    delete value.recent_results;
    const model = modelValue(value);
    withoutEventIds(model.experience);
    return model;
  }
  modelSnapshot() { return this.snapshot({ forModel: true }); }


  modelTaskState(value, { experienceSupplied = false, play } = {}) {
    const state = clone(value || {});
    if (isObject(state.play)) {
      delete state.play.evidence_archive;


      if (experienceSupplied) delete state.play.experience;
      else if (state.play.experience) state.play.experience = modelExperience(this.experience.snapshot());
      if (state.play.last_action_result) state.play.last_action_result = compactOutcome(state.play.last_action_result);
      if (state.play.world_id && this.worldId && state.play.world_id !== this.worldId) {
        delete state.play.activity;
        delete state.play.last_action_result;
      }

      if (Object.hasOwn(state.play, "activity") && !isDeepStrictEqual(modelValue(state.play.activity), modelValue(this.activity))) delete state.play.activity;


      const supplied = play !== undefined ? play
        : experienceSupplied ? { activity: modelValue(this.activity), recent_outcomes: this.actions.results } : null;
      if (isObject(supplied)) {
        if (Object.hasOwn(state.play, "activity") && Object.hasOwn(supplied, "activity")
          && isDeepStrictEqual(modelValue(state.play.activity), modelValue(supplied.activity))) delete state.play.activity;
        const saved = state.play.last_action_result && modelValue(state.play.last_action_result);
        if (saved && Array.isArray(supplied.recent_outcomes) && supplied.recent_outcomes.some(outcome => outcome?.id === saved.id
          && isDeepStrictEqual(modelValue(compactOutcome(outcome)), saved))) delete state.play.last_action_result;
      }
    }
    return state;
  }
  async persistExperience(patch = {}) {
    let archiveFailure;
    if (this.evidenceArchive) try { await this.evidenceArchive.flush(); } catch (error) { archiveFailure = error; }
    const journal = this.persistTaskState({ world_id: this.worldId, updated_at: stamp(this.clock),
      ...patch, experience: this.experience.exportJournal(),
      ...(this.evidenceArchive ? { evidence_archive: this.evidenceArchive.snapshot() } : {}) }, { coalesce: true });
    const personal = this.savePersonalChanges();
    const state = personal ? await Promise.all([journal, personal]).then(([value]) => value) : await journal;
    if (archiveFailure) throw archiveFailure;
    return state;
  }



  savePersonalChanges() {
    if (this.personalChangesWrite) return this.personalChangesWrite.promise;
    if (this.experience.personalRevision === this.exportedPersonalRevision) return null;
    const write = { promise: null, revision: null };
    const finished = () => { if (this.personalChangesWrite === write) this.personalChangesWrite = null; };
    this.personalChangesWrite = write;
    write.promise = Promise.resolve(this.persistPersonalChanges(() => {

      finished();
      write.revision = this.exportedPersonalRevision = this.experience.personalRevision;
      return this.experience.exportPersonalChanges();
    })).then(finished, error => {
      finished();

      if (write.revision !== null && this.exportedPersonalRevision === write.revision) this.exportedPersonalRevision = null;
      throw error;
    });
    return write.promise;
  }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }


  playerUsedPortal(use) {
    if (this.closed || !use?.player) return;
    if (this.experience.recordPlayerPortal(use)) Promise.resolve(this.persistExperience()).catch(this.onError);
    const active = this.actions.active, following = active?.name === "follow" && active.args?.player === use.player;
    this.log({ kind: "play_player_used_portal", use: clone(use), following });
    this.changed();
    if (!following && this.enabled) this.requestDecision("player_used_portal");
  }
  start() {
    if (this.closed || this.started) return;
    this.started = true;
    const reflex = value => this.reflexChanged(value);
    this.game.on?.("reflex", reflex);
    this.unsubscribers.push(() => this.game.off?.("reflex", reflex));
    const threat = value => this.threatChanged(value);
    this.game.on?.("threat", threat);
    this.unsubscribers.push(() => this.game.off?.("threat", threat));
    const portal = value => this.playerUsedPortal(value);
    this.game.on?.("portal_use", portal);
    this.unsubscribers.push(() => this.game.off?.("portal_use", portal));
    this.game.configureReflexes?.(this.reflexPolicy);
    this.syncReflexPermission();
    if (!this.enabled) { this.changed(); return; }
    const opponentDeath = ({ player, entity_id }) => {
      this.versions.lifecycle++;
      const active = this.actions.active;
      const pursuing = (player != null && active?.args?.player === player)
        || (entity_id != null && (active?.args?.target?.entity_id === entity_id || active?.args?.attack?.entity_id === entity_id));

      this.actions.cancel("My opponent died. That encounter is over.", { keepActive: !pursuing || active.name === "combat" });
      this.experience.event("nemesis_opponent_death", "My opponent died. That encounter ended.", { player });
      Promise.resolve(this.persistExperience()).catch(this.onError);
      this.changed();
      this.requestDecision("nemesis_opponent_death");
    };
    this.game.on?.("nemesis_opponent_death", opponentDeath);
    this.unsubscribers.push(() => this.game.off?.("nemesis_opponent_death", opponentDeath));
    const observe = () => this.observe(this.game.observe());
    for (const name of ["observation", "death", "respawn"]) {
      this.game.on?.(name, observe);
      this.unsubscribers.push(() => this.game.off?.(name, observe));
    }
    const disconnect = () => { this.connectionEnded = true; this.setAvailability("stopped", "The game connection ended."); };
    for (const name of ["end", "disconnect", "disconnected"]) {
      this.game.on?.(name, disconnect);
      this.unsubscribers.push(() => this.game.off?.(name, disconnect));
    }
    this.unsubscribers.push(this.conversation.subscribe("message_received", () => {
      this.versions.conversation++;


      this.changed();
    }));
    if (!this.hasRevisitEvent)
      this.unsubscribers.push(this.conversation.subscribe("time_elapsed", () => this.requestDecision("revisit_elapsed")));
    this.observe(this.game.observe(), true);
    this.changed();
  }
  humanNames(observation) {
    for (const value of [observation.human_player_names, observation.online_human_player_names,
      observation.other_online_player_names])
      if (Array.isArray(value)) return [...new Set(value)].sort();
    return null; // A fake/minimal game without roster data is not proof of an empty server.
  }
  observe(observation, initial = false) {
    if (!this.enabled || this.closed || !observation) return;
    const current = { connected: !this.connectionEnded && observation.connected !== false, alive: observation.self?.is_alive !== false,
      connection_confirmed: observation.connected === true, life_confirmed: observation.self?.is_alive === true,
      dimension: observation.world?.dimension || null, humans: this.humanNames(observation),
      difficulty: observation.world?.difficulty ?? null,
      game_mode: observation.self?.game_mode ?? null,
      health: observation.self?.health_points ?? null,
      oxygen: observation.self?.oxygen_bar?.capacity === ENVIRONMENT_POLICY.oxygen_capacity ? observation.self.oxygen_bar.filled : null,
      death: JSON.stringify(observation.self?.last_death || null),
      respawn: JSON.stringify(observation.self?.last_respawn || null),

      in_bed: observation.self?.view?.pose === "sleeping" };
    const previous = this.previousObservation;
    const policyBefore = previous && !initial ? { observation: clone(previous), versions: { ...this.versions },
      actions: actionPolicyState(this.actions) } : null;
    this.previousObservation = current;
    this.reflexTransition = previous && previous.dimension !== current.dimension ? "dimension_changed" : null;
    const airBand = oxygenBand(current.oxygen), previousAirBand = this.lastOxygenBand;
    if (airBand !== null) this.lastOxygenBand = airBand;
    const experienceChanged = this.experience.observe(observation, { activeAction: this.actions.active,
      blockName: this.game.loadedBlockName ? position => this.game.loadedBlockName(position) : null,
      portals: this.game.nearbyPortals?.() ?? null });
    const status = !current.connected ? "stopped" : current.humans?.length === 0 ? "paused" : "active";
    const reason = !current.connected ? "The game connection ended."
      : status === "paused" ? "No human players are online." : null;
    this.setAvailability(status, reason, initial);
    this.syncReflexPermission();
    if (initial || !previous) {
      this.lavaPresent = observation.self?.motion?.in_lava === true;
      this.lastGroundedY = observation.self?.motion?.on_ground === true ? observation.self?.position?.y ?? null : null;
      this.previousVerticalVelocity = observation.self?.motion?.velocity?.y ?? null;
      return;
    }
    const lifecycle = previous.connected !== current.connected || previous.alive !== current.alive
      || previous.dimension !== current.dimension || previous.death !== current.death || previous.respawn !== current.respawn;
    const roster = JSON.stringify(previous.humans) !== JSON.stringify(current.humans);
    const difficultyChanged = previous.difficulty !== current.difficulty;

    const gameModeChanged = previous.game_mode !== current.game_mode;
    const damaged = typeof current.health === "number" && typeof previous.health === "number" && current.health < previous.health;


    if (damaged) this.clearDefenseReentry("observed_damage");
    const dangerIncreased = damaged && healthBand(current.health) < healthBand(previous.health);
    const lowOxygen = current.alive && airBand !== null && airBand < 3
      && (previousAirBand === null || airBand < previousAirBand);
    const motion = this.motionChange(observation, current, previous);

    const leftBed = previous.in_bed && !current.in_bed && current.connected && current.alive;
    if (lifecycle) {
      this.versions.lifecycle++;
      this.defenseSupersededActionId = this.actions.active?.id || null;
      this.clearRecentFlee("lifecycle_changed");
      this.clearDefenseReentry("lifecycle_changed");
      this.defenseExplosives.clear();


      if (!current.alive || previous.dimension !== current.dimension && !crossesDimension(this.actions.active))
        this.actions.cancel(!current.alive ? "I died before that action finished." : "I moved to another dimension.");
    }





    const combatResponding = ["combat", "flee"].includes(this.actions.active?.name) && this.actions.active.status === "running";



    const criticallyHurt = dangerIncreased && current.health <= ENVIRONMENT_POLICY.critical_health_hp;
    if (roster || difficultyChanged || gameModeChanged || dangerIncreased || motion || lowOxygen) this.observationChanged();
    if (dangerIncreased && (!combatResponding || criticallyHurt) || lowOxygen || ["entered_lava", "dangerous_fall"].includes(motion))
      this.versions.hazard++;
    if (criticallyHurt) this.log({ kind: "play_defense_hazard_escalated", reason: "critical_health",
      health: current.health, previous_health: previous.health });
    this.extinguish(observation);
    this.unbury(observation);
    this.leaveBreath(observation);
    if (!lowOxygen) this.keepBreathing(observation, current, previous);
    if (lowOxygen) {
      this.selfPreserve("low_oxygen", observation);
      this.log({ kind: "play_oxygen_band_entered", oxygen_bar: { filled: current.oxygen, capacity: ENVIRONMENT_POLICY.oxygen_capacity },
        band: airBand, previous_band: previousAirBand, position: clone(observation.self?.position) });
      this.experience.event("hazard", current.oxygen === 0 ? "I've run out of air." : "My air supply is running low.",
        { hazard: "low_oxygen", position: observation.self?.position });
    }
    if (experienceChanged || lowOxygen) Promise.resolve(this.persistExperience()).catch(this.onError);
    if (leftBed) this.pickUpOwnBed(observation, current);
    if (lifecycle || roster || difficultyChanged || gameModeChanged || damaged || motion || lowOxygen || leftBed) {
      this.changed();
      const decisionReason = lifecycle ? "lifecycle_changed" : roster ? "human_roster_changed"
        : difficultyChanged ? "difficulty_changed" : gameModeChanged ? "game_mode_changed" : lowOxygen ? "low_oxygen" : motion || (damaged ? "damage_received" : "left_bed");
      this.log({ kind: "play_policy_applied", policy_id: "play.environment_interrupts", phase: "decision_invalidation",
        reason: decisionReason, thresholds: ENVIRONMENT_POLICY,
        condition: { lifecycle, roster_changed: roster, difficulty_changed: difficultyChanged, game_mode_changed: gameModeChanged, damaged,
          lower_health_band: dangerIncreased, combat_responding: combatResponding, critical_health: criticallyHurt,
          lower_oxygen_band: lowOxygen, oxygen_band: airBand, previous_oxygen_band: previousAirBand,
          motion_transition: motion, left_bed: leftBed },
        before: policyBefore,
        after: { observation: clone(current), versions: { ...this.versions }, actions: actionPolicyState(this.actions),
          decision_effect: this.versions.lifecycle !== policyBefore.versions.lifecycle || this.versions.hazard !== policyBefore.versions.hazard
            ? "hard_invalidation" : roster || difficultyChanged || gameModeChanged || dangerIncreased || motion || lowOxygen ? "semantic_review" : "wake_only",
          decision_request_reason: decisionReason } });
      this.requestDecision(decisionReason);
    } else if (experienceChanged) this.changed();
    this.sleepWithPlayers(current);

    if (current.alive) this.eating.observed(observation);
  }
  motionChange(observation, current, previous) {
    const motion = observation.self?.motion || {}, y = observation.self?.position?.y;
    const vy = motion.velocity?.y;
    const previousVy = this.previousVerticalVelocity;
    this.previousVerticalVelocity = Number.isFinite(vy) ? vy : null;
    const lava = motion.in_lava === true;
    let reason = null;
    if (typeof motion.in_lava === "boolean" && lava !== this.lavaPresent) {
      reason = lava ? "entered_lava" : "left_lava";
      this.lavaPresent = lava;
      if (lava) this.experience.event("hazard", "I entered lava and need to check where I'm going.",
        { position: observation.self?.position, hazard: "lava" });
    }
    const supportBlock = observation.world?.body_blocks?.below_feet_block;
    const supportName = typeof supportBlock === "string" ? supportBlock : supportBlock?.name;
    const supportCollision = motion.collided_vertically === true && Number.isFinite(vy)
      && vy >= ENVIRONMENT_POLICY.support_collision_velocity_min && vy <= ENVIRONMENT_POLICY.support_collision_velocity_max
      && typeof supportName === "string" && supportName.length > 0
      && !["air", "cave_air", "void_air"].includes(supportName);


    const feetBlock = observation.world?.body_blocks?.feet_point_block;
    const climbing = ["ladder", "vine"].includes(typeof feetBlock === "string" ? feetBlock : feetBlock?.name);
    if (!current.alive || current.dimension !== previous.dimension) {
      this.fallEpisode = null;
      this.lastGroundedY = null;
    } else if (motion.on_ground === true || supportCollision || climbing || motion.in_water === true || lava) {
      if (this.fallEpisode?.dangerous) reason ||= "fall_ended";
      this.fallEpisode = null;
      this.lastGroundedY = motion.on_ground === true || supportCollision || climbing ? y : null;
    } else if (motion.on_ground === false && Number.isFinite(y) && motion.in_water !== true && !lava) {



      if (this.fallEpisode && Number.isFinite(previousVy) && previousVy < ENVIRONMENT_POLICY.interrupted_descent_previous_velocity_below
        && Number.isFinite(vy) && vy - previousVy > ENVIRONMENT_POLICY.interrupted_descent_upward_delta_above) {
        if (this.fallEpisode.dangerous) reason ||= "fall_ended";
        this.fallEpisode = null;
        this.lastGroundedY = null;
      }
      this.fallEpisode ||= { origin: Number.isFinite(this.lastGroundedY) ? this.lastGroundedY : y, dangerous: false };



      if (!this.fallEpisode.plan) {
        const route = this.game.plannedFall?.();
        if (route?.from === "route") this.fallEpisode.plan = { next: route.next, fall: route.fall };
      }





      if (!this.fallEpisode.dangerous && this.fallEpisode.origin - y > ORDINARY_DROP_BLOCKS + ENVIRONMENT_POLICY.fall_trigger_margin_blocks
        && !["creative", "spectator"].includes(observation.self?.game_mode) && !this.plannedFall(observation, vy)) {
        this.fallEpisode.dangerous = true;
        reason ||= "dangerous_fall";
        this.experience.event("hazard", "I've dropped more than three blocks and I'm still in the air.",
          { position: observation.self?.position, hazard: "falling", velocity: motion.velocity,
            measured_drop_blocks: +(this.fallEpisode.origin - y).toFixed(2), reference_height: this.fallEpisode.origin });
      }
    }
    const escape = this.actions.active?.origin === "self_preservation" && this.selfPreservation?.hazard === "lava" ? this.selfPreservation : null;
    const feet = observation.self?.position, cleared = escape?.origin && feet && !lava
      ? Math.hypot(feet.x - escape.origin.x, feet.z - escape.origin.z) : null;
    if (cleared !== null && cleared >= SELF_PRESERVATION_POLICY.lava_escape_clear_blocks) {
      const before = actionPolicyState(this.actions);
      this.actions.cancel("I'm out of the lava and clear of it.");
      this.log({ kind: "play_policy_applied", policy_id: "play.self_preservation", phase: "escape_finished", reason: "cleared_lava",
        thresholds: SELF_PRESERVATION_POLICY, condition: { in_lava: false, position: clone(feet), escape_origin: clone(escape.origin),
          horizontal_distance_from_origin: +cleared.toFixed(2) }, before, after: { ...actionPolicyState(this.actions), escape_action_stopped: true } });
    }
    if (reason === "entered_lava" && this.selfPreserve("lava", observation)) Promise.resolve(this.persistExperience()).catch(this.onError);
    else if (["entered_lava", "dangerous_fall"].includes(reason)) {


      const before = actionPolicyState(this.actions);
      this.actions.cancel(reason === "entered_lava"
        ? "I entered lava and need to reconsider what I'm doing." : "I started falling dangerously and need to reconsider what I'm doing.");
      this.log({ kind: "play_policy_applied", policy_id: "play.environment_interrupts", phase: "action_cancellation",
        reason, thresholds: ENVIRONMENT_POLICY,
        condition: { in_lava: lava, on_ground: motion.on_ground ?? null, in_water: motion.in_water ?? null,
          support_collision: supportCollision, vertical_velocity: vy ?? null, previous_vertical_velocity: previousVy ?? null,
          reference_height: this.fallEpisode?.origin ?? null, feet_y: y ?? null,
          measured_drop_blocks: this.fallEpisode ? this.fallEpisode.origin - y : null, planned_fall_check: this.fallEpisode?.check ?? null },
        before, after: { ...actionPolicyState(this.actions), cancellation_requested: true, escape_tactic_selected: false } });
      Promise.resolve(this.persistExperience()).catch(this.onError);
    }
    return reason;
  }














  plannedFall(observation, vy) {
    const planned = this.game.plannedFall?.(this.fallEpisode.plan ?? null), y = observation.self?.position?.y;
    if (!planned || !Number.isFinite(y)) { this.fallEpisode.check = { planned_fall: null }; return false; }
    const drop = this.fallEpisode.origin - y, speed = Number.isFinite(vy) ? Math.max(0, -vy) / 20 : 0;
    const check = followsPlannedFall(planned, { drop, speed });
    const condition = { planned_fall: planned.fall, next_point: planned.next, plan_from: planned.from, stop: planned.stop, column_stop: planned.column_stop ?? null,
      off_column_blocks: planned.off_column ?? null, judged_by: check.column, expected_fall_blocks: check.blocks };
    this.fallEpisode.check = { ...condition, holds: check.holds };
    if (!check.holds) return false;
    this.fallEpisode.plan ||= { next: planned.next, fall: planned.fall };
    if (!this.fallEpisode.planned) this.log({ kind: "play_policy_applied", policy_id: "play.environment_interrupts", phase: "planned_fall_continued",
      reason: "planned_fall", thresholds: { ...ENVIRONMENT_POLICY, planned_column_reach_blocks: PLANNED_COLUMN_REACH_BLOCKS },
      condition: { ...condition, reference_height: this.fallEpisode.origin, feet_y: y, measured_drop_blocks: +drop.toFixed(2), vertical_velocity: vy ?? null },
      after: { action_cancelled: false } });
    this.fallEpisode.planned = true;
    return true;
  }
  setAvailability(status, reason, initial = false) {
    if (this.status === status && this.pauseReason === reason) return;
    const old = this.status;
    this.status = status;
    this.pauseReason = reason;
    this.syncReflexPermission();
    this.versions.lifecycle++;
    if (status !== "active") {
      this.defenseSupersededActionId = this.actions.active?.id || null;
      this.clearRecentFlee("play_unavailable");
      this.clearDefenseReentry("play_unavailable");
      this.defenseExplosives.clear();
      this.conversation?.clearTimer();
      this.clearRetry();
      this.recovery = null;
      this.retryAttempt = 0;
      this.pendingWake = null;
      this.pendingDecision = false;
      this.actions.cancel(reason);
    }
    this.log({ kind: status === "active" ? "play_resumed" : status === "paused" ? "play_paused" : "play_stopped", reason });
    this.experience.event(status === "active" ? "resume" : status === "paused" ? "pause" : "stop",
      reason || "Human players returned; I need a fresh decision before acting.");
    if (!initial) Promise.resolve(this.persistExperience()).catch(this.onError);
    this.changed();
    if (!initial && old !== "active" && status === "active") this.requestDecision("human_returned");
  }
  canDecide() { return this.enabled && !this.closed && this.status === "active"; }
  captureTicket(parts = {}, expectedActionIds = null, fleeEvidence = null) {


    const key = fleeEvidence?.recent_flee?.response === "flee" && fleeEvidence.recent_flee.threat_set_confirmed === true
      ? fleeKey(fleeEvidence.recent_flee) : null;
    const expectedFlee = key && Number.isFinite(fleeEvidence?.health)
      ? { key, health: fleeEvidence.health } : null;
    return { ...clone(this.versions), ...parts, decision_revision: ++this.decisionRevision,
      expected_flee: expectedFlee,
      expected_action_ids: expectedActionIds ?? [this.actions.active, ...this.actions.queue].filter(Boolean).map(action => action.id) };
  }
  isHardCurrent(ticket) {
    return this.canDecide() && Boolean(ticket)
      && ["lifecycle", "intent", "hazard"].every(key => ticket[key] === this.versions[key]);
  }
  reviewChanges(ticket) {
    if (!ticket) return ["missing_decision_snapshot"];
    const changes = [];
    const expectedFlee = this.defenseFlee?.threat_set_confirmed === true
      && ticket.expected_flee?.key === fleeKey(this.defenseFlee)
      && ticket.expected_flee?.health === this.previousObservation?.health ? ticket.expected_flee.key : null;
    if (ticket.conversation !== this.versions.conversation) changes.push("conversation_changed");
    if (ticket.observation !== this.versions.observation) {
      const observations = this.observationChanges.filter(value => value.revision > ticket.observation);
      if (!expectedFlee || observations.length !== this.versions.observation - ticket.observation
        || observations.some(value => value.expected_flee !== expectedFlee)) changes.push("observation_changed");
    }
    if (ticket.outcome !== this.versions.outcome) {
      const outcomes = this.outcomeChanges.filter(value => value.revision > ticket.outcome);
      const expected = new Set(ticket.expected_action_ids || []);





      if (outcomes.length !== this.versions.outcome - ticket.outcome || outcomes.some(value => !value.meal &&
        !(expectedFlee && value.expected_flee === expectedFlee)
        && (value.status !== "completed" || !expected.has(value.id) || value.requires_review)))
        changes.push("unexpected_action_result");
    }
    return changes;
  }



  effectChanges(ticket) {
    const changes = this.reviewChanges(ticket);
    return ticket?.defers_new_conversation ? changes.filter(change => change !== "conversation_changed") : changes;
  }
  isCurrent(ticket) {
    return this.isHardCurrent(ticket) && this.effectChanges(ticket).length === 0;
  }
  watchTicket(ticket, invalidate) {
    const watcher = { ticket, invalidate };
    this.ticketWatchers.add(watcher);
    if (!this.isHardCurrent(ticket)) invalidate();
    return () => this.ticketWatchers.delete(watcher);
  }
  requestDecision(reason = "play_changed", details = {}) {
    if (!this.canDecide()) return;
    if (this.retryTimer !== null && ["stale_decision", "action_result"].includes(reason)) return;
    if (this.pendingWake) { this.pendingWake.reasons.add(reason); return; }
    this.pendingDecision = true;
    const wake = this.pendingWake = { reasons: new Set([reason]), details: clone(details) };
    queueMicrotask(() => {
      if (this.pendingWake !== wake || !this.canDecide()) return;
      this.pendingWake = null;
      const event = { reasons: [...wake.reasons], at: stamp(this.clock), ...wake.details };
      this.log({ kind: "play_event", event });
      for (const listener of this.listeners) listener({ data: { event }, exit: "done" });
    });
  }
  discard(ticket, reason = "The situation changed while I was deciding.") {
    if (ticket) this.stagedQueryReads.delete(ticket);
    this.log({ kind: "play_decision_discarded", reason, ticket: clone(ticket), current: clone(this.versions),
      hard_changes: !this.canDecide() ? ["play_unavailable"]
        : ["lifecycle", "intent", "hazard"].filter(key => ticket?.[key] !== this.versions[key]),
      review_changes: this.reviewChanges(ticket) });
    this.requestDecision("stale_decision");
  }
  validate(decision, ticket) {
    this.observe(this.game.observe());
    if (!this.isCurrent(ticket)) return { valid: false, reason: "The situation changed while this decision was being made." };
    if (ticket.expected_flee && (ticket.observation !== this.versions.observation || ticket.outcome !== this.versions.outcome)) {
      const progress = `${this.versions.observation}:${this.versions.outcome}`;
      if (this.acceptedFleeProgress.get(ticket) !== progress) {
        this.acceptedFleeProgress.set(ticket, progress);
        this.log({ kind: "play_decision_progress_accepted", reason: "known_flee_progress", ticket: clone(ticket), current: clone(this.versions) });
      }
    }
    if (decision.activity !== null && decision.activity !== undefined) {
      const value = decision.activity;
      if (!isObject(value) || typeof value.intent !== "string" || typeof value.reason !== "string"
        || !Array.isArray(value.next_steps) || value.next_steps.some(step => typeof step !== "string"))
        return { valid: false, reason: "The activity needs an intent, a reason, and a list of next steps." };
    }
    if (decision.action !== null && decision.action !== undefined) {
      const { mode, actions } = decision.action;
      if (!MODES.has(mode) || !Array.isArray(actions) || actions.length > 32
        || actions.some(action => !isObject(action) || typeof action.name !== "string" || !isObject(action.args)))
        return { valid: false, reason: "The action request needs a supported mode and named actions with arguments." };
      if (["keep", "stop"].includes(mode) && actions.length)
        return { valid: false, reason: "Keeping or stopping an action does not accept a new action list." };
      if (["start", "queue", "replace"].includes(mode) && !actions.length)
        return { valid: false, reason: "Starting, queuing, or replacing actions needs an action list." };
      const catalog = this.catalog();
      if (catalog.length && actions.some(action => !catalog.some(item => item.name === action.name)))
        return { valid: false, reason: "That action is not available in the current action catalog." };
    }
    return { valid: true, reason: null };
  }
  async applyDecision(decision, ticket) {
    let check = this.validate(decision, ticket);
    if (!check.valid) { this.rejectDecision(ticket, check.reason); return { applied: false }; }
    if (ticket?.defers_new_conversation && ticket.conversation !== this.versions.conversation)
      this.log({ kind: "play_decision_conversation_deferred", ticket: clone(ticket), current: clone(this.versions) });
    if (decision.activity !== null && decision.activity !== undefined) {
      const activity = clone(decision.activity);
      await this.persistTaskState({ activity, world_id: this.worldId, updated_at: stamp(this.clock) });

      check = this.validate(decision, ticket);
      if (!check.valid) {
        await this.persistTaskState({ activity: clone(this.activity), world_id: this.worldId, updated_at: stamp(this.clock) });
        this.rejectDecision(ticket, check.reason);
        return { applied: false };
      }
      this.experience.activity(this.activity, activity);
      this.activity = activity;
      this.versions.intent++;
      Promise.resolve(this.persistExperience({ activity })).catch(this.onError);
    }
    const capturedQueries = this.stagedQueryReads.get(ticket);
    this.stagedQueryReads.delete(ticket);
    if (capturedQueries) this.actions.consumeQueryResults(capturedQueries,
      { decision_revision: ticket.decision_revision, ticket: clone(ticket) });
    if (decision.action) {
      const { actions } = decision.action;
      let { mode } = decision.action;
      const actionContext = { activity_context: activityContext(this.activity) };




      const sameFlee = actions.length === 1 && actions[0].name === "flee" && this.actions.active?.origin === "defensive_combat"
        && this.actions.active.status === "running" && (this.actions.active.name === "flee" || this.actions.active.phase === "fleeing")
        && sameThreat(actions[0].args.target, this.actions.active.args.target);
      const overDefense = DEFENSE_POLICY.chosen_first && actions.length > 0 && !sameFlee && this.previousObservation?.alive !== false
        && (mode === "start" && this.defenseOnly() || mode === "replace" && [this.actions.active, ...this.actions.queue].some(action => action?.origin === "defensive_combat"));
      const response = overDefense ? this.actions.publicAction([this.actions.active, ...this.actions.queue].find(action => action?.origin === "defensive_combat")) : null;
      if (overDefense) mode = "replace";
      if (["stop", "replace"].includes(mode)) {
        this.defenseSupersededActionId = this.actions.active?.id || null;
        this.clearRecentFlee("explicit_decision");
      }
      if (["stop", "replace"].includes(mode)) {
        const recent = this.defenseReentries.get(threatKey(this.defenseLastResponseTarget));
        const target = this.actions.active?.origin === "defensive_combat" ? this.actions.active.args?.target
          : recent?.expires_at > this.clock.now() ? recent.target : null;


        const entry = target && this.rememberDefenseResponse(target, "explicit_decision");
        if (entry) {
          this.defenseYieldUntil = entry.defer_until;
          this.log({ kind: "play_defense_yielded", until: new Date(this.defenseYieldUntil).toISOString(), mode,
            target: clone(target), emergency_bypass: true });
        }
      }
      if (mode === "stop") this.actions.cancel("I chose to stop the current action.");
      else if (mode !== "keep" && this.previousObservation?.alive === false)
        this.noteBlockedAction(actions[0], "I can't do that while I'm waiting to respawn.");
      else if (mode === "replace") {
        const batchId = this.actions.replace(actions, overDefense ? "I chose what to do about the threat myself, so I stopped the automatic response."
          : "I changed what I wanted to do.", actionContext);
        if (overDefense && batchId) {
          const now = this.clock.now();
          this.defenseChoice = { batch_id: batchId, actions: actions.map(action => action.name), mode: decision.action.mode,
            replaced_response: response && { id: response.id, name: response.name, phase: response.phase ?? null, target: clone(response.args?.target ?? null) },
            chosen_at: new Date(now).toISOString(), until: now + DEFENSE_POLICY.chosen_first_ms, threat_seen: false };
          this.log({ kind: "play_defense_yielded_to_choice", policy_id: "play.defense_bounds", choice: clone(this.defenseChoice),
            health: this.previousObservation?.health ?? null });
        }
      }
      else if (mode === "queue") this.actions.enqueue(actions, actionContext);
      else if (mode === "start") {

        const meals = [this.actions.active, ...this.actions.queue].filter(Boolean);
        if (meals.every(action => action.origin === EAT_ORIGIN && action.status !== "cancelling")) this.actions.enqueue(actions, actionContext);
        else if (sameFlee)
          this.log({ kind: "play_action_coalesced", reason: "same_flee_already_running", request: clone(actions[0]),
            active_action_id: this.actions.active.id });
        else this.noteBlockedAction(actions[0], "I'm already doing something; I need to keep, queue, or replace it.");
      }
    }
    this.changed();


    ticket.intent = this.versions.intent;
    return { applied: true, task_state: clone(this.getTaskState()) };
  }
  rejectDecision(ticket, reason) {
    if (ticket) this.stagedQueryReads.delete(ticket);
    if (!this.isCurrent(ticket)) this.discard(ticket, reason);
    else this.scheduleRecovery("invalid_decision", { message: reason });
  }
  stageQueryReads(captured, ticket) {
    if (!ticket || !this.isCurrent(ticket) || !Array.isArray(captured)) return;
    this.stagedQueryReads.set(ticket, clone(captured.filter(receipt => isQuery(receipt) && !receipt.details?.query_summary)));
  }
  noteBlockedAction(action, message) {
    const outcome = { id: randomUUID(), name: action.name, args: clone(action.args), status: "failed", message,
      started_at: null, finished_at: stamp(this.clock) };
    this.actions.retainOutcome(outcome);
    this.actionChanged("result", outcome);
  }
  actionChanged(kind, action, report = null) {
    if (this.closed) {



      if (kind === "result" && this.experience.actionContexts.has(action.id)) {
        this.experience.outcome(action);
        Promise.resolve(this.persistExperience()).catch(this.onError);
      }
      return;
    }
    this.trackFlee(kind, action);
    this.syncReflexPermission();
    if (kind === "started") this.experience.actionStarted(action);
    if (kind === "progress") this.experience.actionProgress(action, report);
    if (kind === "progress" && action.name === "sleep" && report?.kind === "block_placed" && /_bed$/.test(report.actual?.name || "")) this.noteOwnBed(report);
    if (kind === "progress" && report?.kind === "portal_crossed" && this.experience.recordPortalTravel(report))
      Promise.resolve(this.persistExperience()).catch(this.onError);
    if (kind === "result") {
      try { this.game.refreshObservation?.(); }
      catch (error) {


        this.log({ kind: "play_observation_refresh_failed", error: errorInfo(error) });
        this.onError(error);
      }
      this.versions.outcome++;
      if (action.origin === "self_preservation") this.selfPreservationFinished(action);
      if (action.name === "sleep") this.sleepFinished(action);
      const details = action.details;
      if (action.name === "combat" && action.origin === "defensive_combat" && action.status === "partial"
        && details?.reason === "out_of_sight" && details.last_phase === "fighting"
        && details.attempted_strikes === 0 && details.confirmed_damage_events === 0 && details.received_damage_events === 0
        && Number.isFinite(details.health_before) && details.health_before === details.health_after)
        this.rememberDefenseResponse(action.args?.target, "sight_lost_without_damage", action.id);
      const expectedFlee = action.origin === "defensive_combat" && action.status === "completed"
        && (action.name === "flee" && details?.reason === "distance_reached"
          || action.name === "combat" && details?.reason === "fled" && details.attempted_strikes === 0 && details.confirmed_damage_events === 0)
        && details.received_damage_events === 0
        && Number.isFinite(details.health_before) && details.health_before === details.health_after
        && threatKeys(details.escape_assessment?.threats)
        && this.defenseFlee?.action_id === action.id ? fleeKey(this.defenseFlee) : null;

      const meal = action.origin === EAT_ORIGIN;
      if (meal) this.eating.finished(action);
      this.outcomeChanges.push({ revision: this.versions.outcome, id: action.id,
        status: action.status, requires_review: isQuery(action) || action.name === "combat" || action.name === "flee" && action.origin === "defensive_combat", expected_flee: expectedFlee,
        ...(meal ? { meal: true } : {}) });
      if (this.outcomeChanges.length > 128) this.outcomeChanges.shift();
      this.log({ kind: "play_outcome_available", outcome: action });
      this.experience.outcome(action);
      if (action.name === "smelt") this.noteFurnace(action);
      if (action.evidence_id) {
        const retained = this.actions.results.find(value => value.id === action.id);
        if (retained) retained.evidence_id = action.evidence_id;
      }
      if (!this.closed) {
        Promise.resolve(this.persistExperience({ activity: clone(this.activity),
          last_action_result: modelValue(compactOutcome(action)) })).catch(this.onError);
        const key = JSON.stringify([action.name, action.args]);
        const pickup = action.origin === OWN_ITEM_PICKUP_ORIGIN || meal;
        if (pickup && !meal && ["failed", "unknown", "partial"].includes(action.status)) {
          const cell = action.args?.center;
          this.ownItemPickupFailures.set(`${this.previousObservation?.dimension}:${cell?.x},${cell?.y},${cell?.z}`, this.clock.now());
        }


        if (!pickup && ["failed", "unknown"].includes(action.status)) {
          this.sameFailureCount = this.lastFailedAction === key ? this.sameFailureCount + 1 : 1;
          this.lastFailedAction = key;
        } else if (!pickup) { this.lastFailedAction = null; this.sameFailureCount = 0; }


        if (meal) this.log({ kind: "play_decision_wake_coalesced", reason: "meal", action_id: action.id, status: action.status });


        else if (pickup && this.actions.queue.length) this.log({ kind: "play_decision_wake_coalesced", reason: "own_item_pickup",
          action_id: action.id, status: action.status, next_action_id: this.actions.queue[0].id });
        else if (this.sameFailureCount > 1) {
          this.retryAttempt = Math.max(this.retryAttempt, this.sameFailureCount - 2);
          this.scheduleRecovery("repeated_action_failure");
        } else if (action.status !== "completed" || !(action.batch?.remaining_count > 0))
          this.requestDecision("action_result");
        else this.log({ kind: "play_decision_wake_coalesced", reason: "batch_progress", action_id: action.id,
          batch_id: action.batch.id, remaining_count: action.batch.remaining_count });
      }
    }
    this.changed();
  }
  schedulingPolicy() {
    return { first_revisit_seconds: this.firstRevisitSeconds, default_revisit_seconds: this.defaultRevisitSeconds,
      in_bed_revisit_seconds: this.inBedRevisitSeconds };
  }
  scheduleRevisit(delaySeconds, minimumSeconds = 1, record = this.record, configuration = null) {
    const previous = this.schedulingPolicy();
    const next = configuration ? validateSchedulingPolicy(configuration) : previous;
    if (!this.enabled) return this.conversation.schedule(delaySeconds, minimumSeconds, record);
    if (!this.canDecide()) { this.conversation.clearTimer(); return; }
    if (this.retryTimer !== null) return;

    const first = this.firstRevisit && delaySeconds == null;
    this.firstRevisit = false;
    const requested = delaySeconds ?? (first ? next.first_revisit_seconds : next.default_revisit_seconds);
    const originalMinimum = minimumSeconds;
    if (this.previousObservation?.in_bed && !this.actions.active && !this.actions.queue.length
      && requested < next.in_bed_revisit_seconds && minimumSeconds < next.in_bed_revisit_seconds)
      minimumSeconds = next.in_bed_revisit_seconds;
    this.conversation.schedule(requested, minimumSeconds, record);
    this.firstRevisitSeconds = next.first_revisit_seconds;
    this.defaultRevisitSeconds = next.default_revisit_seconds;
    this.inBedRevisitSeconds = next.in_bed_revisit_seconds;
    if (!isDeepStrictEqual(previous, next)) this.log({ kind: "play_policy_configured", policy_id: "play.scheduling",
      reason: "schedule_revisit_inputs", before: previous, after: next }, record);
    if (minimumSeconds !== originalMinimum) {
      this.log({ kind: "play_revisit_extended", policy_id: "play.scheduling", reason: "in_bed_idle", requested_seconds: requested,
        minimum_seconds: minimumSeconds }, record);
    }
    this.log({ kind: "play_policy_applied", policy_id: "play.scheduling",
      reason: minimumSeconds !== originalMinimum ? "in_bed_idle" : first ? "first_revisit" : delaySeconds == null ? "null_delay_fallback" : "requested_delay",
      before: { requested_seconds: delaySeconds, minimum_seconds: originalMinimum },
      after: { effective_seconds: Math.ceil(Math.max(requested, minimumSeconds) * 1000) / 1000, next_check_at: this.conversation.nextCheckAt },
      policy: this.schedulingPolicy() }, record);
    this.changed();
  }
  flowStarted() {
    this.runningFlows++;
    this.pendingDecision = false;
    if (this.retryTimer !== null) this.clearRetry();
    if (this.recovery) { this.recovery.status = "retrying"; this.log({ kind: "play_recovery_started", recovery: clone(this.recovery) }); this.changed(); }
  }
  flowFinished({ error = null, discarded = false } = {}) {
    this.runningFlows = Math.max(0, this.runningFlows - 1);
    if (!this.canDecide()) return;
    if (error) { this.scheduleRecovery("decision_failed", errorInfo(error)); return; }
    if (discarded) return;
    if (this.retryTimer !== null) return;
    if (this.recovery) this.log({ kind: "play_recovery_completed" });
    this.recovery = null;
    this.retryAttempt = 0;

    if (!this.conversation.nextCheckAt && !this.pendingDecision && !this.runningFlows) {
      this.log({ kind: "play_policy_applied", policy_id: "play.initiative", reason: "flow_ended_without_schedule",
        before: { next_check_at: null }, after: { requested_seconds: this.defaultRevisitSeconds } });
      this.scheduleRevisit(null);
    }
    this.changed();
  }
  scheduleRecovery(reason, error) {
    if (!this.canDecide() || this.retryTimer !== null) return;
    this.conversation.clearTimer();
    const delay = Math.min(RECOVERY_POLICY.maximum_seconds,
      RECOVERY_POLICY.initial_seconds * RECOVERY_POLICY.multiplier ** Math.min(this.retryAttempt++, RECOVERY_POLICY.exponent_limit));
    this.recovery = { status: "waiting", reason, attempt: this.retryAttempt,
      next_retry_at: new Date(this.clock.now() + delay * 1000).toISOString() };

    this.log({ kind: "play_recovery_scheduled", policy_id: "play.recovery", policy: { ...RECOVERY_POLICY },
      reason, before: { attempt: this.retryAttempt - 1 }, after: { delay_seconds: delay, attempt: this.retryAttempt },
      recovery: clone(this.recovery), error });
    this.retryTimer = this.clock.setTimeout(() => {
      this.retryTimer = null;
      this.requestDecision("recovery_retry");
    }, delay * 1000);
    this.changed();
  }
  clearRetry() {
    if (this.retryTimer !== null) this.clock.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }
  cancel() {
    if (this.closed) return;
    if (this.enabled) {
      this.experience.event("stop", "The game session ended; queued work will not resume automatically.");
      Promise.resolve(this.persistExperience()).catch(this.onError);
    }
    this.closed = true;
    this.status = "stopped";
    this.pauseReason = "The game session ended.";
    this.syncReflexPermission();
    this.versions.lifecycle++;
    this.clearRetry();
    this.pendingWake = null;
    this.pendingDecision = false;
    this.conversation?.clearTimer();
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.listeners.clear();
    this.actions.cancel(this.pauseReason);
    this.changed();
    this.ticketWatchers.clear();
  }
  async stop() { this.cancel(); await this.actions.stop(this.pauseReason); }
}
