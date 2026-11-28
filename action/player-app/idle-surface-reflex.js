

const movementControls = new Set(["forward", "back", "left", "right", "jump", "sprint", "sneak"]);

export class IdleSurfaceReflex {
  constructor({ isAlive, isBusy, onChange = () => {} }) {
    Object.assign(this, { isAlive, isBusy, onChange });
    this.enabled = false; this.allowed = false; this.active = false;
    this.permissionReason = "not_configured"; this.reason = "disabled";
    this.bot = null; this.unbind = null; this.writing = false; this.overridden = false;
    this.lastPublished = JSON.stringify(this.snapshot());
  }
  snapshot() {
    return { name: "idle_surface", enabled: this.enabled, allowed: this.allowed,
      active: this.active, reason: this.reason, permission_reason: this.permissionReason };
  }
  publish(reason) {
    this.reason = reason;
    const state = this.snapshot(), signature = JSON.stringify(state);
    if (signature === this.lastPublished) return;
    this.lastPublished = signature; this.onChange(state);
  }
  configure({ idle_surface }) {
    if (typeof idle_surface !== "boolean") throw new TypeError("idle_surface must be a boolean.");
    this.enabled = idle_surface;
    this.evaluate();
    return this.snapshot();
  }
  permit({ allowed, reason }) {
    if (typeof allowed !== "boolean") throw new TypeError("Reflex permission must be a boolean.");
    if (allowed !== this.allowed) this.overridden = false;
    this.allowed = allowed; this.permissionReason = reason || (allowed ? "idle" : "not_allowed");
    this.evaluate();
    return this.snapshot();
  }
  controls() {
    if (typeof this.bot?.getControlState === "function")
      return Object.fromEntries([...movementControls].map(name => [name, this.bot.getControlState(name)]));
    return this.bot?.controlState || null;
  }
  release() {
    if (!this.active) return;


    this.active = false;
    try {
      if (this.controls()?.jump === true) {
        this.writing = true; this.bot.setControlState("jump", false);
      }
    } finally { this.writing = false; }
  }
  installControlWatch() {
    const bot = this.bot;
    if (!bot || this.wrapped || typeof bot.setControlState !== "function") return;
    const original = bot.setControlState, reflex = this;
    this.originalControl = original;
    this.wrapped = function (control, value) {
      const result = original.call(this, control, value);
      if (reflex.bot !== bot || reflex.writing || !movementControls.has(control)) return result;
      if (control === "jump") {

        reflex.active = false;
        if (reflex.enabled && reflex.allowed) reflex.overridden = true;
      } else if (value === true && reflex.enabled && reflex.allowed) {
        reflex.overridden = true; reflex.release();
      } else return result;
      reflex.evaluate();
      return result;
    };
    bot.setControlState = this.wrapped;
  }
  evaluate(fromPhysics = false) {
    try {
      this.installControlWatch();
      const bot = this.bot;
      let reason;
      if (!this.enabled) reason = "disabled";
      else if (!bot) reason = "disconnected";
      else if (!this.allowed) reason = "not_allowed";
      else if (!this.isAlive() || bot.health === 0) reason = "not_alive";
      else if (this.isBusy() !== false) reason = "action_in_progress";
      else if (bot.entity?.isInWater !== true) reason = "not_in_water";
      const controls = this.controls();
      if (!reason && (!controls || typeof controls.jump !== "boolean" || typeof bot.setControlState !== "function")) reason = "control_unavailable";
      if (!reason && (this.overridden || Object.entries(controls).some(([name, value]) =>
        movementControls.has(name) && value === true && !(name === "jump" && this.active)))) reason = "control_owned_elsewhere";
      if (reason) { this.release(); this.publish(reason); return; }
      if (!this.active && !fromPhysics) { this.publish("waiting_for_physics_tick"); return; }
      if (!this.active) {
        this.writing = true;
        try { bot.setControlState("jump", true); this.active = true; }
        finally { this.writing = false; }
      }
      this.publish("floating");
    } catch {

      this.active = false; this.writing = false; this.publish("control_unavailable");
    }
  }
  attach(bot) {
    this.detach(); this.bot = bot; this.allowed = false; this.overridden = false;
    let dimension = bot.game?.dimension;
    const physics = () => { gameChanged(); this.evaluate(true); };
    const gameChanged = () => {
      const current = bot.game?.dimension;
      if (dimension !== undefined && current !== dimension) {
        this.allowed = false; this.permissionReason = "dimension_changed";
        this.release(); this.publish("dimension_changed");
      }
      dimension = current;
    };
    const died = () => {
      this.allowed = false; this.permissionReason = "not_alive";
      this.release(); this.publish("not_alive");
    };
    const ended = () => this.detach();
    const spawned = () => { gameChanged(); this.evaluate(); };
    bot.on("physicsTick", physics); bot.on("game", gameChanged); bot.on("spawn", spawned);
    bot.on("death", died); bot.on("end", ended); bot.on("kicked", ended);
    this.unbind = () => {
      bot.off("physicsTick", physics); bot.off("game", gameChanged); bot.off("spawn", spawned);
      bot.off("death", died); bot.off("end", ended); bot.off("kicked", ended);
    };
    this.installControlWatch(); this.evaluate();
  }
  detach() {
    const bot = this.bot;
    try { this.release(); } catch { this.active = false; }
    this.unbind?.(); this.unbind = null;
    if (bot && this.wrapped && bot.setControlState === this.wrapped) bot.setControlState = this.originalControl;
    this.wrapped = null; this.originalControl = null;
    this.bot = null; this.allowed = false; this.overridden = false;
    this.permissionReason = "disconnected";
    this.publish(this.enabled ? "disconnected" : "disabled");
  }
}
