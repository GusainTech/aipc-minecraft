

export const ENVIRONMENT_POLICY = Object.freeze({
  health_band_upper_hp: Object.freeze([0, 5, 10]),
  critical_health_hp: 5,
  oxygen_capacity: 20,
  oxygen_band_upper_points: Object.freeze([0, 5, 10]),
  ordinary_drop_blocks: 3,
  fall_trigger_margin_blocks: 0.05,
  support_collision_velocity_min: -1.6,
  support_collision_velocity_max: 0,
  interrupted_descent_previous_velocity_below: -2,
  interrupted_descent_upward_delta_above: 3,
});




export const SELF_PRESERVATION_POLICY = Object.freeze({
  surface_hold_ms: 4000,
  lava_escape_hold_ms: 3000,



  suffocation_dig_ms: 3000,
  suffocation_attempts: 4,
  suffocation_retry_ms: 1000,
  lava_escape_search_blocks: 2,


  lava_escape_clear_blocks: 3,


  water_search_blocks: 12,
  water_walk_timeout_ms: 8000,


  fire_drink_min_hp: 4,

  fire_step_ms: 700,




  swim_blocks_per_second: 1.96,
  rise_blocks_per_second: 3.5,
  sink_blocks_per_second: 0.5,
  breath_search_blocks: 8,

  breath_column_blocks: 32,
  breath_search_nodes: 3000,
  dig_reach_blocks: 4.5,
  breath_escape_ms: 20000,

  breath_hold_ms: 4000,
  breath_stall_ms: 1500,
  breath_retry_ms: 1000,


  air_seconds_per_point: 0.75,
  breath_margin_seconds: 1.5,
});

export const MOVEMENT_POLICY = Object.freeze({
  harmful_blocks: Object.freeze(["lava", "fire", "soul_fire", "magma_block", "cactus", "sweet_berry_bush", "wither_rose"]),
  conditional_harmful_blocks: Object.freeze(["campfire", "soul_campfire"]),
  body_margin_blocks: 0.2,
  below_feet_margin_blocks: 0.15,
  horizontal_velocity_multiplier: 4,
  vertical_velocity_multiplier: 2,
  projected_horizontal_limit_blocks: 1.5,
  projected_down_limit_blocks: 1.5,
  projected_up_limit_blocks: 0.6,
  projected_segments: 4,
  monitor_interval_ms: 50,
  default_max_drop_blocks: ENVIRONMENT_POLICY.ordinary_drop_blocks,
  infinite_liquid_drop: false,
  allow_parkour: false,
  enable_path_shortcut: false,
  route_hazard_margin_blocks: 0.25,
  route_hazard_cost: 100,




  own_build_break_cost: 15,






  route_liquid_cost: 3,
  swim_submerged_cost: 4,


  xz_shore_search_blocks: 16,


  stall_stop_seconds: 8,
  stall_progress_blocks: 0.75,


  stall_dig_margin_ms: 2000,


  route_door_trigger_blocks: 2,
  route_door_limit: 6,
  close_route_doors: true,


  door_opens_per_action: 2,



  fall_cost_per_hp: 10,
  safe_fall_blocks: 3,



  base_guard_blocks: 6,
  base_search_blocks: 48,


  own_tool_built_blocks: 3,



  probe_think_ms: 1500,
  probe_total_ms: 4000,



  walk_at_hunger_points: 14,
});





export const DIG_DOWN_POLICY = Object.freeze({
  land_wait_ms: 1500,
  default_timeout_ms: 180000,
});











export const SURFACE_POLICY = Object.freeze({


  destination_range_blocks: 2,
  destination_surface_blocks: 8,


  destination_approach_blocks: 32,
  destination_height_tolerance_blocks: 1 / 8,
  destination_base_attempts: 4,
  ring_blocks: 4,
  pit_blocks: 3,
  walk_think_ms: 2500,
  shaft_blocks: 3,
  wall_search_blocks: 8,
  shaft_think_ms: 5000,



  shaft_tick_ms: 250,


  stall_retries: 1,



  pillar_jump_ms: 400,
  pillar_land_ms: 1000,
  pillar_place_retries: 3,


  climb_rounds: 24,






  gather_reach_blocks: 4.3,
  gather_radius_blocks: 8,
  gather_ms: 45000,
  gather_skips: 6,
  gather_liquid_cost: 100,

  default_timeout_ms: 180000,
});












export const WATER_EXIT_POLICY = Object.freeze({
  search_blocks: 8,
  swim_seconds_per_block: 0.5,
  climb_seconds: 1.5,
  place_seconds: 1.5,
  dig_overhead_seconds: 1,
  max_dig_seconds: 12,
  world_change_penalty_seconds: 3,
  walk_seconds_per_goal_block: 0.25,



  min_dig_oxygen_points: 15,
  surface_wait_ms: 5000,
  exit_attempts: 3,
  route_think_ms: 2500,
});





