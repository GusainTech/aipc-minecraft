
export function parseConversationText(text, through = Infinity) {
  const rows = text.split("\n");
  if (rows.at(-1) === "") rows.pop();
  let session = {}, scope = {}, speakers = {}, messages = [], last = 0;
  const outgoing = new Map();
  const bySequence = new Map();
  for (let i = 0; i < rows.length; i++) {
    let row;
    try { row = JSON.parse(rows[i]); }
    catch {
      if (i === rows.length - 1 && !text.endsWith("\n")) break;
      throw new Error("Conversation archive is damaged at line " + (i + 1));
    }
    if (row.kind === "session") session = row;
    else if (row.kind === "scope") scope = row;
    else if (row.kind === "speaker") speakers[row.key] = row;
    else if (["message", "outgoing"].includes(row.kind) && row.n <= through) {
      const person = speakers[row.speaker];
      if (!person) throw new Error("Conversation speaker is missing.");
      const message = { speaker: person.name, player_id: person.person_id, identity: person.identity,
        text: row.text, at: scope.date + "T" + row.at + "Z", direction: row.direction,
        session_id: session.id, session_started_at: session.started_at,
        world_id: scope.world?.id || null, world_name: scope.world?.name || null,
        dimension: scope.dimension || null, archive: { session: session.id, n: row.n } };
      last = Math.max(last, row.n);
      if (row.kind === "outgoing") outgoing.set(row.n, message);
      else { messages.push(message); bySequence.set(row.n, message); }
    } else if (row.kind === "sent" && outgoing.has(row.n)) {
      const message = { ...outgoing.get(row.n), delivery: "submitted" };
      if (row.confirmed) {
        message.delivery = "echoed";
        messages.push(message); bySequence.set(row.n, message); outgoing.delete(row.n);
      } else outgoing.set(row.n, message);
    } else if (row.kind === "echo") {
      if (outgoing.has(row.n)) {
        const confirmed = { ...outgoing.get(row.n), delivery: "echoed" };
        messages.push(confirmed); bySequence.set(row.n, confirmed); outgoing.delete(row.n);
      }
      const message = bySequence.get(row.n);
      if (message) message.delivery = "echoed";
    }
  }
  messages.sort((a, b) => a.archive.n - b.archive.n);
  return { session, messages, last, delivery_unknown: [...outgoing.values()],
    all_messages: [...messages, ...outgoing.values()].sort((a, b) => a.archive.n - b.archive.n) };
}
