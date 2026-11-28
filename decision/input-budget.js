import { conversationTranscript, currentWorldText } from "../memory/memory-format.js";
import { INPUT_WINDOW_POLICY, INFERENCE_RETRY_POLICY } from "./inference-policy.js";

export const DEFAULT_INPUT_BUDGET_TOKENS = INPUT_WINDOW_POLICY.default_input_budget_tokens;



export function estimateInputTokens(text) {
  let quarters = 0;
  for (const character of String(text)) quarters += character.codePointAt(0) < 128
    ? INPUT_WINDOW_POLICY.estimate_quarters_per_ascii_character : INPUT_WINDOW_POLICY.estimate_quarters_per_non_ascii_character;
  return Math.ceil(quarters / INPUT_WINDOW_POLICY.estimate_quarters_per_token);
}

export function inputBudget(input) {
  const budget = input.input_budget_tokens ?? DEFAULT_INPUT_BUDGET_TOKENS;
  if (!Number.isInteger(budget) || budget < 1) throw new Error("Input budget must be a positive integer.");
  return budget;
}

export function formatConversation(conversation, messages = conversation.messages) {
  const value = { ...conversation, messages };
  return { ...value, transcript: conversationTranscript(value), current_world_text: currentWorldText(value) };
}

function sourceRanges(messages) {
  const ranges = new Map();
  for (const message of messages) {
    if (!message.archive) continue;
    const { session, n } = message.archive;
    if (!ranges.has(session)) ranges.set(session, { id: session, from: n, through: n });
    else ranges.get(session).through = n;
  }
  return [...ranges.values()];
}

export function fitConversationInput(input, render, { schema = null } = {}) {
  const budget = inputBudget(input);
  const schemaCharacters = schema ? JSON.stringify(schema).length : 0;
  const schemaTokens = schema ? estimateInputTokens(JSON.stringify(schema)) : 0;
  const messages = input.conversation?.messages || [];
  const transcribable = messages.every(message => typeof message.at === "string" && typeof message.speaker === "string");
  const candidate = start => {
    const selected = start === 0 ? input : { ...input, conversation: transcribable
      ? formatConversation(input.conversation, messages.slice(start)) : { ...input.conversation, messages: messages.slice(start) } };
    const rendered = render(selected);
    return { input: selected, rendered, estimated: estimateInputTokens(rendered.prompt) + schemaTokens + INPUT_WINDOW_POLICY.framing_estimated_tokens, start };
  };
  let fitted = candidate(0);
  if (fitted.estimated > budget && messages.length > INPUT_WINDOW_POLICY.minimum_retained_messages) {


    let left = 1, right = messages.length - INPUT_WINDOW_POLICY.minimum_retained_messages;
    fitted = candidate(right);
    while (left < right) {
      const middle = Math.floor((left + right) / 2), value = candidate(middle);
      if (value.estimated <= budget) { right = middle; fitted = value; }
      else left = middle + 1;
    }
    fitted = candidate(left);
  }
  const selected = messages.slice(fitted.start);
  return { ...fitted.rendered, context_window: {
    policy_id: "inference.context_window", policy: INPUT_WINDOW_POLICY,
    selection_reason: fitted.start ? "oldest_complete_messages_omitted" : fitted.estimated > budget ? "fixed_context_or_latest_message_exceeds_soft_budget" : "all_messages_fit",
    budget_tokens: budget, estimated_input_tokens: fitted.estimated,
    estimate_method: `local_character_estimate; includes response schema and ${INPUT_WINDOW_POLICY.framing_estimated_tokens} framing tokens; API usage is authoritative`,
    prompt_estimated_tokens: estimateInputTokens(fitted.rendered.prompt),
    response_schema_characters: schemaCharacters, response_schema_estimated_tokens: schemaTokens,
    framing_estimated_tokens: INPUT_WINDOW_POLICY.framing_estimated_tokens,
    total_messages: messages.length, included_messages: selected.length, omitted_messages: fitted.start,
    first_message_at: selected[0]?.at || null, last_message_at: selected.at(-1)?.at || null,
    history: sourceRanges(selected), over_soft_budget: fitted.estimated > budget,
  } };
}

export function isContextLimitError(error) {
  return error?.code === INFERENCE_RETRY_POLICY.context_limit_error_code
    || new RegExp(INFERENCE_RETRY_POLICY.context_limit_error_pattern, "i").test(error?.message || "");
}

export function assertDecisionBudget(prepared) {
  const window = prepared.context_window;
  if (!window || window.estimated_input_tokens > window.budget_tokens)
    throw Object.assign(new Error("The fixed decision context or latest message does not fit the engine input budget."),
      { code: "INPUT_BUDGET_EXCEEDED" });
}



export function assertFinalDecisionRequest(request, prepared) {
  assertDecisionBudget(prepared);
  const mismatch = () => { throw Object.assign(new Error("The final request differs from the engine input estimate."), { code: "INPUT_BUDGET_MISMATCH" }); };
  if (typeof request.input !== "string" && (!Array.isArray(request.input) || !request.input.length || request.input.some(message =>
    message?.role !== "user" || !Array.isArray(message.content) || !message.content.length || message.content.some(part =>
      part?.type !== "input_text" || typeof part.text !== "string")))) mismatch();
  if (!request.text?.format?.schema || typeof request.text.format.schema !== "object" || Array.isArray(request.text.format.schema)) mismatch();
  const text = typeof request.input === "string" ? request.input : request.input.map(message => message.content.map(part => part.text).join("")).join("");
  const estimated = estimateInputTokens(text) + estimateInputTokens(JSON.stringify(request.text.format.schema)) + INPUT_WINDOW_POLICY.framing_estimated_tokens;
  if (text !== prepared.prompt || estimated !== prepared.context_window.estimated_input_tokens)
    mismatch();
}
