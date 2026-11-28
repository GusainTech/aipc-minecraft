




import { readdirSync, readFileSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "fflate";
import { minecraftDirectory } from "../../minecraft/player-app/minecraft-block-models.js";
import { expandBlueprint } from "./blueprint.js";

const MAX_FILE_BYTES = 16 * 1024 * 1024, MAX_VOLUME = 4_000_000, MAX_DEPTH = 64;


export const SCHEMATIC_MAX_CELLS = 20000;



function readNbt(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), utf8 = new TextDecoder();
  let at = 0;
  const need = n => { if (at + n > bytes.length) throw new Error("The schematic file ends early."); };
  const u8 = () => { need(1); return bytes[at++]; };
  const i16 = () => { need(2); const v = view.getInt16(at); at += 2; return v; };
  const i32 = () => { need(4); const v = view.getInt32(at); at += 4; return v; };
  const i64 = () => { need(8); const v = view.getBigInt64(at); at += 8; return v; };
  const str = () => { need(2); const n = view.getUint16(at); at += 2; need(n); const s = utf8.decode(bytes.subarray(at, at + n)); at += n; return s; };
  const count = () => { const n = i32(); if (n < 0) throw new Error("The schematic has a negative list length."); return n; };
  const payload = (type, depth) => {
    if (depth > MAX_DEPTH) throw new Error("The schematic nests too deeply.");
    switch (type) {
      case 1: { need(1); return view.getInt8(at++); }
      case 2: return i16();
      case 3: return i32();
      case 4: return i64();
      case 5: { need(4); const v = view.getFloat32(at); at += 4; return v; }
      case 6: { need(8); const v = view.getFloat64(at); at += 8; return v; }
      case 7: { const n = count(); need(n); const v = bytes.slice(at, at + n); at += n; return v; }
      case 8: return str();
      case 9: { const inner = u8(), n = count(); const list = []; for (let i = 0; i < n; i++) list.push(payload(inner, depth + 1)); return list; }
      case 10: { const out = {}; for (;;) { const t = u8(); if (t === 0) return out; out[str()] = payload(t, depth + 1); } }
      case 11: { const n = count(); need(n * 4); const v = new Int32Array(n); for (let i = 0; i < n; i++) v[i] = i32(); return v; }
      case 12: { const n = count(); need(n * 8); const v = new BigInt64Array(n); for (let i = 0; i < n; i++) v[i] = i64(); return v; }
      default: throw new Error(`The schematic has an unknown NBT tag ${type}.`);
    }
  };
  if (u8() !== 10) throw new Error("A schematic starts with a compound tag.");
  str();
  return payload(10, 0);
}


function packedValue(longs, index, bits) {
  const start = index * bits, word = start >> 6, end = (start + bits - 1) >> 6, shift = BigInt(start & 63), mask = (1n << BigInt(bits)) - 1n;
  const low = BigInt.asUintN(64, longs[word]) >> shift;
  if (word === end) return Number(low & mask);
  return Number((low | (BigInt.asUintN(64, longs[end]) << (64n - shift))) & mask);
}

const cleanBlock = name => String(name).replace(/^minecraft:/, "");

/**
 * Reads a .litematic file's bytes. Returns its name, data version, size and
 * every non-air block with its offset from the schematic's lowest corner.
 */
