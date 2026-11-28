export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
export const REASONING_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];


export const DEFAULT_CHARACTER_REASONING_EFFORT = "low";
export const withCharacterDefaults = character => ({ runtime_reasoning_effort: DEFAULT_CHARACTER_REASONING_EFFORT, ...character });

export function reasoningEffort(input) {
  const effort = input.reasoning_effort ?? "none";
  if (!REASONING_EFFORTS.includes(effort))
    throw new Error(`Reasoning effort must be one of: ${REASONING_EFFORTS.join(", ")}.`);
  return effort;
}

export function outputTokenLimit(input) {
  const limit = input.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error("Output token limit must be a positive integer.");
  return limit;
}
