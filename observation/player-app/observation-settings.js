const option = (key, label, group, help = "", supported = true) => ({ key, label, group, help, supported });
export const OBSERVATION_OPTIONS = Object.freeze([
  option("body", "Body state", "Game state"),
  option("location", "Companion location", "Game state"),
  option("inventory", "Inventory", "Game state"),
  option("equipment", "Equipment", "Game state"),
  option("environment", "Environment and game time", "Game state"),
  option("blocks", "Visible and targeted blocks", "Game state"),
  option("surroundings", "Nearby doors, beds, workstations and water", "Game state", "Read from the loaded world within 15 blocks in every direction, whatever the camera faces, with whether a door is open or a bed taken, and whether the companion is inside a closed-off space."),
  option("roster", "Online roster and player visibility", "Entities"),
  option("player_locations", "Where online players are", "Entities", "Direction and horizontal distance to each online player: exact while their body is within tracking range or the game that hosts the world reports them, otherwise approximate from the locator bar (their block, their chunk, or a direction only) or only where their body was last seen, and the portal a player went through. Shown with the roster."),
  option("players", "Visible players", "Entities"),
  option("mobs", "Visible mobs", "Entities"),
  option("animals", "Visible animals", "Entities"),
  option("dropped_items", "Visible dropped items", "Entities", "Visible item stacks with their registry name, count and exact entity identity. Unknown contents stay unconfirmed."),
  option("vehicles", "Visible boats and minecarts", "Entities", "Boats, rafts and minecarts in view, with who rides them; the first rider of a boat steers it."),
  option("movement", "Movement directions", "Entities"),
  option("nearby_enemies", "Enemies near visible players", "Entities", "Observed nearby hostile species; proximity does not establish an attack."),
  option("nearby_threats", "Nearby threats, including obscured mobs", "Entities", "Local hostile awareness beyond the camera view. Does not establish aggression. Automatic defense is configured separately in play policy."),
  option("mining", "Mining", "Recent activities", "Observed time and block types in the last 60 seconds."),
  option("moving", "Movement and travel", "Recent activities"),
  option("combat", "Combat", "Recent activities", "Confirmed damage relationships, not arm swings."),
  option("item_use", "Eating, drinking, bows and shields", "Recent activities"),
  option("fishing", "Fishing", "Recent activities"),
  option("collecting", "Item pickup", "Recent activities"),
  option("equipment_change", "Equipment changes", "Recent activities"),
  option("sleeping", "Sleeping", "Recent activities"),
  option("idle", "Remaining without observed work", "Recent activities", "Observed inactivity, not proof of resting or intent."),
  option("building", "Building · inferred", "Recent activities", "Visible block changes; all received players within 6 blocks are possible actors."),
  option("farming", "Farming · inferred", "Recent activities", "Visible farmland, planting or harvest changes; nearby players are possible actors."),
  option("dropping", "Dropping items · inferred", "Recent activities", "Visible item appearances; all received players within 3 blocks are possible actors."),
  option("damage", "Damage and attacker", "Recent events"),
  option("deaths", "Other player death notices", "Recent events"),
  option("advancements", "Public advancement notices", "Recent events"),
  option("sleep_notifications", "Sleep counts and night skipping", "Recent events"),
  option("teleports", "Being teleported", "Recent events", "When the server moves the companion many blocks at once: a command, an ender pearl or a change of dimension. A respawn after death is reported as the respawn instead."),
]);
export const DEFAULT_OBSERVATION_SETTINGS = Object.freeze(Object.fromEntries(
  OBSERVATION_OPTIONS.map(({ key, supported }) => [key, supported])));

export function observationSettings(value = {}, { strict = false, base = DEFAULT_OBSERVATION_SETTINGS } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Observation settings must be an object.");
  const result = { ...base };
  for (const [key, enabled] of Object.entries(value)) {
    const spec = OBSERVATION_OPTIONS.find(option => option.key === key);
    if (!spec || typeof enabled !== "boolean") {
      if (strict) throw new Error(`Invalid observation option: ${key}.`);
      continue;
    }
    if (strict && enabled && !spec.supported) throw new Error(`${spec.label} cannot currently be attributed to a player.`);
    result[key] = spec.supported && enabled;
  }
  return result;
}

