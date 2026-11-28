import { randomUUID } from "node:crypto";
import { systemClock } from "../conversation/conversation.js";


export class Observations {
  constructor({ collect, onChange = () => {}, clock = systemClock, interval = 1000 }) {
    Object.assign(this, { collect, onChange, clock, interval });
    this.value = { connected: false };
    this.timer = null;
    this.active = false;
  }
  start(sessionId = randomUUID()) {
    this.stop(false);
    this.sessionId = sessionId;
    this.revision = 0;
    this.active = true;
    this.refresh();
    this.schedule();
  }
  refresh(force = false) {
    if (!this.active) return;
    const collected = this.collect(), signature = JSON.stringify(collected);
    if (!force && signature === this.signature) return;
    this.signature = signature;
    this.value = {
      ...structuredClone(collected),
      meta: {
        source: "minecraft",
        session_id: this.sessionId,
        revision: ++this.revision,
        captured_at: new Date(this.clock.now()).toISOString(),
      },
    };
    this.onChange(this.snapshot());
  }
  schedule() {
    if (!this.active) return;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.refresh(true);
      this.schedule();
    }, this.interval);
    this.timer?.unref?.();
  }
  snapshot() {
    return structuredClone(this.value);
  }
  stop(notify = true) {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    const wasActive = this.active;
    this.active = false;
    this.signature = null;
    this.value = { connected: false };
    if (notify && wasActive) this.onChange(this.snapshot());
  }
}

export function observationReference(value) {
  if (value?.kind === "observation_ref") return value;
  const meta = value?.meta || {};
  return {
    kind: "observation_ref",
    omitted: true,
    ...Object.fromEntries(["source", "session_id", "revision", "captured_at", "scene"]
      .filter(key => meta[key] !== undefined).map(key => [key, meta[key]])),
  };
}

function isObservation(value) {
  return value?.meta?.source === "minecraft" || value?.meta?.source === "mock" ||
    (value?.self && value?.world && Array.isArray(value.other_online_player_names));
}



export function persistentValue(value, field = "", { observationKeys = true } = {}) {
  if (typeof value === "string") {
    if (value.startsWith("data:image/")) return "[Image omitted]";
    return value;
  }
  if (!value || typeof value !== "object") return value;
  if (value.kind === "observation_ref" || value.kind === "frame_ref") return value;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
    return { kind: "frame_ref", omitted: true, byte_length: value.byteLength };
  if (isObservation(value) || (observationKeys && field === "observation"))
    return observationReference(value);
  if ((value.mimeType || value.mime_type || "").startsWith("image/"))
    return { kind: "frame_ref", omitted: true };
  if (Array.isArray(value))
    return value.map(item => persistentValue(item, "", { observationKeys }));
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, persistentValue(item, key, { observationKeys })]));
}
