import pathfinderPackage from "mineflayer-pathfinder";
import { nearbyHostiles, combatSeparation, combatThreatKind, threatAwareness, THREAT_SENSING_POLICY } from "../../observation/threat-monitor.js";
import { FLEE_POLICY } from "../gameplay-policy.js";

const { goals } = pathfinderPackage;


export const FLEE_ROUTE = FLEE_POLICY;











export class FleeGoal extends goals.Goal {
  constructor(threats, refresh = FLEE_POLICY.refresh_blocks) {
    super();
    this.threats = threats; this.refresh = refresh;
    this.points = this.read();
  }
  read() { return this.threats().map(({ key, position, range }) => ({ key, position: position.clone(), range })); }
  distance(node, point) { return Math.hypot(node.x + 0.5 - point.x, node.y - point.y, node.z + 0.5 - point.z); }
  heuristic(node) { return Math.max(0, ...this.points.map(p => p.range - this.distance(node, p.position))); }
  isEnd(node) { return this.points.every(p => this.distance(node, p.position) >= p.range); }
  hasChanged() {
    const now = this.read();
    const changed = now.length !== this.points.length || now.some((p, i) => p.key !== this.points[i].key
      || p.range !== this.points[i].range || p.position.distanceTo(this.points[i].position) >= this.refresh);
    if (changed) this.points = now;
    return changed;
  }
  isValid() { return true; }
}

export function fleeStepCost(block, threats) {
  if (!block?.position) return 0;
  const p = block.position.offset(0.5, 0, 0.5);
  const cost = threats.reduce((sum, e) => sum + Math.max(0, 4 - p.distanceTo(e.position)) ** 2 * 5, 0);



  return 12 * cost / (12 + cost);
}

const xyz = p => p ? { x: p.x, y: p.y, z: p.z } : null;










