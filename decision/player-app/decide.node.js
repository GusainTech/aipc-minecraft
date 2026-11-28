import { DEFAULT_MAX_OUTPUT_TOKENS, REASONING_EFFORTS } from "../llm-options.js";
import { clone, errorInfo } from "../../runtime/files.js";
import { validateDecision } from "../../conversation/conversation.js";
import { modelObservation } from "../../observation/player-app/observation-format.js";
import { multiplayerObservation } from "../../multiplayer/player-app/multiplayer.js";
import { DEFAULT_INPUT_BUDGET_TOKENS } from "../input-budget.js";
import { CONTEXT_FORMATS } from "../context-format.js";
import { runtimePolicies } from "../../runtime/player-app/runtime-policy.js";
import { EXPERIENCE_CACHE_POLICY } from "../../memory/experience-cache.js";

export const decide = {
  kind: "task",
  label: "Decide",
  description:
    "Chooses an activity, game actions, optional speech, and when to think again. One node execution can make additional API requests after output/context limits; inspect its retry and input-window policies. Game actions continue independently.",
  runtimePolicies: runtimePolicies().filter(policy => policy.id.startsWith("inference.") || policy.id === "memory.query_delivery"),
  color: "purple",
  requiresApiKey: true,
  inputs: {
    prompt: "string",
    model: "string",
    reasoning_effort: { type: "string", default: "none", options: REASONING_EFFORTS },
    max_output_tokens: { type: "number", default: DEFAULT_MAX_OUTPUT_TOKENS },
    input_budget_tokens: { type: "number", default: DEFAULT_INPUT_BUDGET_TOKENS },
    context_format: { type: "string", default: "full", options: CONTEXT_FORMATS },
    experience_cache: { type: "boolean", default: EXPERIENCE_CACHE_POLICY.default_enabled,
      description: "Experimental transport only. Defaults to false; preserves original experience. See the experience cache policy for supported prompts and full-input fallback." },
    character: "object",
    observation: "object",
    task_state: "object",
    memory: "object",
    conversation: "object",
    play: { type: "object", default: {} },
  },
  outputs: {
    should_speak: "boolean",
    chat: "string|null",
    revisit_after_seconds: "number|null",
    activity: "object|null",
    action: "object|null",
  },
  executionOutputs: ["done"],
  async run(input, context) {

    const observation = multiplayerObservation(modelObservation(input.observation), input.conversation, context.game);
    const experienceSupplied = !!input.play?.experience && (context.llm.remote || /\{\{\s*play(?:\.experience)?\s*\}\}/.test(input.prompt));
    const task_state = context.play?.modelTaskState?.(input.task_state, { experienceSupplied,
      play: (context.llm.remote || /\{\{\s*play\s*\}\}/.test(input.prompt)) ? input.play : null }) ?? input.task_state;
    const queryReceipts = (context.llm.remote || /\{\{\s*play(?:\.recent_outcomes)?\s*\}\}/.test(input.prompt))
      && Array.isArray(input.play?.recent_outcomes) ? clone(input.play.recent_outcomes) : [];
    context.previewDecision?.({ status: "running", model: input.model, reasoning_effort: input.reasoning_effort,
      task_state,
      observation, collector_observation: observation === input.observation ? null : input.observation,
      injection: null, result: null });
    try {


      const { messages, transcript, ...conversation_context } = input.conversation || {};
      await context.captureDecisionInput?.({ observation, play: input.play, task_state,
        character: input.character, conversation_revision: input.conversation?.revision,
        conversation_context: clone(conversation_context), memory: clone(input.memory),
        prompt: input.prompt, model: input.model, reasoning_effort: input.reasoning_effort,
        max_output_tokens: input.max_output_tokens, input_budget_tokens: input.input_budget_tokens,
        context_format: input.context_format ?? "full", experience_cache: input.experience_cache === true });
      context.signal?.throwIfAborted();
      const response = await context.llm.decide({ ...input, observation, task_state }, context);
      const data = { ...response, activity: response.activity ?? null, action: response.action ?? null };
      validateDecision(data);
      if (!context.signal?.aborted && context.isDecisionCurrent?.() !== false)
        context.play?.stageQueryReads?.(queryReceipts, context.decisionTicket);

      if ((!context.play?.enabled || context.isDecisionCurrent?.() !== false) &&
        (context.llm.remote || /\{\{\s*observation(?:\.recent_events)?\s*\}\}/.test(input.prompt)))
        context.game?.consumeObservation?.(input.observation, observation);
      context.previewDecision?.({ status: "completed", result: data });
      return { data, exit: "done" };
    } catch (error) {
      context.previewDecision?.({ status: "failed", error: errorInfo(error) });
      throw error;
    }
  },
};
