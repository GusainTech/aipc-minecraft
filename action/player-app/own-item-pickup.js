




import { OWN_ITEM_POLICY } from "../gameplay-policy.js";

export const OWN_ITEM_PICKUP_ORIGIN = "own_item_pickup";
const MOVES = new Set(["move", "move_xz", "follow"]);
const point = value => value && [value.x, value.y, value.z].every(Number.isFinite) ? value : null;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const horizontal = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const center = item => ({ x: item.position.x + 0.5, y: item.position.y, z: item.position.z + 0.5 });
const sameCell = (a, b) => [a?.x, a?.y, a?.z].every(Number.isFinite) && ["x", "y", "z"].every(key => Math.floor(a[key]) === b[key]);




export function movementDestination(action, observation) {
  const args = action?.args || {};
  const entity = id => (observation?.visible_entities || []).find(value => value?.entity_id === id)?.feet_position;
  if (action?.name === "move") return args.target?.entity_id != null
    ? point(entity(args.target.entity_id)) && { point: entity(args.target.entity_id) } : point(args.target?.position) && { point: args.target.position };
  if (action?.name === "move_xz") return Number.isFinite(args.x) && Number.isFinite(args.z) ? { point: { x: args.x, y: 0, z: args.z }, flat: true } : null;
  if (action?.name !== "follow") return null;
  if (args.target?.entity_id != null) return point(entity(args.target.entity_id)) && { point: entity(args.target.entity_id) };
  const wanted = String(args.player || "").toLowerCase();
  const seen = (observation?.visible_entities || []).find(value => value?.kind === "player" && value.name?.toLowerCase() === wanted);
  if (point(seen?.feet_position)) return { point: seen.feet_position };
  const located = (observation?.player_visibility || []).find(value => value?.name?.toLowerCase() === wanted)?.location;
  if (point(located?.feet_position)) return { point: located.feet_position };
  return located?.known_by === "locator_bar_direction" ? { far: true } : null;
}




export function pickupsBeforeLeaving({ action, items, observation, queued = [], failures = new Map(), now = Date.now(), policy = OWN_ITEM_POLICY }) {
  if (!MOVES.has(action?.name) || action.origin) return [];
  const here = point(observation?.self?.position), dimension = observation?.world?.dimension;
  if (!here || !dimension || observation.self?.is_alive === false) return [];
  const destination = movementDestination(action, observation);
  if (!destination) return [];
  const named = item => queued.some(value => [value?.args?.station, value?.args?.target?.position, value?.args?.center].some(cell => sameCell(cell, item.position)));
  return items.filter(item => item.temporary && item.state === "standing" && item.dimension === dimension
    && distance(here, center(item)) <= policy.fetch_blocks
    && (destination.far || (destination.flat ? horizontal : distance)(destination.point, center(item)) > policy.leave_blocks)
    && !(now - (failures.get(`${item.dimension}:${item.position.x},${item.position.y},${item.position.z}`) ?? -Infinity) < policy.pickup_retry_ms)
    && !named(item))
    .sort((a, b) => distance(here, center(a)) - distance(here, center(b)));
}
