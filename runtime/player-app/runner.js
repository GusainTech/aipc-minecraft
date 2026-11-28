import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { resolveValue, nextStep } from "../pipeline.js";
import { matches, inputType, validateResult } from "../registry.js";
import { clone, setPath, errorInfo } from "../files.js";
import { Conversation, systemClock } from "../../conversation/conversation.js";
import { RandomValues } from "./random.js";
import { PlayRuntime } from "../../action/player-app/play-runtime.js";
import { EvidenceArchive } from "../../memory/evidence-archive.js";
import { observationPolicyTrace } from "./runtime-policy.js";

class StaleDecision extends Error {
  constructor(message = "The situation changed while this decision was being made.") {
    super(message);
    this.name = "StaleDecision";
  }
}

function urgentEvent(step, result) {
  if (["on_chat", "on_death", "on_respawn"].includes(step.node)) return true;


  return step.node === "on_play_event" && (result.data?.event?.reasons || [])
    .some(reason => !["action_result", "revisit_elapsed", "recovery_retry", "stale_decision", "left_bed"].includes(reason));
}




function traceTaskState(state) {
  const experience = state?.play?.experience;
  if (!experience || typeof experience !== "object" || !Array.isArray(experience.worlds)) return state;
  return { ...state, play: { ...state.play, experience: { kind: "play_journal_ref", saved_in: "task_state.json",
    worlds: experience.worlds.map(world => ({ world_id: world?.world_id ?? null,
      events: Array.isArray(world?.events) ? world.events.length : 0,

      ...(Array.isArray(world?.personal_changes) ? { personal_change_locations: world.personal_changes.length } : {}) })) } } };
}
function traceStepValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const next = { ...value };
  let changed = false;
  if ("task_state" in value) { next.task_state = traceTaskState(value.task_state); changed ||= next.task_state !== value.task_state; }
  if ("context" in value) { next.context = traceStepValue(value.context); changed ||= next.context !== value.context; }
  return changed ? next : value;
}