const ENTITY_OPTION = Object.freeze({ player: "players", mob: "mobs", animal: "animals", item: "dropped_items", vehicle: "vehicles" });
export function eventOption(event) {
  return ({ damage: "damage", player_death: "deaths", advancement: "advancements",
    sleep_status: "sleep_notifications", night_skipping: "sleep_notifications", teleport: "teleports",

    player_used_portal: "player_locations" })[event.type];
}
export function activityOption(action) {
  return ["eating", "drinking", "using_bow", "blocking", "using_item"].includes(action) ? "item_use" :
    action === "riding" ? "moving" : action;
}


export function filterObservation(value) {
  if (!value) return value;
  if (!value.observation_settings && !value.event_receipts && !value.activity_diagnostics && !value.model_preview) return value;
  const { observation_settings, event_receipts, activity_diagnostics, model_preview, ...result } = value;
  const enabled = observationSettings(observation_settings || {});
  if (result.self) {
    result.self = { ...result.self };
    if (!enabled.body) for (const key of ["is_alive", "last_death", "last_respawn", "health_points", "hunger_bar", "hunger_warning",
      "oxygen_bar", "status_effects", "game_mode", "motion", "view"]) delete result.self[key];
    if (!enabled.location) { delete result.self.position; delete result.self.riding; }
    if (!enabled.inventory) delete result.self.inventory;
    if (!enabled.equipment) delete result.self.equipment;
  }
  if (!enabled.environment) delete result.world;
  if (!enabled.blocks) { delete result.visible_blocks; delete result.block_view; delete result.last_confirmed_view; }
  else if (result.last_confirmed_view && (!enabled.location || !enabled.environment || !enabled.body)) {
    result.last_confirmed_view = { ...result.last_confirmed_view };
    if (!enabled.location) { delete result.last_confirmed_view.position; delete result.last_confirmed_view.eye_position; }
    if (!enabled.environment) delete result.last_confirmed_view.dimension;
    if (!enabled.body) delete result.last_confirmed_view.heading;
  }
  if (!enabled.surroundings) { delete result.nearby_objects; delete result.shelter; }
  if (!enabled.roster) { delete result.other_online_player_names; delete result.player_visibility; }
  else if (!enabled.player_locations && Array.isArray(result.player_visibility))
    result.player_visibility = result.player_visibility.map(({ location, last_portal, ...player }) => player);
  if (!enabled.nearby_threats) { delete result.nearby_threats; delete result.threat_awareness; delete result.dimension_hazards; }
  if (Array.isArray(result.visible_entities)) result.visible_entities = result.visible_entities
    .filter(entity => enabled[ENTITY_OPTION[entity.kind]])
    .map(entity => {
      const copy = { ...entity };
      if (!enabled.movement) for (const key of ["movement", "motion", "feet_position", "direction_from_you"]) delete copy[key];
      if (!enabled.nearby_enemies) delete copy.nearby_enemies;
      return copy;
    });
  if (result.entity_view?.unconfirmed_counts) {
    const counts = Object.fromEntries(Object.entries(result.entity_view.unconfirmed_counts).filter(([kind]) =>
      enabled[ENTITY_OPTION[kind]]));
    result.entity_view = { ...result.entity_view };
    if (Object.keys(counts).length) result.entity_view.unconfirmed_counts = counts;
    else delete result.entity_view.unconfirmed_counts;
  }
  if (![enabled.players, enabled.mobs, enabled.animals, enabled.dropped_items, enabled.vehicles].some(Boolean)) {
    delete result.visible_entities; delete result.entity_view;
  }
  if (Array.isArray(result.recent_activities)) result.recent_activities = result.recent_activities
    .filter(activity => enabled[activityOption(activity.action)]);
  if (Array.isArray(result.recent_events)) result.recent_events = result.recent_events
    .filter((event, index) => enabled[eventOption(event)] && !event_receipts?.[index]?.read);
  if (!OBSERVATION_OPTIONS.some(option => option.group === "Recent activities" && enabled[option.key])) delete result.recent_activities;
  if (!OBSERVATION_OPTIONS.some(option => option.group === "Recent events" && enabled[option.key])) delete result.recent_events;
  return result;
}
