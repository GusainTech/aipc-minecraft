











import { multiplayerOf } from "../../multiplayer/player-app/multiplayer.js";
import { MY_NAME_POLICY } from "../gameplay-policy.js";

const NAME_CHARACTERS = /^[A-Za-z0-9_]*$/;
const DEFAULT_NAME = "aro";

/** The Minecraft name rule a name breaks first: 'characters', 'short', 'long', or null when it fits. */
export function nameShapeProblem(name) {
  if (typeof name !== "string" || !NAME_CHARACTERS.test(name)) return "characters";
  if (name.length < MY_NAME_POLICY.min_characters) return "short";
  if (name.length > MY_NAME_POLICY.max_characters) return "long";
  return null;
}


const REFUSALS = Object.freeze({
  characters: name => `${JSON.stringify(name)} can't be my name: a Minecraft name uses only English letters A-Z, digits 0-9 and _, with no spaces. Suggest a romanized or simpler spelling and ask them to confirm it.`,
  short: name => `${JSON.stringify(name)} is too short: my name needs at least ${MY_NAME_POLICY.min_characters} characters. Suggest a longer version and ask them to confirm it.`,
  long: name => `${JSON.stringify(name)} is too long: my name can have at most ${MY_NAME_POLICY.max_characters} characters. Suggest a shortened version and ask them to confirm it.`,
  blocked: name => `${JSON.stringify(name)} isn't allowed as my name: it is someone else's name (such as Minecraft's or a well-known player's) or has a word names can't use. Ask for a different name.`,
  player: name => `${JSON.stringify(name)} is the Minecraft name of a player who opens worlds on this PC, so I can't take it. Ask for a different name.`,
  signed_out: () => "I couldn't save the name: the Aro app isn't signed in to an account.",
  unavailable: () => "I can't save a new name here: this game was not started from the Aro app of the player who invited me.",
  save_failed: () => "I couldn't save the name to the Aro account just now. Tell them, and try once more a little later.",
});

/**
 * Who may name the companion now: { ok: true, player } with the inviter's name, or { ok: false, reason, message }.
 * observation is the game's current one, conversation the session's (messages with speaker, direction and at).
 */
export function namingPlayer({ game, observation, conversation, now }) {
  const inviter = game ? multiplayerOf(game).invitedBy(observation) : null;
  if (!inviter) return { ok: false, reason: "inviter_unknown",
    message: "Only the player who invited me into this world can give me a new name, and I can't tell who that is here, so I can't change my name in this world." };
  const multiplayer = multiplayerOf(game);
  const you = typeof observation?.self?.username === "string" && observation.self.username ? observation.self.username : game.username;
  const since = Date.parse(conversation?.session_started_at) || 0;
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  const last = messages.findLast(message => message && typeof message.speaker === "string" && message.speaker !== you
    && message.direction !== "sent" && !multiplayer.isOtherAro(message.speaker) && (Date.parse(message.at) || 0) >= since);
  const at = Date.parse(last?.at) || 0;
  if (!last || now - at > MY_NAME_POLICY.confirm_window_ms) return { ok: false, reason: "no_recent_confirmation", player: inviter,
    message: `I only take a new name right after ${inviter}, who invited me, gives and confirms it in chat. Ask ${inviter} to confirm the name first.` };
  if (last.speaker.toLowerCase() !== inviter.toLowerCase()) return { ok: false, reason: "not_inviter", player: inviter, speaker: last.speaker,
    message: `Only ${inviter}, who invited me, can give me a new name, and ${last.speaker} spoke last. Ask ${inviter} to confirm the name.` };
  return { ok: true, player: inviter };
}

/**
 * Runs set_my_name: the speaker check, the Minecraft name rules, then the injected save
 * (setter(name) resolving { ok: true, name } or { ok: false, code, error }). Returns an action outcome
 * { status, message, details }.
 */
export async function setMyName({ args, setter, game, observation, conversation, now, signal }) {
  const name = typeof args?.name === "string" ? args.name.trim() : "";
  const fail = (code, message, details = {}) => ({ status: "failed", message, details: { name, code, ...details } });
  if (typeof setter !== "function") return fail("unavailable", REFUSALS.unavailable());
  const speaker = namingPlayer({ game, observation, conversation, now });
  if (!speaker.ok) return fail(speaker.reason, speaker.message, { ...(speaker.player ? { invited_by: speaker.player } : {}),
    ...(speaker.speaker ? { last_speaker: speaker.speaker } : {}) });
  const shape = nameShapeProblem(name);
  if (shape) return fail(shape, REFUSALS[shape](name), { invited_by: speaker.player });
  let saved;
  try { saved = await setter(name); }
  catch { saved = { ok: false, code: "save_failed" }; }
  signal?.throwIfAborted();
  if (!saved?.ok) {
    const code = Object.hasOwn(REFUSALS, saved?.code) ? saved.code : "save_failed";
    return fail(code, REFUSALS[code](name), { invited_by: speaker.player });
  }
  const shown = typeof saved.name === "string" && saved.name ? saved.name : name;
  const back = shown.toLowerCase() === DEFAULT_NAME;
  return { status: "completed",
    message: `${back ? "My name is Aro again" : `Saved: my name is now ${shown}`} on ${speaker.player}'s Aro account, and the Aro app shows it. `
      + "My name tag in the game changes from the next game, because Minecraft knows players by the name they join with; my items come along with me.",
    details: { name: shown, code: "saved", invited_by: speaker.player, applies_in_game: "next_game" } };
}