async function abortable(run, signal) {
  signal.throwIfAborted();
  let abort;
  try {
    return await Promise.race([
      Promise.resolve().then(() => { signal.throwIfAborted(); return run(); }),
      new Promise((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally { signal.removeEventListener("abort", abort); }
}

export class Runner {
  constructor({
    root,
    pipeline,
    registry,
    character,
    data,
    game,
    llm,
    store,
    trace,
    onQueue = () => {},
    clock = systemClock,
    onConversation = () => {},
    onError = () => {},
    onDecision = () => {},
    onPlay = () => {},
    observationOptions,
    archive,
    history,
    saveMyName = null,
  }) {
    Object.assign(this, {
      root,
      pipeline,
      registry,
      character,
      data,
      game,
      llm,
      store,
      trace,
      onQueue,
      onError,
      archive,
      history,
      onDecision,
      onPlay,
      observationOptions,
    });
    this.steps = new Map(pipeline.steps.map((step) => [step.id, step]));
    this.queue = [];
    this.processing = null;
    this.unsubscribers = [];
    this.controller = new AbortController();
    this.stopped = false;
    this.clock = clock;
    this.random = new RandomValues();
    this.dataWrites = Promise.resolve();
    this.pendingDataWrite = null;
    this.knowledgeWriteTimer = null;
    this.game.configureBlockKnowledge?.({ worldId: archive?.world?.id || null, restored: data.block_knowledge,
      onChange: () => this.scheduleKnowledgeWrite() });
    this.conversation = new Conversation({
      game,
      clock,
      record: (event) => trace.record(event),
      onChange: onConversation,
      onError,
      archive,
      history,
    });
    this.play = new PlayRuntime({
      game, conversation: this.conversation, clock,
      enabled: pipeline.steps.some(step => step.node === "apply_play_decision"),
      hasRevisitEvent: pipeline.steps.some(step => step.node === "on_revisit"),
      record: event => trace.record(event), onChange: onPlay, onError,
      worldId: archive?.world?.id || null,
      evidenceArchive: new EvidenceArchive({ directory: store.folder ? path.join(store.folder(character.id), "evidence") : null,
        restored: data.task_state?.play?.evidence_archive }),
      getMemory: () => this.data.memory,
      saveMyName,
      getTaskState: () => this.data.task_state,
      getPersonalChanges: () => this.data.personal_changes,
      persistTaskState: (play, options = {}) => this.updateData(data => {
        data.task_state = { ...data.task_state, play: { ...data.task_state?.play, ...clone(play) } };
      }, { fields: ["task_state"], coalesce: options.coalesce ? "play_experience" : null }),
      persistPersonalChanges: exportChanges => this.updateData(data => { data.personal_changes = exportChanges(); },
        { fields: ["personal_changes"], coalesce: "personal_changes", replace: true }),
    });
  }
  scheduleKnowledgeWrite() {
    if (this.stopped || this.knowledgeWriteTimer != null) return;
    this.knowledgeWriteTimer = this.clock.setTimeout(() => {
      this.knowledgeWriteTimer = null;
      this.persistBlockKnowledge().catch(this.onError);
    }, 10000);
    this.knowledgeWriteTimer?.unref?.();
  }
  persistBlockKnowledge() {
    const knowledge = this.game.exportBlockKnowledge?.();
    return knowledge ? this.updateData(data => { data.block_knowledge = knowledge; },
      { fields: ["block_knowledge"], coalesce: "block_knowledge", replace: true }) : Promise.resolve();
  }



  async settleDataWrites() {
    let archiveFailure;
    try { await this.play?.evidenceArchive?.flush(); } catch (error) { archiveFailure = error; }
    for (let chain; chain !== this.dataWrites;) { chain = this.dataWrites; await chain; }
    this.dataWritesClosed = true;
    if (archiveFailure) throw archiveFailure;
  }

  updateData(update, { fields = ["task_state", "memory", "block_knowledge", "personal_changes"], coalesce = null, replace = false } = {}) {
    const selected = [...new Set(fields)];
    if (this.dataWritesClosed) {
      Promise.resolve(this.trace.record({ kind: "data_write_dropped", reason: "session_saved", fields: selected }))
        .catch(() => {});
      return Promise.resolve(clone(this.data.task_state));
    }


    this.dataLanes ??= new Map();
    const lanes = selected.map(field => this.dataLanes.get(field)
      || this.dataLanes.set(field, { tail: Promise.resolve(), pending: null }).get(field));



    const pending = lanes[0].pending;
    if (coalesce && pending?.key === coalesce && JSON.stringify(pending.fields) === JSON.stringify(selected)
      && lanes.every(lane => lane.pending === pending)) {
      pending.updates.push(update);
      return pending.promise;
    }
    const group = { key: coalesce, fields: selected, updates: [update], promise: null };
    for (const lane of lanes) lane.pending = coalesce ? group : null;
    const write = Promise.all(lanes.map(lane => lane.tail)).then(async () => {
      for (const lane of lanes) if (lane.pending === group) lane.pending = null;
      const nextData = { ...this.data };
      if (!replace) for (const field of selected) nextData[field] = clone(this.data[field]);
      for (const apply of group.updates) apply(nextData);
      await this.store.write(this.character.id, nextData, { fields: selected });
      for (const field of selected) {
        if (nextData[field] === undefined) delete this.data[field];
        else this.data[field] = nextData[field];
      }
      return clone(this.data.task_state);
    });
    group.promise = write;




    const settled = write.then(() => {}, () => {});
    for (const lane of lanes) lane.tail = settled;
    this.dataWrites = Promise.all([this.dataWrites, settled]).then(() => {});
    return write;
  }
  start() {
    for (const step of this.pipeline.steps) {
      const definition = this.registry.get(step.node);
      if (definition.kind === "event") {
        const unsubscribe = definition.subscribe(
          {
            game: this.game,
            character: this.character,
            signal: this.controller.signal,
            conversation: this.conversation,
            play: this.play,
          },
          (result) => this.enqueue(step, result),
        );
        if (typeof unsubscribe !== "function")
          throw new Error(
            `Event ${step.node} must return an unsubscribe function.`,
          );
        this.unsubscribers.push(unsubscribe);
      }
    }
    this.play.start();
    this.conversation.start();
  }
  enqueue(step, result) {
    if (this.stopped) return;
    const key = this.coalescingKey(step, result);
    const existing =
      key &&
      this.queue.find(
        (item) => this.coalescingKey(item.step, item.result) === key,
      );
    const sources = this.registry.get(step.node).snapshotInputs || ["conversation"];
    if (existing) {
      Object.assign(existing, { step, result: clone(result) });
      existing.urgent ||= urgentEvent(step, result);
      for (const source of sources) existing.sources.add(source);
    } else {
      this.queue.push({ step, result: clone(result), sources: new Set(sources), urgent: urgentEvent(step, result) });
    }
    this.onQueue(this.queue.length, Boolean(this.processing));
    this.enqueueNext();
  }
  coalescingKey(step, result) {
    return this.registry.get(step.node).coalesce
      ? nextStep(step, result.exit) || step.id
      : null;
  }
  consumePending(key, source) {
    if (!key) return;
    this.queue = this.queue.filter((item) => {
      if (this.coalescingKey(item.step, item.result) !== key) return true;
      item.sources.delete(source);
      return item.sources.size > 0;
    });
    this.onQueue(this.queue.length, Boolean(this.processing));
  }
  enqueueNext() {
    if (this.processing || this.stopped || !this.queue.length) return;
    this.processing = this.drain().finally(() => {
      this.processing = null;
      this.onQueue(this.queue.length, false);
      this.enqueueNext();
    });
  }
  async drain() {
    while (this.queue.length && !this.stopped) {
      const item = this.queue.shift();
      this.onQueue(this.queue.length, true);
      await this.execute(item.step, item.result, { urgent: item.urgent });
    }
  }
  async execute(eventStep, eventResult, trigger = {}) {
    const run_id = randomUUID();
    const snapshots = new Map();
    const snapshotVersions = new Map();
    let pendingEntry = this.coalescingKey(eventStep, eventResult);
    const flow = { ticket: null, discarded: false };
    const scope = {
      character: clone(this.character),
      task_state: this.data.task_state,
      memory: this.data.memory,
      steps: {},
    };
    const captureSnapshot = (source, value) => {
      if (!snapshots.has(source)) {
        snapshots.set(source, source === "observation"
          ? { ...clone(value), ...(this.observationOptions ? { observation_settings: clone(this.observationOptions()) } : {}) }
          : value);
        if (source === "observation") {
          const policyEvent = observationPolicyTrace(snapshots.get(source));
          if (policyEvent) Promise.resolve(this.trace.record({ ...policyEvent, run_id })).catch(this.onError);
        }
        snapshotVersions.set(source, clone(this.play.versions));
        this.consumePending(pendingEntry, source);
        if (source === "conversation") this.conversation.clearTimer();
      }
      return snapshots.get(source);
    };
    for (const source of ["conversation", "observation", "play"]) {
      Object.defineProperty(scope, source, {
        get: () => {
          if (!snapshots.has(source)) {
            captureSnapshot(source,
              source === "conversation" ? this.conversation.snapshot()
                : source === "play" ? this.play.modelSnapshot()
                : this.game.observe(),
            );
          }
          return snapshots.get(source);
        },
      });
    }
    const ticketFromInput = input => {
      const conversation = snapshotVersions.get("conversation") || this.play.versions;
      const observation = snapshotVersions.get("observation") || this.play.versions;
      const play = snapshotVersions.get("play") || this.play.versions;
      const expected = [input.play?.active_action, ...(input.play?.queued_actions || [])].filter(Boolean).map(action => action.id);
      return this.play.captureTicket({ conversation: conversation.conversation,
        lifecycle: observation.lifecycle, observation: observation.observation, hazard: observation.hazard,
        intent: play.intent, outcome: Math.min(observation.outcome, play.outcome) }, expected,
      { recent_flee: input.play?.reflexes?.defensive_combat?.recent_flee, health: input.observation?.self?.health_points });
    };
    const prepareDecisionReview = async candidate => {
      if (!this.play.enabled || !flow.ticket)
        return { required: false, changes: [], candidate: clone(candidate), context: clone(flow.decisionInput || {}) };
      if (!this.play.isHardCurrent(flow.ticket)) throw new StaleDecision();
      const changes = this.play.reviewChanges(flow.ticket);
      if (!changes.length)
        return { required: false, changes, candidate: clone(candidate), context: clone(flow.decisionInput) };
      if (!changes.includes("conversation_changed") && candidate.should_speak === false
        && (candidate.action == null || candidate.action.mode === "keep" && candidate.action.actions?.length === 0)) {




        await this.trace.record({ kind: "play_decision_noop_refreshed", run_id, changes, candidate: clone(candidate) });
        throw new StaleDecision("The silent wait was overtaken by new facts; reconsidering them directly.");
      }
      const previousTicket = clone(flow.ticket);
      snapshots.clear();
      snapshotVersions.clear();
      scope.task_state = this.data.task_state;
      scope.memory = this.data.memory;
      const input = {};
      const definition = this.registry.get(flow.decisionStep.node);
      for (const [port, spec] of Object.entries(definition.inputs)) {
        const expression = Object.hasOwn(flow.decisionStep.inputs || {}, port)
          ? flow.decisionStep.inputs[port] : typeof spec === "object" ? spec.default : undefined;



        const source = typeof expression === "string" && /^\$steps\.([a-z][a-z0-9_]*)\.(observation|conversation)$/.exec(expression);
        const sourceStep = source && this.steps.get(source[1]);
        if (sourceStep?.node === "prepare_observation" && source[2] === "observation") input[port] = clone(scope.observation);
        else if (sourceStep?.node === "conversation_context" && source[2] === "conversation") {
          const formatter = this.registry.get("conversation_context"), formattedInput = {};
          for (const [name, formatSpec] of Object.entries(formatter.inputs))
            formattedInput[name] = await resolveValue(Object.hasOwn(sourceStep.inputs || {}, name)
              ? sourceStep.inputs[name] : typeof formatSpec === "object" ? formatSpec.default : undefined, scope, this.root);
          input[port] = (await formatter.run(formattedInput, {})).data.conversation;
        } else input[port] = await resolveValue(expression, scope, this.root);
      }
      flow.ticket = ticketFromInput(input);




      flow.ticket.defers_new_conversation = true;
      if (!this.play.isCurrent(flow.ticket) || flow.ticket.outcome !== this.play.versions.outcome)
        throw new StaleDecision("The review context changed before it could be read coherently.");
      await this.trace.record({ kind: "play_decision_review_prepared", run_id,
        changes, previous_ticket: previousTicket, review_ticket: clone(flow.ticket) });
      return { required: true, changes, candidate: clone(candidate), context: input };
    };
    const flowStart = performance.now();
    let step = eventStep;
    let flowError = null;
    if (this.play.enabled) this.play.flowStarted();
    try {
      await this.trace.record({
        kind: "run_started",
        run_id,
        input: eventResult.data,
        observation: clone(this.game.observe()),
      });
      while (step) {
        this.controller.signal.throwIfAborted();
        await this.conversation.flush();
        const definition = this.registry.get(step.node);
        const stepId = step.id,
          nodeId = step.node;
        const started = performance.now();
        const record = (event) =>
          this.trace.record({
            run_id,
            step_id: stepId,
            node: nodeId,
            ...event,
          });
        let input = {},
          result;
        try {
          for (const [port, spec] of Object.entries(definition.inputs)) {
            input[port] = await resolveValue(
              Object.hasOwn(step.inputs || {}, port)
                ? step.inputs[port]
                : typeof spec === "object"
                  ? spec.default
                  : undefined,
              scope,
              this.root,
            );
            if (!matches(input[port], spec))
              throw new Error(`Input ${port} must be ${inputType(spec)}.`);
          }
          await record({
            kind: "step_started",
            input: definition.kind === "event" ? eventResult.data : traceStepValue(input),
          });
          this.controller.signal.throwIfAborted();
          if (this.play.enabled && step.node === "decide") {
            flow.decisionStepId = stepId;
            flow.decisionStep = step;
            flow.decisionInput = clone(input);
            flow.ticket = ticketFromInput(input);



            if (!this.play.isCurrent(flow.ticket) || flow.ticket.outcome !== this.play.versions.outcome) throw new StaleDecision();
          }
          const inference = step.node === "decide" || step.node === "review_decision" && input.required;
          if (this.play.enabled && step.node === "review_decision" && input.required) {
            flow.decisionStepId = stepId;
            if (!this.play.isCurrent(flow.ticket) || flow.ticket.outcome !== this.play.versions.outcome)
              throw new StaleDecision("The situation changed before the review began.");
          }
          if (this.play.enabled && flow.ticket && ["speak", "apply_play_decision"].includes(step.node)
            && !this.play.isCurrent(flow.ticket)) throw new StaleDecision();
          const run = signal => definition.run(input, {
                  game: this.game,
                  llm: this.llm,
                  signal,
                  record,
                  captureDecisionInput: payload => this.trace.captureDecisionInput?.({ ...payload, run_id, step_id: stepId }),
                  linkDecisionInput: payload => this.trace.linkDecisionInput?.({ ...payload, run_id, step_id: stepId }),
                  finishDecisionInput: payload => this.trace.finishDecisionInput?.(payload),
                  previewDecision: (update) => {
                    const decisionInput = step.node === "review_decision" ? input.context : input;
                    if (!this.stopped && !flow.decisionSignal?.aborted) this.onDecision({ run_id, step_id: stepId,
                      play: clone(Object.hasOwn(decisionInput, "play") ? decisionInput.play : snapshots.get("play") || this.play.modelSnapshot()), ...update });
                  },
                  play: this.play,
                  trigger: { node: eventStep.node, urgent: trigger.urgent || urgentEvent(eventStep, eventResult) },
                  hasPendingUrgentEvent: () => this.queue.some(item => item.urgent),
                  hasObservationSnapshot: () => snapshots.has("observation"),
                  captureObservationSnapshot: observation => captureSnapshot("observation", observation),
                  get decisionTicket() { return flow.ticket; },
                  isDecisionCurrent: () => this.play.isCurrent(flow.ticket),
                  prepareDecisionReview,
                  assertDecisionCurrent: () => {
                    if (this.play.enabled && flow.ticket && !this.play.isCurrent(flow.ticket))
                      throw new StaleDecision();
                  },
                  refreshDecision: reason => this.play.discard(flow.ticket, reason),
                  character: scope.character,
                  get observation() {
                    return scope.observation;
                  },
                  task_state: clone(scope.task_state),
                  memory: clone(scope.memory),
                  conversation: this.conversation,
                  clock: this.clock,
                  random: this.random,
                  step_id: step.id,
                });
          if (definition.kind === "event") result = eventResult;
          else if (this.play.enabled && inference) {
            const controller = new AbortController();
            const signal = AbortSignal.any([this.controller.signal, controller.signal]);
            flow.decisionSignal = signal;
            const unwatch = this.play.watchTicket(flow.ticket, () => controller.abort(new StaleDecision()));
            try { result = await abortable(() => run(signal), signal); }
            finally { unwatch(); }
          } else result = await run(this.controller.signal);
          this.controller.signal.throwIfAborted();
          if (this.play.enabled && inference && !this.play.isHardCurrent(flow.ticket))
            throw new StaleDecision();
          validateResult(definition, result);


          if (definition.consumesPendingAtNext) pendingEntry = nextStep(step, result.exit);
          scope.steps[step.id] = clone(result.data);
          scope.task_state = this.data.task_state;
          scope.memory = this.data.memory;
          let updated = false;
          const updates = [];
          for (const [config, target] of [
            ["task_state_updates", "task_state"],
            ["memory_updates", "memory"],
          ]) {
            for (const [field, source] of Object.entries(step[config] || {})) {
              updates.push({ target, field, value: await resolveValue(source, scope, this.root) });
              updated = true;
            }
          }
          if (updated) {
            this.controller.signal.throwIfAborted();
            await this.updateData(nextData => {
              for (const { target, field, value } of updates) setPath(nextData[target], field, value);
            }, { fields: [...new Set(updates.map(value => value.target))] });
            scope.task_state = this.data.task_state;
            scope.memory = this.data.memory;

            const { block_knowledge, personal_changes, ...saved } = this.data;
            await record({ kind: "data_updated", output: traceStepValue(clone(saved)) });
          }
          await record({
            kind: "step_completed",
            input: traceStepValue(input),
            output: traceStepValue(result.data),
            exit: result.exit,
            duration_ms: +(performance.now() - started).toFixed(2),
          });
        } catch (error) {


          if (error.name === "DeliveryError" && error.cause instanceof StaleDecision)
            error = error.cause;
          await record({
            kind: this.stopped || error instanceof StaleDecision ? "step_cancelled" : "step_failed",
            input: traceStepValue(input),
            error: errorInfo(error),
            duration_ms: +(performance.now() - started).toFixed(2),
          });
          throw error;
        }
        const next = nextStep(step, result.exit);
        step = next ? this.steps.get(next) : null;
      }
      const output = this.pipeline.outputs
        ? await resolveValue(this.pipeline.outputs, scope, this.root)
        : {};
      await this.trace.record({
        kind: "run_completed",
        run_id,
        output,
        duration_ms: +(performance.now() - flowStart).toFixed(2),
      });
    } catch (error) {
      flow.discarded = error instanceof StaleDecision;
      if (flow.discarded) {
        this.play.discard(flow.ticket, error.message);
        if (!this.stopped) this.onDecision({ run_id, step_id: flow.decisionStepId || "decide", status: "discarded", discard_reason: error.message });
      }
      else if (!this.stopped) { flowError = error; this.onError(error); }
      try {
        await this.trace.record({
          kind: this.stopped || flow.discarded ? "run_cancelled" : "run_failed",
          run_id,
          step_id: step?.id || null,
          error: errorInfo(error),
          duration_ms: +(performance.now() - flowStart).toFixed(2),
        });
      } catch (traceError) {
        if (!this.stopped) this.onError(traceError);
      }
    } finally {
      if (this.play.enabled) this.play.flowFinished({ error: flowError, discarded: flow.discarded });
    }
  }
  cancel() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.knowledgeWriteTimer != null) this.clock.clearTimeout(this.knowledgeWriteTimer);
    this.knowledgeWriteTimer = null;
    this.play.cancel();
    this.conversation.stop();
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.controller.abort();
    this.queue = [];
  }
  async stop() {
    this.cancel();
    let failure;
    const drain = async operation => {
      try { await operation(); } catch (error) { failure ||= error; }
    };
    await drain(() => this.play.stop());
    if (this.processing) await drain(() => this.processing);
    await drain(() => this.conversation.flush());
    await drain(() => this.play.persistExperience());
    await drain(() => this.persistBlockKnowledge());


    await drain(() => this.dataWrites);
    await drain(() => this.trace.chain);
    if (failure) throw failure;
  }
}
