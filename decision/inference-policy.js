

export const INFERENCE_RETRY_POLICY = Object.freeze({
  openai_max_provider_calls_per_decision: 2,
  output_limit_retries: 1,
  context_budget_divisor: 2,
  context_retry_min_included_messages: 2,
  transport_timeout_ms: 90000,
  context_limit_error_code: "context_length_exceeded",
  context_limit_error_pattern: "context[_ ](?:length|window)|prompt.{0,30}too long|input.{0,30}too long|exceed.{0,40}(?:context|token)",
});

export const INPUT_WINDOW_POLICY = Object.freeze({
  default_input_budget_tokens: 200000,
  estimate_quarters_per_ascii_character: 1,
  estimate_quarters_per_non_ascii_character: 8,
  estimate_quarters_per_token: 4,
  framing_estimated_tokens: 256,
  minimum_retained_messages: 1,
});
