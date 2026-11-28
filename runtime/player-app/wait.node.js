import { setTimeout } from "node:timers/promises";

export const wait = {
  kind: "task",
  label: "Wait",
  description: "Pauses the flow for a number of milliseconds.",
  color: "neutral",
  inputs: { duration_ms: "number" },
  outputs: {},
  executionOutputs: ["done"],
  async run({ duration_ms }, { signal }) {
    if (
      !Number.isFinite(duration_ms) ||
      duration_ms < 0 ||
      duration_ms > 3600000
    )
      throw new Error(
        "Wait duration must be between 0 and 3,600,000 milliseconds.",
      );
    await setTimeout(duration_ms, undefined, { signal });
    return { data: {}, exit: "done" };
  },
};
