export const branch = {
  kind: "task",
  label: "Branch",
  description: "Takes exactly one path, based on a boolean.",
  color: "amber",
  inputs: { condition: "boolean" },
  outputs: {},
  executionOutputs: ["true", "false"],
  run({ condition }) {
    return { data: {}, exit: condition ? "true" : "false" };
  },
};