export const COMBAT_STOP_POLICY = Object.freeze({
  conditions: Object.freeze(["low_health", "no_weapon", "outnumbered", "ranged_without_shield"]),

  low_health_max_hp: 8,


  outnumbered_radius_blocks: 5,
  outnumbered_min_hostiles: 2,


  ranged_without_shield_above_blocks: 3,
  creeper_always_flees: true,
});






export const COMBAT_LOOT_POLICY = Object.freeze({
  radius_blocks: 4,
  spawn_grace_ms: 300,
  pickup_wait_ms: 1000,
  max_ms: 8000,
  max_drops: 8,
});














export const FLEE_POLICY = Object.freeze({
  plan_margin_blocks: 2,
  refresh_blocks: 1,
  route_attempts: 8,
  progress_blocks: 0.5,
  finish_reserve_ms: 1000,
  identify_radius_blocks: 12,
  max_other_threats: 15,
  liquid_cost: 20,
  max_drop_blocks: 3,



  careful_health_hp: 6,
  careful_max_drop_blocks: 2,
});

export const COMBAT_WEAPON_POLICY = Object.freeze({




  material_ranks: Object.freeze({ wooden: 1, golden: 1, stone: 2, copper: 2.5, iron: 3, diamond: 4, netherite: 5 }),
  material_weight: 10,
  type_bonus: Object.freeze({ sword: 5, axe: 0 }),
  trident_score: 35,





  mace_score: 5,
  unrecognized_score: 0,
});

export const ACTION_EXECUTION_POLICY = Object.freeze({
  batch_continue_status: "completed",
  default_timeout_ms: 30000,
  smelt_fish_timeout_ms: 60000,


  sleep_timeout_ms: 90000,
  build_timeout_ms: 180000,
  duration_grace_ms: 5000,





  build_cell_attempts: 3,
  build_finish_reserve_ms: 25000,
  build_check_looks: 6,


  build_start_check_ms: 6000,


  build_occupant_wait_ms: 10000,
  build_occupant_poll_ms: 250,

  build_route_search_blocks: 16,
  build_route_think_ms: 2500,





  settle_abandon_ms: 10000,
});







export const PROGRESS_TIMEOUT_POLICY = Object.freeze({
  actions: Object.freeze(["collect", "dig"]),
  no_progress_ms: ACTION_EXECUTION_POLICY.default_timeout_ms,
  max_total_ms: 900000,
});





export const COLLECT_POLICY = Object.freeze({
  max_failed_candidates: 3,
  drop_spawn_grace_ms: 250,
  drop_pickup_wait_max_ms: 2000,
  drop_search_radius_blocks: 2,



  look_around_turns: 4,
  look_around_pitches: Object.freeze([-0.6, 0.5]),
});

export const POINT_ARRIVAL_POLICY = Object.freeze({
  positive_range_tolerance_blocks: 0.05,
  zero_range_vertical_tolerance_blocks: 0.12,
});






export const PLAYER_TRAVEL_POLICY = Object.freeze({
  default_timeout_ms: 180000,
  segment_blocks: 40,
  segment_arrival_blocks: 4,
  handoff_blocks: 32,


  detour_turns_degrees: Object.freeze([40, -40, 80, -80]),
  progress_blocks: 2,
  no_progress_segments: 3,
  finish_reserve_ms: 2500,


  pursue_margin_blocks: 0.5,





  pursue_tighten_blocks: 1,
  pursue_min_range_blocks: 1,


  below_player_blocks: 3,









  host_position_stale_ms: 30000,
});





export const TRAIL_POLICY = Object.freeze({ sample_ms: 250, keep_ms: 30 * 60 * 1000, keep_samples: 4000, min_step_blocks: 0.5 });





export const ROUTE_WALK_POLICY = Object.freeze({





  join_blocks: 32, exit_blocks: 24, min_walk_blocks: 8, detour_factor: 4, detour_extra_blocks: 32,

  vertical_weight: 2,

  join_points: 3,

  leg_blocks: 8, leg_arrival_blocks: 1.5, leg_search_blocks: 24, leg_think_ms: 2000,


  leg_retries: 2,


  ms_per_block: 900, max_extra_ms: 150000,




  without_actions: ["flee", "combat", "passage"], without_origins: ["self_preservation", "defensive_combat"],
});



export const CRAFT_PLAN_POLICY = Object.freeze({
  max_depth: 6,
  max_evaluations: 4000,
  station_search_radius_blocks: 32,
  listed_alternatives_max: 3,
  tree_node_limit: 40,
  step_limit: 16,

  preferred_ingredients: Object.freeze(["oak_planks", "oak_log", "cobblestone", "coal", "raw_iron"]),
  fuel_preference: Object.freeze(["coal", "charcoal", "*_log", "*_wood", "*_planks", "stick", "coal_block", "blaze_rod", "dried_kelp_block", "bamboo", "lava_bucket"]),
});












