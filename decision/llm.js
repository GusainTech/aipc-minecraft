import { renderPrompt } from "../runtime/pipeline.js";
import { validateDecision } from "../conversation/conversation.js";
import { outputTokenLimit, reasoningEffort } from "./llm-options.js";
import { observationReference, persistentValue } from "../observation/observation.js";
import { conversationTranscript, conversationReference, currentWorldText } from "../memory/memory-format.js";
import { fitConversationInput, inputBudget, isContextLimitError, assertDecisionBudget, assertFinalDecisionRequest } from "./input-budget.js";
import { actionRequestSchema, validateActionRequest, withMissingNulls, ACTION_SHARED_DEFINITIONS } from "../action/catalog.js";
import { promptSections, supportsExplicitCache, conversationChunks, cachedTransport } from "./prompt-cache.js";
import { errorInfo } from "../runtime/files.js";
import { compactContext, contextFormat, COMPACT_CONTEXT_NOTICE } from "./context-format.js";
import { usageAccounting } from "../runtime/usage-accounting.js";
import { ExperienceCache, experienceCacheFor, experienceCacheParts, encodeExperienceCacheManifest, EXPERIENCE_CACHE_NOTICE } from "../memory/experience-cache.js";
import { INFERENCE_RETRY_POLICY } from "./inference-policy.js";
import { withMultiplayer } from "../multiplayer/prompt-marker.js";
import { withMeeting } from "./meeting-marker.js";

const renderValue = value => value == null ? "" :
  typeof value === "object" ? JSON.stringify(value) : String(value);
const actionParameterNotice = "Action argument names, descriptions, required/nullable fields and bounds are supplied in the full strict response schema. Use that schema for each named action's args.";




function promptValue(value, field, provider, strict = false) {
  if (provider !== "openai" || !strict) return value;
  const briefCatalog = catalog => catalog.map(({ name, description }) => ({ name, description }));
  if (field === "play" && Array.isArray(value?.catalog) && value.catalog.length)
    return { ...value, catalog: briefCatalog(value.catalog) };
  if (field === "play.catalog" && Array.isArray(value) && value.length) return briefCatalog(value);
  return value;
}






const canonicalJson = value => Array.isArray(value) ? `[${value.map(canonicalJson).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`
    : JSON.stringify(value);
const withoutDescription = ({ description, ...schema }) => schema;
const sharedDefinitions = Object.entries(ACTION_SHARED_DEFINITIONS).map(([name, schema]) =>
  ({ name, schema, shape: canonicalJson(withoutDescription(schema)) }));

function referencedCatalog(catalog) {
  const refs = schema => {
    const found = new Set();
    const visit = value => {
      if (!value || typeof value !== "object") return;
      if (typeof value.$ref === "string") found.add(value.$ref.slice("#/$defs/".length));
      Object.values(value).forEach(visit);
    };
    visit(schema);
    return found;
  };


  const walk = (schema, root = false) => {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema;
    if (!root) {
      const shape = canonicalJson(withoutDescription(schema));
      const match = sharedDefinitions.find(definition => definition.shape === shape
        && (Object.hasOwn(schema, "description") || !Object.hasOwn(definition.schema, "description")));
      if (match) return Object.hasOwn(schema, "description") && schema.description !== match.schema.description
        ? { $ref: `#/$defs/${match.name}`, description: schema.description } : { $ref: `#/$defs/${match.name}` };
    }
    return Object.fromEntries(Object.entries(schema).map(([key, value]) => [key,
      key === "properties" && value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, walk(child)]))
        : key === "items" ? walk(value) : key === "anyOf" && Array.isArray(value) ? value.map(child => walk(child)) : value]));
  };
  const actions = catalog.map(action => action && typeof action === "object" && action.parameters
    ? { ...action, parameters: walk(action.parameters) } : action);
  const definitions = Object.fromEntries(sharedDefinitions.map(({ name, schema }) => [name, walk(schema, true)]));
  const used = refs(actions);
  for (const name of used) for (const nested of refs(definitions[name])) used.add(nested);
  return used.size ? { $defs: Object.fromEntries(sharedDefinitions.filter(({ name }) => used.has(name))
    .map(({ name }) => [name, definitions[name]])), actions } : catalog;
}



function compactCatalogValue(value, field) {
  if (field === "play.catalog" && Array.isArray(value) && value.length) return referencedCatalog(value);
  if (field === "play" && Array.isArray(value?.catalog) && value.catalog.length)
    return { ...value, catalog: referencedCatalog(value.catalog) };
  return value;
}




