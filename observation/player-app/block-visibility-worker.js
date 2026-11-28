import { parentPort, workerData } from "node:worker_threads";
import { BlockModels, installedAssets } from "../../minecraft/player-app/minecraft-block-models.js";
import { sceneWorld } from "./block-visibility.js";
import { computeObservationVisibility, computeEntityVisibility, VisibilityCache } from "./block-visibility-rays.js";
import { expandColumnSnapshot } from "./chunk-snapshot.js";


const models = new BlockModels(workerData.version, installedAssets(workerData.gameVersion || workerData.version)), columns = new Map();
const cache = new VisibilityCache();
parentPort.on("message", message => {
  if (message.type === "chunk") { columns.set(message.key, expandColumnSnapshot(message.column)); cache.column(message.key); }
  else if (message.type === "unload") { columns.delete(message.key); cache.column(message.key); }
  else if (message.type === "reset") { columns.clear(); cache.clear(); }
  else if (message.type === "block") {
    const { x, y, z } = message.position, column = columns.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`);
    if (!column || y < column.minY || y >= column.minY + column.worldHeight) return;
    const index = (y - column.minY) >> 4;
    const cell = ((y - column.minY) & 15) * 256 + (z & 15) * 16 + (x & 15);
    if ((column.sections[index]?.[cell] || 0) === message.stateId) return;
    column.sections[index] ||= new Uint32Array(4096);
    column.sections[index][cell] = message.stateId;
    cache.block(message.position);
  } else if (message.type === "observe") {
    try {
      const { origin } = message.view;
      const hasOrigin = columns.has(`${Math.floor(origin.x / 16)},${Math.floor(origin.z / 16)}`);
      const world = sceneWorld(columns);
      const eyeState = world.stateAt(Math.floor(origin.x), Math.floor(origin.y), Math.floor(origin.z));
      const insideOpaque = eyeState !== null && models.state(eyeState).opaqueCube;
      const entity_results = hasOrigin && !insideOpaque
        ? computeEntityVisibility(world, models, message.view, message.entities || [], cache) : null;
      parentPort.postMessage({ type: "entities", key: message.key, viewKey: message.viewKey, entity_results });
      const scene = hasOrigin && !insideOpaque ? computeObservationVisibility(world, models, message.view, { cache }) : null;
      parentPort.postMessage({ key: message.key, viewKey: message.viewKey, scene,
        entity_results });
    } catch (error) { parentPort.postMessage({ key: message.key, error: error.message }); }
  }
});