export function readLitematic(fileBytes) {
  if (fileBytes.length > MAX_FILE_BYTES) throw new Error("The schematic file is too large.");

  let raw;
  if (fileBytes[0] === 0x0a) raw = fileBytes;
  else try { raw = gunzipSync(fileBytes); } catch { throw new Error("This isn't a Litematica schematic: it is neither gzip-compressed nor plain NBT."); }
  const root = readNbt(raw);
  if (!root.Regions || typeof root.Regions !== "object") throw new Error("This file has no Litematica regions.");
  const regions = [];
  for (const [name, region] of Object.entries(root.Regions)) {
    const pos = region.Position, size = region.Size, palette = region.BlockStatePalette, longs = region.BlockStates;
    if (!pos || !size || !Array.isArray(palette) || !(longs instanceof BigInt64Array)) throw new Error(`Region ${name} is incomplete.`);
    const sx = Math.abs(size.x), sy = Math.abs(size.y), sz = Math.abs(size.z), volume = sx * sy * sz;
    if (!volume) continue;
    if (volume > MAX_VOLUME) throw new Error(`It is ${sx} by ${sz} blocks and ${sy} high, more than ${MAX_VOLUME.toLocaleString("en-US")} cells in one region, which is too large to read.`);
    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    if (longs.length * 64 < volume * bits) throw new Error(`Region ${name} has fewer block states than its size.`);
    const min = { x: pos.x + (size.x < 0 ? size.x + 1 : 0), y: pos.y + (size.y < 0 ? size.y + 1 : 0), z: pos.z + (size.z < 0 ? size.z + 1 : 0) };
    regions.push({ name, min, sx, sy, sz, volume, bits, longs, palette: palette.map(entry => ({ name: cleanBlock(entry.Name), properties: Object.fromEntries(Object.entries(entry.Properties || {}).map(([k, v]) => [k, String(v)])) })) });
  }
  if (!regions.length) throw new Error("The schematic has no blocks.");
  const lo = { x: Math.min(...regions.map(r => r.min.x)), y: Math.min(...regions.map(r => r.min.y)), z: Math.min(...regions.map(r => r.min.z)) };
  const hi = { x: Math.max(...regions.map(r => r.min.x + r.sx - 1)), y: Math.max(...regions.map(r => r.min.y + r.sy - 1)), z: Math.max(...regions.map(r => r.min.z + r.sz - 1)) };

  const blocks = new Map();
  for (const r of regions) {
    for (let i = 0; i < r.volume; i++) {
      const state = r.palette[packedValue(r.longs, i, r.bits)];
      if (!state) throw new Error(`Region ${r.name} points past its palette.`);
      const x = i % r.sx, z = Math.floor(i / r.sx) % r.sz, y = Math.floor(i / (r.sx * r.sz));
      const offset = { x: r.min.x + x - lo.x, y: r.min.y + y - lo.y, z: r.min.z + z - lo.z }, key = `${offset.x},${offset.y},${offset.z}`;
      if (["air", "cave_air", "void_air", "structure_void"].includes(state.name)) { if (state.name !== "structure_void") blocks.delete(key); continue; }
      blocks.set(key, { offset, name: state.name, properties: state.properties });
    }
  }
  const meta = root.Metadata || {};
  return {
    name: typeof meta.Name === "string" ? meta.Name : null, author: typeof meta.Author === "string" ? meta.Author : null,
    version: root.Version ?? null, data_version: root.MinecraftDataVersion ?? null,
    size: { x: hi.x - lo.x + 1, y: hi.y - lo.y + 1, z: hi.z - lo.z + 1 }, regions: regions.length,
    blocks: [...blocks.values()],
  };
}





const PLACEMENT_PROPERTIES = new Set(["facing", "half", "axis", "type", "hinge", "face", "attachment", "hanging", "orientation", "rotation"]);






const clickSet = (block, name, value) => name === "delay" && block === "repeater" || name === "mode" && block === "comparator" || name === "note" && block === "note_block"
  || name === "open" && /_(door|trapdoor|fence_gate)$/.test(block) && !/^iron_/.test(block) || name === "powered" && block === "lever"
  || name === "waterlogged" && value === "true";


const NOT_PLACED = /^(?:piston_head|moving_piston|fire|soul_fire|nether_portal|end_portal|end_gateway|bubble_column|frosted_ice|light|barrier|structure_block|jigsaw|command_block|chain_command_block|repeating_command_block)$/;


const BLOCK_ITEM = {
  redstone_wire: "redstone", tripwire: "string", wheat: "wheat_seeds", carrots: "carrot", potatoes: "potato", beetroots: "beetroot_seeds",
  cocoa: "cocoa_beans", sweet_berry_bush: "sweet_berries", cave_vines: "glow_berries", melon_stem: "melon_seeds", pumpkin_stem: "pumpkin_seeds",
  pitcher_crop: "pitcher_pod", torchflower_crop: "torchflower_seeds", water: "water_bucket", lava: "lava_bucket", powder_snow: "powder_snow_bucket",
};

const RENAMES = [["iron_chain", "chain"], ["short_grass", "grass"]];


function itemFor(name, registry) {
  const known = item => !registry || !!registry.itemsByName[item];
  const candidates = [BLOCK_ITEM[name], name, name.replace(/_wall_(?=torch$|sign$|hanging_sign$|banner$|fan$)/, "_").replace(/^wall_torch$/, "torch").replace(/_wall_(head|skull)$/, "_$1")];
  for (const [a, b] of RENAMES) { if (name === a) candidates.push(b); if (name === b) candidates.push(a); }
  return candidates.find(item => item && known(item)) ?? null;
}