function renderDecisionPrompt(input, provider, experienceCache = null) {
  const injection = [];
  const conversation_injection = [];
  const play_injection = [];
  const sections = promptSections(input.prompt);
  const compact = contextFormat(input) === "compact";
  const cache = provider === "openai" && supportsExplicitCache(input.model) && sections;
  const separateCatalog = sections && /\{\{\s*play\.catalog\s*\}\}/.test(sections[0]);
  const memoryFields = ["facilities", "places", "routes"].filter(key =>
    new RegExp(`\\{\\{\\s*play\\.experience\\.${key}\\s*\\}\\}`).test(sections?.memory || ""));
  const projected = (value, field) => {
    let result = promptValue(value, field, provider, input.strict_action_schema === true);
    if (input.strict_action_schema !== true) result = compactCatalogValue(result, field);
    if (experienceCache?.enabled && field === "play" && result?.experience)
      result = { ...result, experience: experienceCache.manifest.live_experience };
    else if (experienceCache?.enabled && field === "play.experience") result = experienceCache.manifest.live_experience;
    if (memoryFields.length && (field === "play.experience" || field === "play" && result?.experience)) {
      const experience = field === "play" ? result.experience : result;
      const remaining = Object.fromEntries(Object.entries(experience || {}).filter(([key]) => !memoryFields.includes(key)));
      result = field === "play" ? { ...result, experience: remaining } : remaining;
    }


    if (compact && field === "play" && result?.experience)
      result = { ...result, experience: compactContext(result.experience) };
    else if (compact && field === "play.experience") result = compactContext(result);
    if (separateCatalog && field === "play" && result && typeof result === "object") {
      const { catalog, ...state } = result;
      return state;
    }
    return result;
  };
  const notice = (provider === "openai" && input.strict_action_schema === true && input.play?.catalog?.length && /\{\{\s*play(?:\.catalog)?\s*\}\}/.test(input.prompt)
    ? `\n\n${actionParameterNotice}` : "") + (compact && /\{\{\s*play(?:\.experience)?\s*\}\}/.test(input.prompt)
    ? `\n\n${COMPACT_CONTEXT_NOTICE}` : "");
  const format = (value, field) => {
    const validMessages = input.conversation?.messages?.every(message => typeof message.at === "string" && typeof message.speaker === "string");
    const text = (field === "conversation" || field === "conversation.messages") && validMessages
      ? (input.conversation.transcript ?? conversationTranscript(input.conversation)) +
        (field === "conversation" ? "\n" + currentWorldText(input.conversation) + "\nCurrent time (UTC): " + (input.conversation.now || "Unknown") : "") : field === "conversation.transcript" && value == null
      ? conversationTranscript(input.conversation || {}) : field === "conversation.current_world_text" && value == null
        ? currentWorldText(input.conversation || {}) : renderValue(projected(value, field));
    if (field === "observation" || field.startsWith("observation."))
      injection.push({ field, text });
    if (field === "conversation" || field.startsWith("conversation."))
      conversation_injection.push({ field, text });
    if (field === "play" || field.startsWith("play."))
      play_injection.push({ field, text });
    return text;
  };
  const logFormat = (value, field) =>
    renderValue(field === "observation" || field.startsWith("observation.")
      ? { ...observationReference(input.observation), field }
      : (field === "conversation" || field.startsWith("conversation.")) && input.conversation?.history
        ? ["conversation", "conversation.messages", "conversation.transcript"].includes(field)
          ? { ...conversationReference(input.conversation || {}), field } : { kind: "conversation_field_ref", field }
        : persistentValue(projected(value, field)));
  if (!cache) {
    const template = (sections ? sections[0] + sections[1] + (sections.memory || "") + sections[2] : input.prompt) + notice;
    return { prompt: renderPrompt(template, input, format), loggedPrompt: renderPrompt(template, input, logFormat),
      injection, conversation_injection, play_injection };
  }
  const part = (section, template) => ({ section, text: renderPrompt(template, input, format),
    logged: renderPrompt(template, input, logFormat) });
  const parts = [part("stable", sections[0] + notice + (experienceCache?.enabled ? "\n\n" + EXPERIENCE_CACHE_NOTICE : ""))];
  const experienceParts = experienceCache?.enabled ? experienceCacheParts(experienceCache.manifest) : null;
  if (experienceParts) parts.push(...experienceParts.sealed);
  const transcript = /\{\{\s*conversation\.transcript\s*\}\}/;
  const split = sections[1].split(transcript);
  const validMessages = Array.isArray(input.conversation?.messages) && input.conversation.messages.every(message =>
    typeof message.at === "string" && typeof message.speaker === "string");
  if (split.length === 2 && validMessages) {
    if (split[0]) parts.push(part("conversation", split[0]));
    const chunks = conversationChunks(input.conversation);
    conversation_injection.push({ field: "conversation.transcript", text: chunks.join("") });
    chunks.forEach((text, index) => parts.push({ section: "conversation", text,


      logged: renderValue(index === 0 ? { ...conversationReference(input.conversation), field: "conversation.transcript", message_index: index }
        : { kind: "conversation_chunk_ref", message_index: index }) }));


    if (sections.memory !== null) {
      parts.push(part(experienceParts ? "live_memory" : "memory", split[1] + sections.memory));
      if (experienceParts?.tail) parts.push(experienceParts.tail);
      parts.push(part("state", sections[2]));
    } else {
      if (experienceParts?.tail) parts.push(experienceParts.tail);
      parts.push(part("state", split[1] + sections[2]));
    }
  } else {
    parts.push(part("conversation", sections[1]));
    if (sections.memory !== null) parts.push(part(experienceParts ? "live_memory" : "memory", sections.memory));
    if (experienceParts?.tail) parts.push(experienceParts.tail);
    parts.push(part("state", sections[2]));
  }
  return { prompt: parts.map(part => part.text).join(""), loggedPrompt: parts.map(part => part.logged).join(""),
    ...cachedTransport(parts), injection, conversation_injection, play_injection };
}

