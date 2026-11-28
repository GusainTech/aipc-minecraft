import { Worker } from "node:worker_threads";
import { DEFAULT_CAMERA } from "./block-visibility.js";
import { entityOutsideCamera } from "./block-visibility-rays.js";
import { DEFAULT_MINECRAFT_VERSION } from "../../minecraft/minecraft-versions.js";
import { snapshotColumn } from "./chunk-snapshot.js";
const stableNumber = (value, places = 3) => Number.isFinite(value) ? +value.toFixed(places) : value;
const stablePoint = p => ({x:stableNumber(p.x),y:stableNumber(p.y),z:stableNumber(p.z)});



export class BlockVision {
  constructor({ version = DEFAULT_MINECRAFT_VERSION, gameVersion = version, camera = DEFAULT_CAMERA, onChange = () => {}, now = Date.now } = {}) {
    this.camera = camera; this.onChange = onChange; this.now = now; this.revision = 0; this.epoch = 0;
    this.latest = null; this.pending = null; this.next = null; this.closed = false;
    this.pendingRequest = null; this.confirmed = null;
    this.latestEntities = null;
    this.changeListeners = new Set();
    this.latestEntityKeys = new Map(); this.pendingEntityKeys = null;
    this.worker = new Worker(new URL("./block-visibility-worker.js", import.meta.url), { workerData: { version, gameVersion } });
    this.worker.unref();
    this.worker.on("message", result => {
      if (this.closed) return;
      const request = this.pendingRequest;
      const valid = request?.key === result.key && request.epoch === this.epoch;
      if (result.type === "entities") {
        if (!valid) return;
        this.latestEntities = result;
        this.latestEntityKeys = this.pendingEntityKeys || new Map();
        this.changed(); return;
      }
      this.pending = null;
      this.pendingRequest = null;
      if (valid) {
        this.latest = result;
        this.latestEntities = result;
        this.latestEntityKeys = this.pendingEntityKeys || new Map();
        if (result.scene) this.confirmed = {
          captured_at: request.captured_at, captured_ms: request.captured_ms,
          position: request.position, dimension: request.dimension,
          eye_position: request.view.origin, heading: { yaw: request.view.yaw, pitch: request.view.pitch },
          revision: request.revision, scene: result.scene,
        };
      }
      this.pendingEntityKeys = null;
      if (this.next) { const request = this.next; this.next = null; this.send(request); }
      this.changed();
    });
    this.worker.on("error", () => { this.latest = null; this.latestEntities = null; this.pending = null; this.pendingRequest = null; this.pendingEntityKeys = null;
      this.latestEntityKeys.clear(); this.failed = true; this.changed(); });
    this.worker.on("exit", () => {
      if (this.closed || this.failed) return;
      this.failed = true; this.latest = null; this.latestEntities = null;
      this.pending = null; this.pendingRequest = null; this.pendingEntityKeys = null;
      this.latestEntityKeys.clear(); this.changed();
    });
  }
  subscribe(listener) {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }
  changed() {
    this.onChange();
    for (const listener of [...this.changeListeners]) listener();
  }
  chunk(key, column) {
    if (this.closed || !column?.sections) return;
    const snapshot = snapshotColumn(column);
    this.worker.postMessage({ type: "chunk", key, column: snapshot.column }, snapshot.transfer);
    this.revision++;
  }
  unload(key) { if (!this.closed) { this.worker.postMessage({ type: "unload", key }); this.revision++; } }
  reset() {
    if (this.closed) return;
    this.worker.postMessage({ type: "reset" }); this.revision++; this.epoch++;
    this.latest = null; this.latestEntities = null; this.confirmed = null; this.next = null;
  }
  block(block) {
    if (!this.closed && block) {
      this.worker.postMessage({ type: "block", position: block.position, stateId: block.stateId });
      this.revision++;
    }
  }
  send(request) {
    this.pending = request.key;
    this.pendingRequest = request;
    this.pendingEntityKeys = new Map(request.entities.map(entity => [entity.entity_id, JSON.stringify(entity)]));
    this.worker.postMessage({ type: "observe", key: request.key, viewKey: request.viewKey, view: request.view, entities: request.entities });
  }
  lastConfirmedView() {
    if (this.closed || !this.confirmed) return null;
    const { captured_ms, revision, ...sample } = this.confirmed;
    return { ...sample, age_seconds: Math.max(0, +(Math.max(0, this.now() - captured_ms) / 1000).toFixed(2)),
      world_changed_since_capture: revision !== this.revision };
  }
  confirmCurrent(scene, view, observer) {
    const captured_ms = this.now();
    this.confirmed = { captured_ms, captured_at: new Date(captured_ms).toISOString(), revision: this.revision,
      position: observer.position ? stablePoint(observer.position) : null, dimension: observer.dimension ?? null,
      eye_position: view.origin, heading: { yaw: view.yaw, pitch: view.pitch }, scene };
  }
  sample(origin, eye, entities = [], observer = {}) {
    if (!origin || !Number.isFinite(eye.yaw) || !Number.isFinite(eye.pitch)) return null;


    const view = { origin:stablePoint(origin), yaw:stableNumber(eye.yaw,5), pitch:stableNumber(eye.pitch,5), camera: this.camera };
    entities = entities.map(entity => ({...entity,...(entity.position?{position:stablePoint(entity.position)}:{})}));
    const viewKey = JSON.stringify([this.revision, view]);
    const key = JSON.stringify([viewKey, entities]);
    if (this.closed || this.failed) return null;
    if (this.latest?.key === key) {
      this.next = null;
      if (this.latest.scene) {
        this.confirmCurrent(this.latest.scene, view, observer);
        return { ...this.latest.scene, entity_results: this.latest.entity_results };
      }
    }
    if (this.pending === key) this.next = null;
    else if (this.latest?.key !== key) {
      const captured_ms = this.now();
      const request = { key, viewKey, view, entities, epoch: this.epoch, revision: this.revision,
        captured_ms, captured_at: new Date(captured_ms).toISOString(),
        position: observer.position ? stablePoint(observer.position) : null, dimension: observer.dimension ?? null };
      if (this.pending) this.next = request;
      else this.send(request);
    }
    const scene = this.latest?.viewKey === viewKey ? this.latest.scene : null;
    if (scene) this.confirmCurrent(scene, view, observer);


    const current = new Map(entities.map(entity => [entity.entity_id, JSON.stringify(entity)]));
    const entity_results = this.latestEntities?.viewKey === viewKey ? this.latestEntities.entity_results?.filter(result =>
      this.latestEntityKeys.get(result.entity_id) === current.get(result.entity_id)) || [] : [];


    const confirmed = new Set(entity_results.map(result => result.entity_id));
    for (const entity of entities) if (!confirmed.has(entity.entity_id) && entityOutsideCamera(view,entity))
      entity_results.push({entity_id:entity.entity_id,visibility:"not_visible",reason:"outside_camera",samples:[]});
    return scene ? { ...scene, entity_results } : entity_results.length ? { blocks_pending: true, entity_results } : null;
  }
  async close() {
    if (this.closed) return;
    this.closed = true; this.latest = null; this.latestEntities = null; this.next = null;
    this.confirmed = null; this.pendingRequest = null;
    this.latestEntityKeys.clear(); this.pendingEntityKeys = null;
    this.changed();
    this.changeListeners.clear();
    await this.worker.terminate();
  }
}