/**
 * Turns a read schematic into build cells for this game version: one cell per
 * block that can be placed, with only the states a placement chooses. The
 * other half of a door, tall plant or bed is left to its own block's cell.
 * Returns the cells and, by block name, what was left out and why.
 */


const WRAPPED_VANILLA = /^[a-z0-9_.-]+:minecraft\/([a-z0-9_]+)$/;

export function schematicCells(schematic, registry) {
  const cells = [], skipped = {}, builtAs = {};
  const skip = (name, reason) => { const key = `${name}:${reason}`; skipped[key] = (skipped[key] || 0) + 1; };
  for (const original of schematic.blocks) {
    const wrapped = WRAPPED_VANILLA.exec(original.name)?.[1];
    const block = wrapped && itemFor(wrapped, registry) ? { ...original, name: wrapped } : original;
    if (block !== original) builtAs[`${original.name}:${wrapped}`] = (builtAs[`${original.name}:${wrapped}`] || 0) + 1;
    const props = block.properties;
    if (NOT_PLACED.test(block.name)) { skip(block.name, "not_placeable"); continue; }
    if ((block.name === "water" || block.name === "lava") && props.level !== "0") { skip(block.name, "flowing"); continue; }

    if (props.half === "upper" || /_bed$/.test(block.name) && props.part === "head") continue;
    const item = itemFor(block.name, registry);
    if (!item) { skip(block.name, "unknown_in_this_version"); continue; }

    const properties = Object.entries(props).filter(([name]) => PLACEMENT_PROPERTIES.has(name) && !(name === "type" && !/_slab$/.test(block.name)))
      .map(([name, value]) => ({ name, value }));
    const adjust = Object.entries(props).filter(([name, value]) => clickSet(block.name, name, value)).map(([name, value]) => ({ name, value }));
    cells.push({ offset: block.offset, item, properties: properties.length ? properties : null, face: null, ...(adjust.length ? { adjust } : {}) });
  }
  return { cells, skipped, built_as: builtAs };
}

/**
 * How many cells build_schematic places for this schematic, the number it holds against
 * SCHEMATIC_MAX_CELLS: its build cells with both cells of every door, tall plant and bed. Without a
 * registry no block is left out as unknown in the game version, so the count is never below the game's.
 */
export function schematicWorkCells(schematic, registry = null) {
  return expandBlueprint({ origin: { x: 0, y: 0, z: 0 }, cells: schematicCells(schematic, registry).cells, parts: [] }, Infinity).length;
}


export const schematicsDirectory = () => path.join(minecraftDirectory(), "schematics");

/** The newest .litematic files under the folder, as names relative to it without the extension. */
export async function listSchematics(directory = schematicsDirectory(), limit = 40) {
  const found = [];
  const walk = async (folder, depth) => {
    let entries;
    try { entries = await readdir(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory() && depth < 4) await walk(full, depth + 1);
      else if (entry.isFile() && /\.litematic$/i.test(entry.name)) {
        const info = await stat(full).catch(() => null);
        if (info) found.push({ name: path.relative(directory, full).split(path.sep).join("/").replace(/\.litematic$/i, ""), bytes: info.size, modified_at: info.mtime.toISOString() });
      }
    }
  };
  await walk(directory, 0);
  return found.sort((a, b) => b.modified_at.localeCompare(a.modified_at)).slice(0, limit);
}

/** Reads one schematic by the name listSchematics gives (case-insensitive), never outside the folder. */
export async function loadSchematic(name, directory = schematicsDirectory()) {
  const wanted = String(name).split("\\").join("/").replace(/\.litematic$/i, "").toLowerCase();
  const files = await listSchematics(directory, Infinity);
  const match = files.find(entry => entry.name.toLowerCase() === wanted) ?? files.find(entry => path.posix.basename(entry.name).toLowerCase() === path.posix.basename(wanted));
  if (!match) return null;
  return { file: match.name, ...readLitematic(await readFile(path.join(directory, `${match.name}.litematic`))) };
}




export const SCHEMATIC_SUMMARY_LIMIT = 20;
const FOLDER_RESCAN_MS = 2000;

/** The items a schematic needs in this game version, most needed first, as build_schematic counts them. */
export function schematicMaterials(schematic, registry) {
  const counts = {};
  for (const cell of schematicCells(schematic, registry).cells) counts[cell.item] = (counts[cell.item] || 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)));
}

