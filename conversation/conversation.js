export const systemClock = {
  now: () => Date.now(),
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: (timer) => clearTimeout(timer),
};

const timestamp = (time) =>
  new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");

const MAX_TIMER_SECONDS = 2147483647 / 1000;

function splitChat(text) {
  const messages = [];
  let message = "";
  for (const character of text) {
    if (message.length + character.length > 256) {
      messages.push(message);
      message = "";
    }

    if (!message && character === "/") message = " ";
    message += character;
  }
  if (message) messages.push(message);
  return messages;
}

export function validateDecision({
  should_speak,
  chat,
  revisit_after_seconds,
  activity,
  action,
}) {
  if (
    typeof should_speak !== "boolean" ||
    (chat !== null && typeof chat !== "string")
  )
    throw new Error(
      "A decision needs a boolean should_speak and a string or null chat.",
    );
  if (should_speak && !chat?.trim())
    throw new Error("A spoken decision needs a message.");
  if (
    chat &&
    (/[\r\n]/.test(chat) || chat.trimStart().startsWith("/"))
  )
    throw new Error(
      "Chat must be one line, without a game command.",
    );
  if (
    revisit_after_seconds !== null &&
    (!Number.isFinite(revisit_after_seconds) ||
      revisit_after_seconds <= 0 ||
      revisit_after_seconds > MAX_TIMER_SECONDS)
  )
    throw new Error(
      "Revisit interval must be a positive number of seconds within the platform timer range, or null.",
    );
  if (activity != null && (typeof activity !== "object" || Array.isArray(activity) ||
    typeof activity.intent !== "string" || typeof activity.reason !== "string" ||
    !Array.isArray(activity.next_steps) || activity.next_steps.some(step => typeof step !== "string")))
    throw new Error("An activity needs an intent, a reason, and a list of possible next steps.");
  if (action != null) {
    if (typeof action !== "object" || !["keep", "start", "queue", "replace", "stop"].includes(action.mode) ||
      !Array.isArray(action.actions) || action.actions.length > 32 || action.actions.some(request =>
        !request || typeof request.name !== "string" || !request.args || typeof request.args !== "object" || Array.isArray(request.args)))
      throw new Error("An action decision needs a mode and up to 32 registered action requests.");
    if (["keep", "stop"].includes(action.mode) && action.actions.length)
      throw new Error("Keeping or stopping actions cannot also submit new actions.");
    if (["start", "queue", "replace"].includes(action.mode) && !action.actions.length)
      throw new Error("Starting, queuing, or replacing actions needs at least one action.");
  }
}