export async function runFlee(ctx, args, { resolve, locate, goto, isRouteProblem, fail, deadline }) {
  const bot = ctx.bot, began = Date.now(), from = bot.entity.position.clone(), healthBefore = bot.health ?? null;
  const primary = args.target.entity_id != null ? resolve(args.target) : null;
  const required = args.distance ?? (primary ? combatSeparation(primary) : null);
  if (required == null) throw fail("I need a distance to know how far to move away from that spot.", { reason: "distance_required" });
  let last = locate(args.target).clone();
  const tracked = () => !primary || (bot.entities?.[primary.id] === primary && primary.isValid !== false && !!primary.position);
  const here = () => { if (primary && tracked()) last = primary.position.clone(); return last; };
  ctx.policy?.({ policy_id: "action.flee", thresholds: { ...FLEE_POLICY, separation: THREAT_SENSING_POLICY.separation },
    reason: args.distance == null ? "separation_for_mob_kind" : "requested_distance",
    condition: { target_name: primary?.name ?? null, target_kind: primary ? combatThreatKind(primary) : "point" },
    before: { requested_distance: args.distance ?? null }, after: { required_distance: required, planned_distance: required + FLEE_POLICY.plan_margin_blocks } });



  const known = new Map(), dead = new WeakSet();
  let received = 0;
  const remember = (entity, evidence) => {
    if (!entity || entity === primary || entity === bot.entity || !entity.position || entity.isValid === false || dead.has(entity)) return;
    const previous = known.get(entity.id), same = previous?.entity === entity;
    known.set(entity.id, { entity, uuid: entity.uuid, evidence: evidence === "damage_event" || !same ? evidence : previous.evidence,
      last_damage_at: evidence === "damage_event" ? Date.now() : same ? previous.last_damage_at : null });
    if (known.size > FLEE_POLICY.max_other_threats) {
      const nearest = [...known.values()].sort((a, b) => a.entity.position.distanceTo(bot.entity.position) - b.entity.position.distanceTo(bot.entity.position))
        .slice(0, FLEE_POLICY.max_other_threats);
      known.clear(); for (const value of nearest) known.set(value.entity.id, value);
    }
  };
  const onDeath = entity => { dead.add(entity); if (known.get(entity.id)?.entity === entity) known.delete(entity.id); };
  const onDamage = packet => {
    if (packet.entityId !== bot.entity.id) return;
    received++;
    if (packet.sourceCauseId > 0) remember(bot.entities?.[packet.sourceCauseId - 1], "damage_event");
  };


  const identify = () => {
    for (const [id, value] of known) {
      if (bot.entities?.[id] !== value.entity || value.entity.isValid === false || dead.has(value.entity)
        || value.uuid && value.entity.uuid !== value.uuid) known.delete(id);
    }
    const immediate = threatAwareness(bot).filter(value => value.immediate).map(value => bot.entities?.[value.entity_id]).filter(Boolean);
    for (const entity of [...nearbyHostiles(bot, FLEE_POLICY.identify_radius_blocks), ...immediate]) remember(entity, "nearby_threat");
  };
  const threats = () => [
    { key: "target", entity: primary, position: here(), required, evidence: "selected_target", last_damage_at: null },
    ...[...known.values()].map(value => ({ key: value.entity.id, entity: value.entity, position: value.entity.position,
      required: combatSeparation(value.entity), evidence: value.evidence, last_damage_at: value.last_damage_at })),
  ];
  const away = threat => bot.entity.position.distanceTo(threat.position);
  const clear = () => threats().every(threat => away(threat) >= threat.required);
  const margin = () => Math.min(...threats().map(threat => away(threat) - threat.required));


  let reported = "";
  const report = () => {
    const key = [...known.keys()].sort((a, b) => a - b).join(",");
    if (key === reported) return;
    reported = key;
    const list = threats().filter(threat => threat.entity);
    ctx.emit({ kind: "flee_threats", phase: "fleeing", progress: { avoiding_targets: list.map(t => ({ entity_id: t.entity.id, uuid: t.entity.uuid || null, name: t.entity.name })) },
      avoiding_entity_ids: list.map(t => t.entity.id), avoidance_evidence: list.map(t => ({ entity_id: t.entity.id, source: t.evidence })) });
  };
  bot.on?.("entityDead", onDeath); bot._client?.on?.("damage_event", onDamage);
  const stopRoute = () => { try { bot.pathfinder?.setGoal(null); } catch { /* the route reports the stop */ } };
  let reason = null, routes = 0, problem = null;
  try {
    while (!reason) {
      identify(); report();
      reason = bot.health <= 0 ? "not_alive" : !tracked() ? "target_lost" : clear() ? "distance_reached" : Date.now() >= deadline ? "time_limit"
        : routes >= FLEE_POLICY.route_attempts ? "route_attempts_exhausted" : null;
      if (reason) break;
      routes++;
      const before = margin();
      const goal = new FleeGoal(() => threats().map(t => ({ key: t.key, position: t.position, range: t.required + FLEE_POLICY.plan_margin_blocks })));
      let stopped = null;


      const resumed = next => { if (stopped && next === goal) setImmediate(stopRoute); };
      bot.on?.("goal_updated", resumed);
      const watch = setInterval(() => {
        if (stopped) return;
        try { identify(); report(); } catch { /* the next loop reports */ }
        stopped = bot.health <= 0 ? "not_alive" : !tracked() ? "target_lost" : Date.now() >= deadline ? "time_limit" : null;
        if (stopped) stopRoute();
      }, 100);
      watch.unref?.();
      try {

        const maxDrop = Number.isFinite(bot.health) && bot.health <= FLEE_POLICY.careful_health_hp ? FLEE_POLICY.careful_max_drop_blocks : FLEE_POLICY.max_drop_blocks;
        if (maxDrop !== FLEE_POLICY.max_drop_blocks) ctx.policy?.({ policy_id: "action.flee", thresholds: FLEE_POLICY, reason: "careful_drop_when_hurt",
          condition: { health: bot.health }, after: { max_drop: maxDrop } });
        await goto(ctx, goal, { dig: "none", max_drop: maxDrop, liquid_cost: FLEE_POLICY.liquid_cost,
          step_cost: block => fleeStepCost(block, goal.points) });
      } catch (error) {
        if (!isRouteProblem(error)) throw error;
        if (stopped) reason = stopped;

        else if (!clear() && margin() < before + FLEE_POLICY.progress_blocks) {
          problem = error;
          reason = error.details?.door ? "door_blocked" : error.details?.diagnostics?.name === "Stalled" ? "stalled" : "no_route";
        }
      } finally { clearInterval(watch); bot.removeListener?.("goal_updated", resumed); }
    }
  } finally { bot.removeListener?.("entityDead", onDeath); bot._client?.removeListener?.("damage_event", onDamage); }

  const position = bot.entity.position, moved = from.distanceTo(position) > 0.2, list = threats();
  const separation = away(list[0]), awayText = `${separation.toFixed(1)} blocks`, what = primary ? "it" : "that spot";
  const short = separation < required ? `, short of the ${required} I needed` : "";
  const exposed = list.slice(1).filter(t => away(t) < t.required).sort((a, b) => away(a) - away(b))[0];
  const message = {
    distance_reached: `I moved far enough away: I'm ${awayText} from ${what} now.${list.length > 1 ? " I also kept clear of the other threats I noticed." : ""}`,
    time_limit: moved ? `I moved away, but my time ran out ${awayText} from ${what}${short}.` : `My time ran out before I could move away. I'm ${awayText} from ${what}.`,
    route_attempts_exhausted: primary ? `It kept closing in while I moved away. I'm ${awayText} from it${short}.`
      : `My routes kept ending before I was far enough. I'm ${awayText} from that spot${short}.`,
    no_route: `I couldn't find a walking route any farther from ${what}. I'm ${awayText} away${short}.`,
    stalled: `I got stuck while moving away and stopped. I'm ${awayText} from ${what}${short}.`,
    door_blocked: `I couldn't get through a closed door on my way out. I'm ${awayText} from ${what}${short}.`,
    target_lost: `I lost track of it while moving away, so I can't confirm the distance. I'm ${awayText} from where I last saw it.`,
    not_alive: "I died while moving away.",
  }[reason] + (exposed && reason !== "distance_reached" ? ` A ${exposed.entity.name} I was also avoiding is still ${away(exposed).toFixed(1)} blocks away.` : "");
  const details = { reason, distance: separation, requested_distance: args.distance ?? null, required_distance: required,
    distance_source: args.distance == null ? "separation_for_mob_kind" : "requested", planned_distance: required + FLEE_POLICY.plan_margin_blocks,
    position: xyz(position), started_at: xyz(from), moved, routes, elapsed_ms: Date.now() - began,
    threat_position: xyz(last), threat_tracked: tracked(), received_damage_events: received,
    health_before: healthBefore, health_after: bot.health ?? null,
    escape_assessment: { status: clear() ? "distance_gained" : "still_exposed", pursuit_status: "not_verified",
      threats: list.filter(t => t.entity).map(t => ({ entity_id: t.entity.id, uuid: t.entity.uuid || null, name: t.entity.name,
        position: xyz(t.position), distance: +away(t).toFixed(2), required_separation: t.required,
        evidence: t.evidence, last_damage_at: t.last_damage_at })) },
    ...(problem ? { route: { message: problem.message, ...problem.details } } : {}) };
  ctx.policy?.({ policy_id: "action.flee", thresholds: { ...FLEE_POLICY, separation: THREAT_SENSING_POLICY.separation }, reason: `ended_${reason}`,
    condition: { routes, other_threats: list.length - 1 }, before: { required_distance: required },
    after: { distance: +separation.toFixed(2), escape_status: details.escape_assessment.status, moved } });
  return { status: reason === "distance_reached" ? "completed" : moved ? "partial" : "failed", message, details };
}