function materialsCache() {
  const byRegistry = new WeakMap();
  return (registry, key, schematic) => {
    if (!registry) return null;
    if (!byRegistry.has(registry)) byRegistry.set(registry, new Map());
    const known = byRegistry.get(registry);
    if (!known.has(key)) known.set(key, schematicMaterials(typeof schematic === "function" ? schematic() : schematic, registry));
    return known.get(key);
  };
}
const withMaterials = (summary, materials) => ({ ...summary, size: { ...summary.size }, ...(materials ? { materials: { ...materials } } : {}) });


function listSchematicsSync(directory, limit) {
  const found = [];
  const walk = (folder, depth) => {
    let entries;
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory() && depth < 4) walk(full, depth + 1);
      else if (entry.isFile() && /\.litematic$/i.test(entry.name)) {
        let info = null;
        try { info = statSync(full); } catch { /* removed meanwhile */ }
        if (info) found.push({ name: path.relative(directory, full).split(path.sep).join("/").replace(/\.litematic$/i, ""), file: full, bytes: info.size, modified_at: info.mtime.toISOString() });
      }
    }
  };
  walk(directory, 0);
  return found.sort((a, b) => b.modified_at.localeCompare(a.modified_at)).slice(0, limit);
}




export const folderSchematics = (directory = schematicsDirectory(), { now = Date.now } = {}) => {



  const read = new Map(), materials = materialsCache();
  let summaries = [], scannedAt = -Infinity;
  return {
    kind: "folder",
    list: () => listSchematics(directory),
    load: name => loadSchematic(name, directory),
    summaries(registry = null) {
      if (now() - scannedAt >= FOLDER_RESCAN_MS) {
        scannedAt = now();
        const seen = new Map();
        summaries = listSchematicsSync(directory, SCHEMATIC_SUMMARY_LIMIT).flatMap(entry => {
          const key = `${entry.name}
${entry.bytes}
${entry.modified_at}`;
          let summary = read.get(key);
          if (summary === undefined) {
            try {
              const schematic = readLitematic(readFileSync(entry.file));
              summary = { name: entry.name, size: schematic.size, blocks: schematic.blocks.length, given_at: entry.modified_at, key, file: entry.file };
            } catch { summary = null; }
          }
          seen.set(key, summary);
          return summary ? [summary] : [];
        });
        read.clear();
        for (const [key, value] of seen) read.set(key, value);
      }
      return summaries.map(({ key, file, ...summary }) => withMaterials(summary, materials(registry, key, () => readLitematic(readFileSync(file)))));
    },
  };
};

const SHELF_LIMIT = 20;
/**
 * Schematics given by the player, held in memory only. add() reads the file
 * at once, so a broken one is refused when it is given, not when it is built.
 */
export function createSchematicShelf({ limit = SHELF_LIMIT, now = () => new Date() } = {}) {
  const items = new Map(), materials = materialsCache();
  const key = name => String(name).replace(/\.litematic$/i, "").trim().toLowerCase();
  const summary = (name, entry) => ({ name, size: entry.schematic.size, blocks: entry.schematic.blocks.length, added_at: entry.added_at, bytes: entry.bytes });
  return {
    kind: "shelf",
    add(fileName, fileBytes) {
      const name = String(fileName).split(/[\\/]/).pop().replace(/\.litematic$/i, "").trim();
      if (!name) throw new Error("The schematic needs a file name.");
      const schematic = readLitematic(fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes));
      items.delete(key(name));
      items.set(key(name), { name, schematic, bytes: fileBytes.byteLength ?? fileBytes.length, added_at: now().toISOString() });
      while (items.size > limit) items.delete(items.keys().next().value);
      return summary(name, items.get(key(name)));
    },
    remove: name => items.delete(key(name)),
    clear: () => items.clear(),
    list: async () => [...items.values()].reverse().map(entry => summary(entry.name, entry)),
    summaries: (registry = null) => [...items.values()].reverse().slice(0, SCHEMATIC_SUMMARY_LIMIT)
      .map(entry => withMaterials({ name: entry.name, size: entry.schematic.size, blocks: entry.schematic.blocks.length, given_at: entry.added_at },
        materials(registry, `${entry.name}
${entry.added_at}`, entry.schematic))),
    load: async name => { const entry = items.get(key(name)); return entry ? { file: entry.name, ...entry.schematic } : null; },
  };
}