export function decisionPrompt(input, { provider = "openai", experienceCache = null } = {}) {


  input = wireInput({ ...input, prompt: withMeeting(withMultiplayer(input.prompt, null, input.observation), null) }, provider);
  const schema = schemaFor(input, provider);
  let prepared = fitConversationInput(input, selected => renderDecisionPrompt(selected, provider), { schema });
  let cacheSummary = null, cacheManifest = null;
  if (input.experience_cache === true) {
    const sections = promptSections(input.prompt);
    const supported = provider === "openai" && supportsExplicitCache(input.model);


    const compatible = !!sections && /\{\{\s*play(?:\.experience)?\s*\}\}/.test(sections[2])
      && !/\{\{\s*play(?:\.experience)?\s*\}\}/.test(sections[0] + sections[1] + (sections.memory || ""))
      && !/\{\{\s*play\.experience\.(?:events|recent_queries)(?:\.|\s*\})/.test(input.prompt);
    if (!supported || !compatible || contextFormat(input) !== "full") {
      cacheSummary = { enabled: false, fallback_reason: !supported ? "unsupported_provider_or_model" : !compatible ? "unmarked_or_custom_experience_template" : "compact_context_format" };
    } else {
      const scope = { world_id: input.play?.experience?.world_id ?? null, dimension: input.observation?.world?.dimension ?? null,
        session: input.conversation?.session_started_at ?? input.play?.experience?.session_id ?? null };
      const projection = (experienceCache || new ExperienceCache()).prepare(input.play?.experience, scope);
      cacheSummary = projection.summary || { enabled: false, fallback_reason: projection.fallback_reason };
      if (projection.enabled) {
        const candidate = fitConversationInput(input, selected => renderDecisionPrompt(selected, provider, projection), { schema });


        if (candidate.context_window.included_messages < prepared.context_window.included_messages
          || candidate.context_window.over_soft_budget && candidate.context_window.estimated_input_tokens > prepared.context_window.estimated_input_tokens) {
          cacheSummary = { ...cacheSummary, enabled: false, fallback_reason: "transport_would_reduce_dialogue_or_exceed_budget" };
        } else { prepared = candidate; cacheManifest = projection.manifest; }
      }
    }
  }
  const experience = input.play?.experience;
  const deliveredExperienceCharacters = prepared.play_injection.reduce((sum, part) => {
    if (part.field === "play.experience" || part.field.startsWith("play.experience.")) return sum + part.text.length;
    if (part.field !== "play") return sum;
    const projected = JSON.parse(part.text || "null");
    return sum + (projected?.experience ? JSON.stringify(projected.experience).length : 0);
  }, 0);
  const bankTransportCharacters = (prepared.prompt_cache?.sections || []).filter(part =>
    part.section === "experience_bank" || part.section === "experience_tail").reduce((sum, part) => sum + part.characters, 0);
  return { ...prepared, ...(cacheManifest ? { experience_cache: encodeExperienceCacheManifest(cacheManifest) } : {}), input_summary: {
    ...(cacheSummary ? { experience_cache: cacheSummary } : {}),
    context_format: contextFormat(input),
    ...(Array.isArray(input.play?.recent_outcomes) ? { query_delivery: {
      unread_ids: input.play.unread_query_ids || [],
      raw_receipts: input.play.recent_outcomes.filter(row => ["inspect", "find", "recall"].includes(row.name) && !row.details?.query_summary).length,
      archived_compact_receipts: input.play.recent_outcomes.filter(row => row.details?.query_summary && row.evidence_id).length,
      archive_available: input.play.memory_recall?.available ?? false,
    } } : {}),
    ...(experience ? { experience_characters: JSON.stringify(experience).length,
      delivered_experience_characters: deliveredExperienceCharacters + bankTransportCharacters,
      ...(cacheManifest ? { live_experience_characters: deliveredExperienceCharacters,
        experience_bank_transport_characters: bankTransportCharacters } : {}),
      experience_projection_records_omitted: 0 } : {}),
    prompt_characters: prepared.prompt.length,
    response_schema_characters: prepared.context_window.response_schema_characters,
    sections: (prepared.prompt_cache?.sections || []).map(({ section, characters, breakpoint }) => ({ section, characters, breakpoint })),
    observation_characters: prepared.injection.reduce((sum, part) => sum + part.text.length, 0),
    conversation_characters: prepared.conversation_injection.reduce((sum, part) => sum + part.text.length, 0),
    play_characters: prepared.play_injection.reduce((sum, part) => sum + part.text.length, 0),
  } };
}

async function decideWithBudget(client, input, context) {
  let budget = inputBudget(input);
  let outputRetries = 0, requestAttempt = 0;
  let strictFallback = false;
  for (;;) {
    context.signal?.throwIfAborted();
    const selected = wireInput({ ...input, input_budget_tokens: budget, strict_action_schema: strictFallback || input.strict_action_schema === true }, client.provider);
    const prepared = decisionPrompt(selected, { provider: client.provider,
      experienceCache: experienceCacheFor(context.play || client) });
    if (client.strictInputBudget) assertDecisionBudget(prepared);
    requestAttempt++;
    if (prepared.experience_cache) experienceCacheFor(context.play || client).markRequested(prepared.experience_cache);
    try { return await client.requestDecision(selected, context, prepared); }
    catch (error) {


      if (client.provider === "openai" && requestAttempt >= INFERENCE_RETRY_POLICY.openai_max_provider_calls_per_decision) {
        await context.record({ kind: "llm_retry_stopped", reason: "provider_call_limit_reached", request_attempt: requestAttempt,
          policy_id: "inference.retries", policy: INFERENCE_RETRY_POLICY });
        throw error;
      }
      if (client.provider === "openai" && error.code === "ACTION_ARGS_JSON_PARSE" && !strictFallback) {
        strictFallback = true;
        await context.record({ kind: "action_args_strict_fallback", attempt: requestAttempt + 1, max_provider_calls: 2 });
        continue;
      }
      if (error.code === "LLM_INCOMPLETE_OUTPUT" && error.incomplete_reason === "max_output_tokens" && outputRetries < INFERENCE_RETRY_POLICY.output_limit_retries) {
        outputRetries++;
        await context.record({ kind: "llm_output_retry", attempt: outputRetries + 1, reason: error.message,
          max_output_tokens: outputTokenLimit(input), policy_id: "inference.retries", policy: INFERENCE_RETRY_POLICY,
          cause: "max_output_tokens", provider: client.provider,
          before: { request_attempt: requestAttempt, input_budget_tokens: budget, max_output_tokens: outputTokenLimit(input), output_retries: outputRetries - 1 },
          after: { next_request_attempt: requestAttempt + 1, input_budget_tokens: budget, max_output_tokens: outputTokenLimit(input), output_retries: outputRetries },
          effect: "repeat_same_prompt_and_limits; another_provider_request_may_be_billed" });
        context.previewDecision?.({ request_state: "retrying", output_retry_count: outputRetries });
        continue;
      }
      const contextLimit = isContextLimitError(error);
      if (!contextLimit || prepared.context_window.included_messages < INFERENCE_RETRY_POLICY.context_retry_min_included_messages) {
        const reason = error.code === "LLM_INCOMPLETE_OUTPUT" && error.incomplete_reason === "max_output_tokens"
          ? "output_retry_limit_reached" : contextLimit ? "minimum_conversation_window_reached" : null;
        if (reason) await context.record({ kind: "llm_retry_stopped", policy_id: "inference.retries", policy: INFERENCE_RETRY_POLICY,
          provider: client.provider, reason,
          before: { request_attempt: requestAttempt, input_budget_tokens: budget, included_messages: prepared.context_window.included_messages, output_retries: outputRetries },
          after: { retry: false }, effect: "propagate_failure_to_workflow; play_recovery_is_a_separate_policy" });
        throw error;
      }
      const previousBudget = budget;
      budget = Math.max(1, Math.floor(budget / INFERENCE_RETRY_POLICY.context_budget_divisor));
      await context.record({ kind: "conversation_budget_reduced", input_budget_tokens: budget,
        previous_window: prepared.context_window, reason: error.message,
        policy_id: "inference.retries", policy: INFERENCE_RETRY_POLICY, cause: "context_limit_error", provider: client.provider,
        before: { request_attempt: requestAttempt, input_budget_tokens: previousBudget, included_messages: prepared.context_window.included_messages },
        after: { next_request_attempt: requestAttempt + 1, input_budget_tokens: budget },
        effect: "rerender_with_smaller_conversation_budget; next_llm_request_contains_actual_included_and_omitted_counts" });
    }
  }
}

export const decisionSchema = {
  type: "object",
  properties: {
    should_speak: { type: "boolean" },
    chat: { type: ["string", "null"] },
    revisit_after_seconds: { type: ["number", "null"] },
  },
  required: ["should_speak", "chat", "revisit_after_seconds"],
  additionalProperties: false,
};

const closedObject = properties => ({ type: "object", properties,
  required: Object.keys(properties), additionalProperties: false });
export const playDecisionSchema = closedObject({
  ...decisionSchema.properties,
  activity: { anyOf: [closedObject({
    intent: { type: "string" }, reason: { type: "string" },
    next_steps: { type: "array", items: { type: "string" } },
  }), { type: "null" }] },
  action: { anyOf: [closedObject({
    mode: { type: "string", enum: ["keep", "start", "queue", "replace", "stop"] },
    actions: { type: "array", items: actionRequestSchema },
  }), { type: "null" }] },
});





export const compactPlayDecisionSchema = closedObject({
  ...decisionSchema.properties,
  activity: playDecisionSchema.properties.activity,
  action: { anyOf: [closedObject({
    mode: playDecisionSchema.properties.action.anyOf[0].properties.mode,
    actions: {
      type: "array", description: "At most 32 action requests. Keep and stop require an empty list; start, queue and replace require at least one.",
      items: closedObject({
        name: { type: "string", enum: actionRequestSchema.anyOf.map(schema => schema.properties.name.enum[0]) },
        args: { type: "string", description: "JSON-encoded argument object for the named action. Follow its authoritative catalog schema exactly, including required nullable fields, number bounds, list limits and no extra fields. Never encode executable code." },
      }),
    },
  }), { type: "null" }] },
});
const compactWire = (input, provider) => input.strict_action_schema !== true && input.play?.catalog?.length > 0;
const schemaFor = (input, provider = "openai") => !input.play?.catalog?.length ? decisionSchema
  : compactWire(input, provider) ? compactPlayDecisionSchema : playDecisionSchema;

function wireInput(input, provider) {
  if (!compactWire(input, provider) || input.compact_wire_prepared) return input;
  const example = { name: "find", args: JSON.stringify({ kind: "block", names: ["oak_log"], center: null, radius: 16, limit: 8 }) };
  const instruction = "Provider wire format: every action's args field must be a JSON-encoded string containing exactly its argument object, rather than a nested object. "
    + `Example action request: ${JSON.stringify(example)}. `
    + "$ref points to an entry in $defs; never write $ref in an action request, fill in the fields of the definition it points to.";



  const hasCatalog = /\{\{\s*play(?:\.catalog)?\s*\}\}/.test(input.prompt);
  return { ...input, compact_wire_prepared: true, prompt: `${instruction}${hasCatalog ? "" : "\nAuthoritative action parameter catalog: {{play.catalog}}"}\n\n${input.prompt}` };
}

function parseDecision(text, provider, compact = false) {
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(`${provider} returned no valid decision JSON.`);
  }
  if (
    !result ||
    typeof result.should_speak !== "boolean" ||
    (typeof result.chat !== "string" && result.chat !== null) ||
    Object.keys(result).some((key) => !Object.hasOwn(playDecisionSchema.properties, key))
  )
    throw new Error(`${provider} returned invalid decision fields.`);
  if (Array.isArray(result.action?.actions)) {
    result.action.actions = result.action.actions.map(request => {
      if (compact) {
        if (typeof request?.args !== "string") throw Object.assign(new Error(`${provider} returned action arguments without the required JSON string encoding.`), { code: "ACTION_ARGS_JSON_PARSE" });
        let args;
        try { args = JSON.parse(request.args); }
        catch { throw Object.assign(new Error(`${provider} returned action arguments that are not valid JSON.`), { code: "ACTION_ARGS_JSON_PARSE" }); }
        request = withMissingNulls({ ...request, args });
      }


      try { validateActionRequest(request); }
      catch (error) { throw new Error(`${provider} returned an invalid game action: ${error.message}`, { cause: error }); }
      return request;
    });
  }
  validateDecision(result);
  return result;
}

