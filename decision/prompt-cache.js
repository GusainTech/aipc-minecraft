import { createHash } from "node:crypto";


export const CONVERSATION_BOUNDARY = "<!-- companion:conversation -->";
export const STATE_BOUNDARY = "<!-- companion:state -->";
export const MEMORY_BOUNDARY = "<!-- companion:memory -->";

export function promptSections(template) {
  const sections = template.split(CONVERSATION_BOUNDARY);
  if (sections.length !== 2) return null;
  const tail = sections[1].split(STATE_BOUNDARY);
  if (tail.length !== 2) return null;
  const memory = tail[0].split(MEMORY_BOUNDARY);
  if (memory.length > 2) return null;
  const result = [sections[0], memory[0], tail[1]];
  result.memory = memory.length === 2 ? memory[1] : null;
  return result;
}

export function supportsExplicitCache(model) {
  const version = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(model || "");
  return !!version && (+version[1] >= 6 || +version[1] === 5 && +version[2] >= 6);
}



export function conversationChunks(conversation) {
  return (conversation?.messages || []).map(message => {
    const identity = message.player_id ? ` [${message.player_id}]` : "";
    return `World: ${message.world_name || "Unknown"}${message.world_id ? ` [${message.world_id}]` : ""}`
      + ` | Dimension: ${message.dimension || "Unknown"}`
      + ` | Session: ${message.session_started_at || conversation.session_started_at || "Unknown"}`
      + ` | Date: ${message.at.slice(0, 10)} | Times: UTC\n`
      + `${message.at.slice(11).replace(/Z$/, "")} ${message.speaker}${identity}: ${message.text}\n`;
  });
}

export function cachedTransport(parts) {
  const history = parts.filter(part => part.section === "conversation");




  const memory = parts.filter(part => part.section === "memory");
  const experience = parts.filter(part => part.section === "experience_bank");



  const priorBankBoundary = experience.find(part => part.cache_reuse_boundary);
  const bankBoundaries = priorBankBoundary ? [priorBankBoundary, ...experience.slice(-1)] : experience.slice(-2);
  const boundaries = new Set(experience.length || parts.some(part => part.section === "experience_tail")
    ? [parts[0], ...bankBoundaries, ...history.slice(-1)]
    : [parts[0], ...history.slice(-2), ...memory.slice(-1)]);
  const block = (part, logged) => ({ type: "input_text", text: logged ? part.logged : part.text,
    ...(boundaries.has(part) ? { prompt_cache_breakpoint: { mode: "explicit" } } : {}) });
  const messages = logged => parts.map(part => ({ role: "user", content: [block(part, logged)] }));
  return {
    transport_input: messages(false), logged_input: messages(true),
    prompt_cache: { mode: "explicit", ttl: "30m", sections: parts.map((part, index) => ({
      index, section: part.section, characters: part.text.length, breakpoint: boundaries.has(part),
      sha256: createHash("sha256").update(part.text).digest("hex"),
    })) },
  };
}