export const OWN_ITEM_POLICY = Object.freeze({
  temporary_names: Object.freeze(["crafting_table", "furnace", "smoker", "blast_furnace"]),
  leave_blocks: 24,
  fetch_blocks: 24,
  keep_blocks: 12,
  reuse_blocks: CRAFT_PLAN_POLICY.station_search_radius_blocks,
  pickup_retry_ms: 600000,
  check_ms: 2000,
  listed_items: 16,
});








export const CREATIVE_TAKE_POLICY = Object.freeze({
  game_mode: "creative",
  operator_items: Object.freeze(["command_block", "chain_command_block", "repeating_command_block", "command_block_minecart",
    "structure_block", "structure_void", "jigsaw", "barrier", "light", "debug_stick", "test_block", "test_instance_block"]),
  not_in_creative_inventory: Object.freeze(["air", "petrified_oak_slab", "written_book", "knowledge_book",
    "wither_spawn_egg", "ender_dragon_spawn_egg"]),
  filled_map_suffix: "_map",
  variants_only: Object.freeze(["potion", "splash_potion", "lingering_potion", "tipped_arrow", "enchanted_book",
    "suspicious_stew", "goat_horn"]),
  suggestions_max: 8,


  slot_reject_wait_ms: 400,
});




export const PORTAL_POLICY = Object.freeze({
  blocks: Object.freeze(["nether_portal", "end_portal", "end_gateway"]),
  default_timeout_ms: 120000,



  wait_ms: 10000,
  step_out_ms: 2000,
  attempts: 2,

  end_walk_ms: 3000,



  arrival_chunks_ms: 10000,
  arrival_settle_ms: 500,
  step_out_blocks: 4,
  player_clearance_blocks: 1.5,



  vanish_blocks: 1.5,
  inside_memory_ms: 1500,
  confirm_ms: 1000,
  death_window_ms: 3000,


  self_move_window_ms: 2000,


  follow_use_ms: 600000,
  follow_crossings: 3,



  nearby_radius_blocks: 32,
  scan_interval_ms: 2000,
  scan_cells: 512,
  listed_portals: 8,
  remembered_portals: 64,
});



export const BED_BLAST_POLICY = Object.freeze({
  power: 5,
  damage_radius_blocks: 10,
  player_clear_blocks: 12,
  self_damage_max_hp: 4,
  health_reserve_hp: 6,

  reach_blocks: 4.5,
  spot_radius_blocks: 4,
  search_down_blocks: 4,
  ray_step_blocks: 0.05,
  cover_items: Object.freeze(["cobblestone", "cobbled_deepslate", "netherrack", "end_stone", "dirt", "blackstone", "stone", "deepslate", "obsidian", "basalt", "andesite", "diorite", "granite", "tuff"]),

  head_offset_blocks: 6.5,


  head_reach_blocks: 5,
  dragon_wait_ms: 45000,
  default_timeout_ms: 60000,
  settle_ms: 600,

  floor_intensity: 1,
  head_wait_ms: 1500,
});


export const BRIDGE_POLICY = Object.freeze({
  max_blocks: 32,

  landing_blocks: 2,
  step_ms: 4000,
  confirm_ms: 1000,
  fall_blocks: 0.8,
  default_timeout_ms: 120000,
  items: Object.freeze(["cobblestone", "cobbled_deepslate", "netherrack", "end_stone", "dirt", "blackstone", "stone", "deepslate", "basalt", "andesite", "diorite", "granite", "tuff", "oak_planks", "spruce_planks", "birch_planks"]),
});





export const MY_NAME_POLICY = Object.freeze({ min_characters: 3, max_characters: 16, confirm_window_ms: 180000 });

export function actionTimeoutMs(request) {
  return request.args.timeout_ms ?? Math.max((request.args.duration_ms || 0) + ACTION_EXECUTION_POLICY.duration_grace_ms,
    ["build", "build_schematic"].includes(request.name) ? ACTION_EXECUTION_POLICY.build_timeout_ms
      : request.name === "portal" ? PORTAL_POLICY.default_timeout_ms
      : request.name === "bed_blast" ? BED_BLAST_POLICY.default_timeout_ms
      : request.name === "bridge" ? BRIDGE_POLICY.default_timeout_ms
      : request.name === "follow" ? (request.args.duration_ms || 0) + PLAYER_TRAVEL_POLICY.default_timeout_ms
      : request.name === "surface" ? SURFACE_POLICY.default_timeout_ms
      : request.name === "dig_down" ? DIG_DOWN_POLICY.default_timeout_ms
      : ["smelt", "fish"].includes(request.name) ? ACTION_EXECUTION_POLICY.smelt_fish_timeout_ms
        : request.name === "sleep" ? ACTION_EXECUTION_POLICY.sleep_timeout_ms : ACTION_EXECUTION_POLICY.default_timeout_ms);
}