function finalResponseText(output) {



  const messages = output.filter(item => (!item.type || item.type === "message")
    && (!item.role || item.role === "assistant") && Array.isArray(item.content));
  const message = messages.findLast(item => item.phase === "final_answer")
    || messages.findLast(item => item.phase == null);
  if (!message) throw new Error("OpenAI returned no final answer message.");
  if (message.status && message.status !== "completed")
    throw new Error(`OpenAI final answer did not complete: ${message.status}.`);
  return message.content.filter(item => item.type === "output_text" && typeof item.text === "string")
    .map(item => item.text).join("");
}

export function createLLM(apiKey, provider = "openai") {
  if (provider === "openai") return new OpenAILLM(apiKey);
  if (provider === "gemini") return new GeminiLLM(apiKey);
  if (provider === "claude") return new ClaudeLLM(apiKey);
  throw new Error(`Unknown API provider: ${provider}.`);
}




async function recordedFetch(client, url, options, { record, signal }) {
  const requestStarted = Date.now(), timeout = AbortSignal.timeout(INFERENCE_RETRY_POLICY.transport_timeout_ms);
  const combined = AbortSignal.any([...(signal ? [signal] : []), timeout]);
  let response;
  try {
    response = await client.fetch(url, { ...options, signal: combined });
    const raw = await response.text();
    return { response, raw, requestStarted };
  } catch (error) {
    const reason = combined.aborted && combined.reason === timeout.reason ? "timeout"
      : signal?.aborted && combined.reason === signal.reason ? "local_abort" : "transport_error";
    await record({ kind: "llm_request_terminated", provider: client.provider, reason,
      elapsed_ms: Date.now() - requestStarted, usage_available: false,
      stage: response ? "response_body" : "request", http_status: response?.status ?? null,
      error: errorInfo(error ?? new Error("The request ended without an error description.")) });
    throw error;
  }
}

