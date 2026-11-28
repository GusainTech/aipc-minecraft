import { compassDirection } from "./entity-observation.js";
import { dimensionName } from "../portal-dimensions.js";
import { PLAYER_TRAVEL_POLICY, PORTAL_POLICY } from "../../action/gameplay-policy.js";






























export class PlayerLocator {
  constructor(now = Date.now) {
    this.now = now; this.waypoints = new Map(); this.hosted = new Map(); this.seen = new Map(); this.selfMovedAt = -Infinity;
  }


  receive(packet, receiver) {
    const waypoint = packet?.waypoint, id = waypoint?.uuid ?? waypoint?.id;
    if (typeof id !== "string") return false;
    if (packet.operation === "untrack") return this.waypoints.delete(id);
    if (!["track", "update"].includes(packet.operation)) return false;
    const data = waypoint.data;
    let entry = null;
    if (waypoint.type === "vec3i" && [data?.x, data?.y, data?.z].every(Number.isInteger))
      entry = { kind: "block", position: { x: data.x, y: data.y, z: data.z } };
    else if (waypoint.type === "chunk" && [data?.chunkX, data?.chunkZ].every(Number.isInteger))
      entry = { kind: "chunk", chunk: { x: data.chunkX, z: data.chunkZ } };
    else if (waypoint.type === "azimuth" && Number.isFinite(data) && Number.isFinite(receiver?.x) && Number.isFinite(receiver?.z))
      entry = { kind: "direction", azimuth: data, origin: { x: receiver.x, z: receiver.z } };

    if (!entry) { this.waypoints.delete(id); return true; }
    this.waypoints.set(id, { ...entry, received_at: this.now() });
    return true;
  }
  get(id) { return typeof id === "string" ? this.waypoints.get(id) ?? null : null; }



  receiveHost(report) {
    const at = Number.isFinite(report?.at) ? report.at : this.now(), next = new Map();
    for (const player of Array.isArray(report?.players) ? report.players : []) {
      if (typeof player?.uuid !== "string" || ![player.x, player.y, player.z].every(Number.isFinite)) continue;
      next.set(player.uuid.toLowerCase(), { position: { x: player.x, y: player.y, z: player.z }, dimension: dimensionName(player.dimension), at });
    }
    this.hosted = next;
    return next.size;
  }
  host(id) {
    const entry = typeof id === "string" ? this.hosted.get(id.toLowerCase()) : null;
    return entry && this.now() - entry.at <= PLAYER_TRAVEL_POLICY.host_position_stale_ms ? entry : null;
  }

  sawLeave(id, position, dimension) {
    if (typeof id !== "string" || ![position?.x, position?.y, position?.z].every(Number.isFinite)) return false;

    if (this.now() - this.selfMovedAt <= PORTAL_POLICY.self_move_window_ms) return false;
    this.seen.set(id, { position: { x: position.x, y: position.y, z: position.z }, dimension: dimensionName(dimension), at: this.now() });
    return true;
  }
  lastSeen(id) { return typeof id === "string" ? this.seen.get(id) ?? null : null; }
  forgetSeen(id) { this.seen.delete(id); }

  selfMoved() { this.selfMovedAt = this.now(); this.seen.clear(); }
  forget(id) { this.waypoints.delete(id); this.seen.delete(id); if (typeof id === "string") this.hosted.delete(id.toLowerCase()); }

  clear() { this.waypoints.clear(); }
}




export const azimuthDirection = azimuth => ({ x: -Math.sin(azimuth), z: Math.cos(azimuth) });

export function playerNamed(bot, requested) {
  if (typeof requested !== "string" || !requested) return null;
  const names = Object.keys(bot?.players || {});
  return names.find(name => name === requested) ?? names.find(name => name.toLowerCase() === requested.toLowerCase()) ?? null;
}




export function locatePlayer(bot, name, locator = bot?.companionLocator) {
  const self = bot?.entity?.position, player = bot?.players?.[name];
  if (!self || !player || name === bot.username) return { known_by: "unknown" };
  const entity = player.entity, flat = point => Math.hypot(point.x - self.x, point.z - self.z);
  if (entity?.position && entity.isValid !== false && entity !== bot.entity) {
    const p = entity.position;
    return { known_by: "tracked", entity, point: { x: p.x, y: p.y, z: p.z }, precision_blocks: 0, horizontal_distance: flat(p) };
  }
  const here = dimensionName(bot.game?.dimension), hosted = locator?.host?.(player.uuid);
  if (hosted) {
    const point = { ...hosted.position };
    if (hosted.dimension && here && hosted.dimension !== here)
      return { known_by: "host_game", other_dimension: hosted.dimension, position_there: point, horizontal_distance: null, received_at: hosted.at };
    return { known_by: "host_game", point, precision_blocks: 0, horizontal_distance: flat(point), received_at: hosted.at };
  }
  const waypoint = locator?.get(player.uuid);
  if (waypoint?.kind === "block") {
    const point = { x: waypoint.position.x + .5, y: waypoint.position.y, z: waypoint.position.z + .5 };
    return { known_by: "locator_bar_block", point, precision_blocks: 1, horizontal_distance: flat(point), received_at: waypoint.received_at };
  }
  if (waypoint?.kind === "chunk") {
    const point = { x: waypoint.chunk.x * 16 + 8, y: null, z: waypoint.chunk.z * 16 + 8 };
    return { known_by: "locator_bar_chunk", point, precision_blocks: 8, horizontal_distance: flat(point), received_at: waypoint.received_at };
  }
  if (waypoint?.kind === "direction")
    return { known_by: "locator_bar_direction", direction: azimuthDirection(waypoint.azimuth), origin: waypoint.origin, horizontal_distance: null, received_at: waypoint.received_at };
  const seen = locator?.lastSeen?.(player.uuid);
  if (seen && (!seen.dimension || !here || seen.dimension === here))
    return { known_by: "last_seen", point: { ...seen.position }, horizontal_distance: flat(seen.position), seen_at: seen.at,
      seconds_ago: Math.max(0, Math.round((locator.now() - seen.at) / 1000)) };
  return { known_by: "unknown" };
}



export const playerIsHere = where => !!where && !["unknown", "last_seen"].includes(where.known_by) && !where.other_dimension;



export function playerLocationView(where, self) {
  if (!where || where.known_by === "unknown") return { known_by: "unknown" };
  const tenth = value => Math.round(value * 10) / 10, feet = point => ({ x: tenth(point.x), y: tenth(point.y), z: tenth(point.z) });
  if (where.other_dimension) return { known_by: where.known_by, dimension: where.other_dimension, feet_position_there: feet(where.position_there) };
  if (where.known_by === "locator_bar_direction")
    return { known_by: where.known_by, direction_from_you: compassDirection(where.direction.x, where.direction.z), horizontal_distance: null };
  const view = { known_by: where.known_by,
    direction_from_you: self ? compassDirection(where.point.x - self.x, where.point.z - self.z) : null,
    horizontal_distance: tenth(where.horizontal_distance) };
  if (where.known_by === "tracked" || where.known_by === "host_game") view.feet_position = feet(where.point);
  else if (where.known_by === "locator_bar_block") view.feet_position = { x: where.point.x, y: where.point.y, z: where.point.z };
  else if (where.known_by === "last_seen") { view.last_seen_position = feet(where.point); view.seconds_ago = where.seconds_ago; }
  else view.area_center = { x: where.point.x, z: where.point.z };
  if (where.precision_blocks) view.precision_blocks = where.precision_blocks;
  return view;
}
