const worldLabel = (id, name) => (name || "Unknown") + (id ? " [" + id + "]" : "");

export function currentWorldText(conversation) {
  const world = conversation.current_world;
  return "Current world: " + worldLabel(world?.id, world?.name) + " | Dimension: " + (world?.dimension || "Unknown");
}

export function conversationTranscript(conversation) {
  const lines = [];
  const people = new Map(), participants = new Map();
  const scopeOf = message => [message.session_id || conversation.session_started_at, message.world_id, message.dimension, message.at.slice(0, 10)].join("|");
  for (const message of conversation.messages || []) {
    const person = message.player_id || message.speaker;
    if (!people.has(person)) people.set(person, person.startsWith("companion:") ? "companion" : "p" + (people.size + 1));
    const scope = scopeOf(message);
    if (!participants.has(scope)) participants.set(scope, new Map());
    if (message.player_id) participants.get(scope).set(person + "|" + message.speaker, message.speaker + " [" + people.get(person) + "]");
  }
  let previous = null;
  for (const message of conversation.messages || []) {
    const date = message.at.slice(0, 10);
    const scope = scopeOf(message);
    if (scope !== previous) {
      if (lines.length) lines.push("");
      lines.push("World: " + worldLabel(message.world_id, message.world_name) + " | Dimension: " + (message.dimension || "Unknown") +
        " | Session: " + (message.session_started_at || conversation.session_started_at || "Unknown") +
        " | Date: " + date + " | Times: UTC");
      const names = participants.get(scope);
      if (names.size) lines.push("Participants: " + [...names.values()].join(", "));
      previous = scope;
    }
    lines.push(message.at.slice(11).replace(/Z$/, "") + " " + message.speaker + ": " + message.text);
  }
  return lines.join("\n");
}

export function conversationReference(value) {
  return { kind: "conversation_ref", message_count: value.messages?.length ?? value.message_count ?? 0,
    session_started_at: value.session_started_at, history: value.history || [], revision: value.revision,
    ...(value.current_world ? { current_world: value.current_world } : {}) };
}


export function traceConversation(value, field = "") {
  if (!value || typeof value !== "object") return value;
  if (value.kind === "conversation_ref") return value;
  if (Array.isArray(value.messages) && (value.session_started_at || value.history))
    return conversationReference(value);
  if (Array.isArray(value)) return value.map(item => traceConversation(item));
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, key === "transcript" && typeof item === "string" ? "[Conversation stored in archive]" : traceConversation(item, key)]));
}