export class Conversation {
  constructor({
    game,
    clock = systemClock,
    record = async () => {},
    onChange = () => {},
    onError = () => {},
    archive = null,
    history = null,
  }) {
    Object.assign(this, { game, clock, record, onChange, onError });
    this.archive = archive;
    this.messages = history?.messages?.map(message => ({ ...message })) || [];
    this.restoredCount = this.messages.length;
    this.history = history?.history || [];
    this.listeners = new Map();
    this.timer = null;
    this.nextCheckAt = null;
    this.stopped = false;
    this.offChat = null;
    this.startedAt = timestamp(clock.now());
  }
  log(event, record = this.record) {
    Promise.resolve(record(event)).catch(this.onError);
  }
  changed() {
    this.onChange(
      {
        message_count: this.messages.length,
        next_check_at: this.nextCheckAt,
      },
      this.preview(),
    );
  }
  start() {
    if (this.offChat || this.stopped) return;


    this.attention = this.game.chatAttention?.(this.clock) ?? null;
    this.offChat = this.game.onChat((speaker, text) => {
      if (speaker === this.game.username) { this.archive?.echo(text).catch(this.onError); return; }
      if (this.stopped) return;
      const recorded = this.addMessage(speaker, text, "received");
      if (this.archive) Promise.resolve(recorded).catch(this.onError);
      if (this.attention && !this.attention.hears(speaker, text)) return;
      this.wake("message_received", { sender: speaker, text });
    });
    this.changed();
    queueMicrotask(() => this.wake("session_started"));
  }
  subscribe(reason, listener) {
    if (!this.listeners.has(reason)) this.listeners.set(reason, new Set());
    const listeners = this.listeners.get(reason);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  addMessage(speaker, text, direction, record, send, beforeSend) {
    const message = {
      speaker,
      text,
      at: this.archive ? new Date(this.clock.now()).toISOString() : timestamp(this.clock.now()),
    };
    const publish = (stored) => {
      this.messages.push(stored);
      this.log(
        {
          kind: `conversation_${direction}`,
          message: { ...stored },
          message_count: this.messages.length,
        },
        record,
      );
      this.changed();
      return stored;
    };
    if (!this.archive) return publish(message);
    const identity = this.game.chatIdentity?.(speaker) || {};
    if (direction === "sent") Object.assign(identity, { player_id: "companion:" + this.archive.owner, identity: "companion" });
    Object.assign(message, { direction, ...identity,
      dimension: identity.dimension ?? this.game.observe()?.world?.dimension,
      world_id: this.archive.world?.id, world_name: this.archive.world?.name,
      session_id: this.archive.session.id, session_started_at: this.archive.session.started_at });
    const pending = this.archive.append(message, send ? async () => {
      const receipt = await send();
      if (receipt?.confirmed) { message.delivery = "echoed"; publish(message); }
      return receipt;
    } : undefined, beforeSend);
    if (!send) publish(message);
    return pending.then(stored => { Object.assign(message, stored); return stored; });
  }
  wake(reason, data = {}) {
    if (this.stopped) return;
    for (const listener of this.listeners.get(reason) || [])
      listener({ data, exit: "done" });
  }
  snapshot() {
    return {
      now: timestamp(this.clock.now()),
      session_started_at: this.startedAt,
      last_other_message_at: this.messages.findLast(message => message.direction === "received" || message.speaker !== this.game.username)?.at || null,
      last_self_message_at: this.messages.findLast(message => message.direction === "sent" || message.speaker === this.game.username)?.at || null,
      messages: this.messages.map((message) => ({ ...message })),
      ...(this.archive ? { restored_message_count: this.restoredCount,
        archive_generation: this.archive.index.generation,
        current_world: { id: this.archive.world?.id || null, name: this.archive.world?.name || null,
          dimension: this.game.chatIdentity?.(this.game.username)?.dimension ?? this.game.observe()?.world?.dimension ?? null },
        history: this.archive.index.sessions.map(item => ({ ...item })), revision: this.messages.length } : {}),
    };
  }
  preview() {
    return { now: timestamp(this.clock.now()), session_started_at: this.startedAt,
      message_count: this.messages.length, restored_message_count: this.restoredCount,
      messages: this.messages.slice(-50).map(message => ({ ...message })),
      history: this.archive?.index.sessions.map(item => ({ ...item })) || [], revision: this.messages.length };
  }
  send(text, record, signal, beforeSend) {
    if (this.stopped) return false;
    if (this.attention?.said(text) === false) return false;
    if (this.archive) return this.sendStored(text, record, signal, beforeSend);
    const messages = splitChat(text);
    const next = index => {
      if (index === messages.length) return true;
      beforeSend?.();
      const sent = this.game.speak(messages[index], { signal });
      const publish = () => { this.addMessage(this.game.username, messages[index], "sent", record); return next(index + 1); };
      return sent?.then ? sent.then(publish) : publish();
    };
    return next(0);
  }
  async sendStored(text, record, signal, beforeSend) {
    for (const message of splitChat(text)) {
      if (this.stopped) return false;
      const stored = await this.addMessage(this.game.username, message, "sent", record,
        () => this.game.speak(message, { signal }), beforeSend);
      if (stored.delivery !== "echoed") return false;
    }
    return true;
  }
  async flush() { await this.archive?.flush(); }
  schedule(delaySeconds, minimumSeconds, record) {
    validateDecision({
      should_speak: false,
      chat: null,
      revisit_after_seconds: delaySeconds,
    });
    if (
      !Number.isFinite(minimumSeconds) ||
      minimumSeconds < 0.001 ||
      minimumSeconds > MAX_TIMER_SECONDS
    )
      throw new Error(
        `Minimum revisit interval must be between 0.001 and ${MAX_TIMER_SECONDS} seconds.`,
      );
    this.clearTimer();
    if (this.stopped || delaySeconds === null) return;
    const effectiveMilliseconds = Math.ceil(
      Math.max(minimumSeconds, delaySeconds) * 1000,
    );
    this.nextCheckAt = new Date(
      this.clock.now() + effectiveMilliseconds,
    ).toISOString();
    this.log(
      {
        kind: "conversation_scheduled",
        requested_seconds: delaySeconds,
        effective_seconds: effectiveMilliseconds / 1000,
        next_check_at: this.nextCheckAt,
      },
      record,
    );
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.nextCheckAt = null;
      this.changed();
      this.wake("time_elapsed");
    }, effectiveMilliseconds);
    this.changed();
  }
  clearTimer() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.nextCheckAt = null;
    this.changed();
  }
  stop() {
    this.stopped = true;
    this.clearTimer();
    this.offChat?.();
    this.offChat = null;
    this.listeners.clear();
  }
}
