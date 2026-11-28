import { isDeepStrictEqual } from "node:util";
import { clone } from "../../runtime/files.js";
import { decide } from "./decide.node.js";

export const prepare_decision_review = {
  kind: "task",
  label: "Prepare decision review",
  color: "blue",
  description: "Checks whether new dialogue, observations, or action results need the candidate decision to be reconsidered. Known progress of a flee already under way remains valid. A silent keep/null overtaken by non-conversation facts defers directly to a fresh decision without committing its activity or timer. Otherwise, refreshes configured context sources only when review is needed. Literal/custom inputs stay configured data. No LLM call occurs here.",
  inputs: { candidate: "object" },
  outputs: { required: "boolean", changes: "array", candidate: "object", context: "object" },
  executionOutputs: ["done"],
  async run({ candidate }, context) {
    return { data: await context.prepareDecisionReview(candidate), exit: "done" };
  },
};

export const review_decision = {
  kind: "task",
  label: "Review decision if needed",
  color: "purple",
  requiresApiKey: true,
  description: "When context changed, performs one semantic review with the candidate and refreshed context to retain or revise speech and actions. Its underlying API requests follow the same output/context-limit retry and soft input-window policies as Decide. Otherwise passes the candidate through without an API call. Chat arriving during this review does not void the reviewed effects; the queued chat starts the next decision. Other meaningful changes defer its effects to a fresh flow. Semantic review does not loop or cancel HTTP for ordinary progress or chat.",
  runtimePolicies: decide.runtimePolicies,
  inputs: { prompt: "string", required: "boolean", review_changes: "array", review_candidate: "object", context: "object" },
  outputs: { decision: "object", reviewed: "boolean", disposition: "string", changes: "array" },
  executionOutputs: ["done"],
  async run({ prompt, required, review_changes: changes, review_candidate: candidate, context: input }, context) {
    if (!required) {
      await context.record({ kind: "play_decision_review_bypassed", changes: [] });
      return { data: { decision: clone(candidate), reviewed: false, disposition: "not_needed", changes: [] }, exit: "done" };
    }
    const reviewInput = { ...clone(input), prompt: `${input.prompt}\n\n${prompt}`,
      review_candidate: clone(candidate), review_changes: clone(changes) };
    const result = await decide.run(reviewInput, { ...context,
      captureDecisionInput: payload => context.captureDecisionInput?.({ ...payload,
        review_candidate: clone(candidate), review_changes: clone(changes) }),
    });
    const disposition = isDeepStrictEqual(candidate, result.data) ? "retained" : "changed";
    await context.record({ kind: "play_decision_reviewed", disposition, changes: clone(changes),
      candidate: clone(candidate), decision: clone(result.data), ticket: clone(context.decisionTicket) });
    return { data: { decision: result.data, reviewed: true, disposition, changes: clone(changes) }, exit: "done" };
  },
};
