


export const CHARACTER_FOLDER = "character/server";
export const PROMPT_FOLDER = "decision/server";
export const PROMPT_SUFFIX = ".prompt.md";
export const OBSERVATION_FOLDER = "observation/player-app/settings";
export const PIPELINE_FILE = "pipeline.yaml";


export const NODE_SUFFIX = ".node.js";
export const NOT_NODE_FOLDERS = new Set(["node_modules", "test", "data", "scripts", "patches", "settings", "ui", "examples"]);


export const AREA_FOLDERS = ["observation", "action", "memory", "conversation", "character", "decision", "minecraft", "multiplayer", "runtime"];
export const WORKSPACE_ITEMS = [...AREA_FOLDERS, PIPELINE_FILE];
export const skipsTests = (source) => !/[\\/]test([\\/]|$)/.test(source);