export class OpenAILLM {
  constructor(
    apiKey,
    {
      fetchImpl = fetch,
      endpoint = "https://api.openai.com/v1/responses",
      strictInputBudget = false,
    } = {},
  ) {
    this.apiKey = apiKey;
    this.provider = "openai";
    this.fetch = fetchImpl;
    this.endpoint = endpoint;
    this.strictInputBudget = strictInputBudget;
  }
  async decide(input, context) {
    return decideWithBudget(this, input, context);
  }
  async requestDecision(input, { record, signal, previewDecision }, prepared) {
    if (!this.apiKey)
      throw new Error(
        "Add your OpenAI API key in Settings before inviting a companion.",
      );
    const { prompt, loggedPrompt, injection, conversation_injection, play_injection, context_window } = prepared;
    const request = {
      model: input.model,
      input: prepared.transport_input ?? prompt,
      ...(prepared.prompt_cache ? { prompt_cache_options: { mode: "explicit", ttl: "30m" } } : {}),
      reasoning: { effort: reasoningEffort(input) },
      store: false,
      max_output_tokens: outputTokenLimit(input),
      text: {
        format: {
          type: "json_schema",
          name: "chat_decision",
          strict: true,
          schema: schemaFor(input),
        },
      },
    };
    if (this.strictInputBudget) assertFinalDecisionRequest(request, prepared);
    previewDecision?.({ provider: "openai", reasoning_effort: request.reasoning.effort, injection, conversation_injection, play_injection, context_window,
      prompt_cache: prepared.prompt_cache || null, input_summary: prepared.input_summary,
      ...(prepared.experience_cache ? { experience_cache: prepared.experience_cache } : {}), request_state: "prepared" });
    await record({ kind: "llm_request", provider: "openai",
      request: { ...request, input: prepared.logged_input ?? loggedPrompt }, prompt: loggedPrompt,
      ...(prepared.prompt_cache ? { prompt_cache: prepared.prompt_cache } : {}),
      ...(prepared.experience_cache ? { experience_cache: prepared.experience_cache } : {}),
      observation: observationReference(input.observation), observation_redacted: true, context_window, input_summary: prepared.input_summary });
    previewDecision?.({ request_state: "requesting" });
    const { response, raw, requestStarted } = await recordedFetch(this, this.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(request),
    }, { record, signal });
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = { raw: raw.slice(0, 20000) };
    }
    await record({
      kind: "llm_response",
      provider: "openai",
      status: response.status,
      response: body,
      accounting: usageAccounting({ provider: "openai", model: input.model, response: body, context_window, input_summary: prepared.input_summary }),
    });
    previewDecision?.({ request_state: "responded", duration_ms: Date.now() - requestStarted, usage: body.usage || null,
      accounting: usageAccounting({ provider: "openai", model: input.model, response: body, context_window, input_summary: prepared.input_summary }) });
    if (!response.ok) {
      const error = new Error(
        `OpenAI ${response.status}: ${body.error?.message || "Request failed."}`,
      );


      if (body.error?.code === INFERENCE_RETRY_POLICY.context_limit_error_code)
        error.code = INFERENCE_RETRY_POLICY.context_limit_error_code;
      throw error;
    }
    const output = Array.isArray(body.output) ? body.output : [];


    const refusal = output.flatMap(item => Array.isArray(item.content) ? item.content : [])
      .find(item => item.type === "refusal");
    if (refusal) throw new Error(`OpenAI declined the request: ${refusal.refusal}`);
    if (body.status !== "completed") {
      const error = new Error(
        `OpenAI response did not complete: ${body.status || "unknown"}${body.incomplete_details?.reason ? ` (${body.incomplete_details.reason})` : ""}.`,
      );
      if (body.status === "incomplete") {
        error.code = "LLM_INCOMPLETE_OUTPUT";
        error.incomplete_reason = body.incomplete_details?.reason;
      }
      throw error;
    }
    const compact = compactWire(input, "openai");
    try {
      const result = parseDecision(finalResponseText(output), "OpenAI", compact);
      if (compact) await record({ kind: "action_args_parse", compact_attempts: 1, parse_failures: 0 });
      return result;
    } catch (error) {
      if (compact) await record({ kind: "action_args_parse", compact_attempts: 1, parse_failures: error.code === "ACTION_ARGS_JSON_PARSE" ? 1 : 0,
        validation_error: error.code !== "ACTION_ARGS_JSON_PARSE" });
      throw error;
    }
  }
}

