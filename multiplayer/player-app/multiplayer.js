



import { observationSettings } from "../../observation/player-app/observation-settings.js";
import { invitedBy, isOtherAro, isWorldOwner, normalizeWorldRoles, playerRoles } from "./world-roles.js";
import { addressees, namesPlayer } from "./names.js";



export const PARTNER_MS = 60000;

export const RECENT_LINES = 12;
const LINE_TEXT_MAX = 160;

const states = new WeakMap();
/** The multiplayer state of one game connection. */
export function multiplayerOf(game) {
  let state = states.get(game);
  if (!state) states.set(game, state = new Multiplayer(game));
  return state;
}

/**
 * The decision's observation with observation.multiplayer added in multiplayer, and observation.invited_by (the online
 * player who invited this companion, by the roles report's inviter_sha256) whenever it is known, alone with one player
 * too (decision/player-app/decide.node.js, right before the model is asked). The conversation is the decision's own, so
 * the line that started the decision is among recent_lines.
 */
export function multiplayerObservation(observation, conversation, game, options) {
  const state = game ? multiplayerOf(game) : null;
  const part = state ? state.context(observation, conversation, options) : null;
  const inviter = state ? state.invitedBy(observation) : null;
  return part || inviter ? { ...observation, ...(inviter ? { invited_by: inviter } : {}), ...(part ? { multiplayer: part } : {}) } : observation;
}

export class Multiplayer {
  constructor(game) {
    this.game = game;
    this.roles = null;
  }
  /** A roles report from whatever runs the engine ({ owner_sha256, aros }); each replaces the last. Returns how many roles it holds. */
  receiveWorldRoles(roles) {
    this.roles = normalizeWorldRoles(roles);
    return this.roles ? this.roles.aros.length + (this.roles.owner_sha256 ? 1 : 0) + (this.roles.inviter_sha256 ? 1 : 0) : 0;
  }
  you() { return this.game?.username || ""; }
  /** Every online player but this companion: people and other people's Aros. */
  others() {
    const you = this.you();
    return Object.keys(this.game?.bot?.players || {}).filter((name) => name !== you);
  }
  isOtherAro(name) { return isOtherAro(name, this.roles); }
  isWorldOwner(name) { return isWorldOwner(name, this.roles); }
  /** The online player who invited this companion, among the observation's own roster, or null (unknown, offline or roster off). */
  invitedBy(observation) {
    if (!observation || typeof observation !== "object" || observation.connected === false) return null;
    if (observation.observation_settings && !observationSettings(observation.observation_settings).roster) return null;
    return invitedBy(observation.other_online_player_names, this.roles);
  }
  /** The chat attention rule for one conversation (attention.js reads it through hears and said). */
  attention(clock) { return new Attention(this, clock); }
  /**
   * observation.multiplayer for a decision, or null alone with one player: this companion's name, the world owner
   * and other Aros among the online players when known, and the lines of this session said since the companion last
   * spoke, with the players each names ("you" is this companion). The roster is the observation's own, so with the roster setting off there is no
   * multiplayer part either.
   */
  context(observation, conversation, { lines = RECENT_LINES } = {}) {
    if (!observation || typeof observation !== "object" || observation.connected === false) return null;
    if (observation.observation_settings && !observationSettings(observation.observation_settings).roster) return null;
    const others = Array.isArray(observation.other_online_player_names) ? observation.other_online_player_names.filter((name) => typeof name === "string") : [];
    if (others.length < 2) return null;
    const you = typeof observation.self?.username === "string" && observation.self.username ? observation.self.username : this.you();
    const roles = playerRoles(others, this.roles) ?? {};
    const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
    const since = Date.parse(conversation?.session_started_at) || 0;


    const own = (message) => message?.speaker === you || message?.direction === "sent";
    const after = messages.findLastIndex(own) + 1;
    const recent = messages.slice(after).filter((message) => message && typeof message.text === "string" && typeof message.speaker === "string"
      && !own(message) && (Date.parse(message.at) || 0) >= since)
      .slice(-lines).map((message) => ({ at: typeof message.at === "string" ? message.at.slice(11, 19) : null, from: message.speaker,
        text: message.text.slice(0, LINE_TEXT_MAX), to: addressees(message.text, { you, others }) }));
    return { you, ...roles, recent_lines: recent };
  }
}

/**
 * The chat attention rule (owner decision 2026-11-14): whether a line starts a decision at once. Another Aro's line
 * never does (it waits for the next decision, so two Aros cannot keep waking each other). A line that names only
 * other players is theirs, even from the world owner or a partner. Alone with one person every other line does, as
 * without multiplayer. With two or more people, a line does when it names this companion, comes from the world owner,
 * or comes from a partner (someone who named the companion within PARTNER_MS), and once when it answers the
 * companion's question to that person by name. A remark of the companion's that names someone does not make them a
 * partner: then friends chatting would wake it line by line. Lines that do not start a decision are kept and read at
 * the next one. The companion's own lines go through said: one line to another Aro until a person speaks again.
 */
export class Attention {
  constructor(multiplayer, clock) {
    this.multiplayer = multiplayer;
    this.clock = clock;
    this.partners = new Map();
    this.asked = new Map();
  }
  now() { return this.clock?.now?.() ?? Date.now(); }
  hears(speaker, text) {
    const multiplayer = this.multiplayer;
    if (multiplayer.isOtherAro(speaker)) return false;

    this.answeredAro = false;
    const others = multiplayer.others();
    if (others.length < 2) return true;
    const to = addressees(text, { you: multiplayer.you(), others });
    if (to.length && !to.includes("you")) return false;
    const people = others.filter((name) => !multiplayer.isOtherAro(name));
    if (people.length < 2) return true;
    const now = this.now();
    if (to.includes("you") || multiplayer.isWorldOwner(speaker) || (this.partners.get(speaker) ?? -Infinity) > now - PARTNER_MS) {
      this.partners.set(speaker, now);
      return true;
    }
    if ((this.asked.get(speaker) ?? -Infinity) > now - PARTNER_MS) { this.asked.delete(speaker); return true; }
    return false;
  }




  said(text) {
    if (typeof text !== "string") return true;
    const others = this.multiplayer.others();
    if (others.some((name) => this.multiplayer.isOtherAro(name) && namesPlayer(text, [name]))) {
      if (this.answeredAro) return false;
      this.answeredAro = true;
    }
    if (text.includes("?")) {
      const now = this.now();
      for (const person of others) if (!this.multiplayer.isOtherAro(person) && namesPlayer(text, [person])) this.asked.set(person, now);
    }
    return true;
  }
}
