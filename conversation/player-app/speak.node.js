export const speak = {
  kind: "task",
  label: "Speak",
  description: "Sends a message to Minecraft chat, splitting long replies into multiple messages.",
  color: "green",
  inputs: {
    text: "string|null",
  },
  outputs: { sent: "boolean" },
  executionOutputs: ["done"],
  async run({ text }, { signal, conversation, record, assertDecisionCurrent }) {
    signal.throwIfAborted();
    if (!text?.trim()) return { data: { sent: false }, exit: "done" };
    if (/[\r\n]/.test(text))
      throw new Error("Game chat must be one line.");
    if (text.trimStart().startsWith("/"))
      throw new Error(
        "Speak sends chat messages; game commands are not supported.",
      );
    const sent = await conversation.send(text, record, signal, assertDecisionCurrent);
    return { data: { sent }, exit: "done" };
  },
};