export class GeminiLLM {
  constructor(
    apiKey,
    {
      fetchImpl = fetch,
      endpoint = "https://generativelanguage.googleapis.com/v1beta/models",
    } = {},
  ) {
    this.apiKey = apiKey;
    this.provider = "gemini";
    this.fetch = fetchImpl;
    this.endpoint = endpoint;
  }
  async decide(input, { record, signal, previewDecision }) {
    return decideWithBudget(this, input, { record, signal, previewDecision });
  }
  async requestDecision(input, { record, signal, previewDecision }, prepared) {
    if (!this.apiKey)
      throw new Error("Add your Gemini API key in Settings before inviting a companion.");
    const { prompt, loggedPrompt, injection, conversation_injection, play_injection, context_window } = prepared;
    const request = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        maxOutputTokens: outputTokenLimit(input),
        responseFormat: {
          text: { mimeType: "APPLICATION_JSON", schema: schemaFor(input, this.provider) },
        },
      },
    };
    const model = input.model.replace(/^models\//, "");
    previewDecision?.({ provider: "gemini", reasoning_effort: null, injection, conversation_injection, play_injection, context_window,
      input_summary: prepared.input_summary, request_state: "prepared" });
    await record({ kind: "llm_request", provider: "gemini", model,
      request: { ...request, contents: [{ role: "user", parts: [{ text: loggedPrompt }] }] },
      prompt: loggedPrompt, observation: observationReference(input.observation), observation_redacted: true, context_window,
      input_summary: prepared.input_summary });
    previewDecision?.({ request_state: "requesting" });
    const { response, raw, requestStarted } = await recordedFetch(this,
      `${this.endpoint}/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify(request),
      },
      { record, signal },
    );
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = { raw: raw.slice(0, 20000) };
    }
    await record({ kind: "llm_response", provider: "gemini", status: response.status, response: body });
    previewDecision?.({ request_state: "responded", duration_ms: Date.now() - requestStarted, usage: body.usageMetadata || null });
    if (!response.ok)
      throw new Error(`Gemini ${response.status}: ${body.error?.message || "Request failed."}`);
    if (body.promptFeedback?.blockReason)
      throw new Error(`Gemini blocked the request: ${body.promptFeedback.blockReason}.`);
    const candidate = body.candidates?.[0];
    if (candidate?.finishReason !== "STOP")
      throw new Error(`Gemini response did not complete: ${candidate?.finishReason || "no candidate"}.`);
    const text = (candidate.content?.parts || [])
      .filter(part => !part.thought && typeof part.text === "string")
      .map(part => part.text)
      .join("");
    return parseDecision(text, "Gemini", compactWire(input, this.provider));
  }
}

export class ClaudeLLM {
  constructor(
    apiKey,
    {
      fetchImpl = fetch,
      endpoint = "https://api.anthropic.com/v1/messages",
    } = {},
  ) {
    this.apiKey = apiKey;
    this.provider = "claude";
    this.fetch = fetchImpl;
    this.endpoint = endpoint;
  }
  async decide(input, { record, signal, previewDecision }) {
    return decideWithBudget(this, input, { record, signal, previewDecision });
  }
  async requestDecision(input, { record, signal, previewDecision }, prepared) {
    if (!this.apiKey)
      throw new Error("Add your Claude API key in Settings before inviting a companion.");
    const { prompt, loggedPrompt, injection, conversation_injection, play_injection, context_window } = prepared;
    const request = {
      model: input.model,
      max_tokens: outputTokenLimit(input),
      ...(/^claude-haiku-5-5(?:-|$)/.test(input.model)
        ? { thinking: { type: "disabled" } }
        : {}),
      messages: [{ role: "user", content: prompt }],
      output_config: {
        format: { type: "json_schema", schema: schemaFor(input, this.provider) },
      },
    };
    previewDecision?.({ provider: "claude", reasoning_effort: null, injection, conversation_injection, play_injection, context_window,
      input_summary: prepared.input_summary, request_state: "prepared" });
    await record({ kind: "llm_request", provider: "claude",
      request: { ...request, messages: [{ role: "user", content: loggedPrompt }] },
      prompt: loggedPrompt, observation: observationReference(input.observation), observation_redacted: true, context_window,
      input_summary: prepared.input_summary });
    previewDecision?.({ request_state: "requesting" });
    const { response, raw, requestStarted } = await recordedFetch(this, this.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(request),
    }, { record, signal });
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = { raw: raw.slice(0, 20000) };
    }
    await record({
      kind: "llm_response",
      provider: "claude",
      status: response.status,
      response: body,
    });
    previewDecision?.({ request_state: "responded", duration_ms: Date.now() - requestStarted, usage: body.usage || null });
    if (!response.ok)
      throw new Error(
        `Claude ${response.status}: ${body.error?.message || "Request failed."}`,
      );
    const refusal = (body.content || []).find((item) => item.type === "refusal");
    if (body.stop_reason === "refusal" || refusal)
      throw new Error(`Claude declined the request: ${refusal?.refusal || refusal?.text || "Request refused."}`);
    if (body.stop_reason !== "end_turn" && body.stop_reason !== "stop_sequence")
      throw new Error(
        `Claude response did not complete: ${body.stop_reason || "unknown"}.`,
      );
    const text = (body.content || [])
      .filter((item) => item.type === "text")
      .map((item) => item.text)
      .join("");
    return parseDecision(text, "Claude", compactWire(input, this.provider));
  }
}
