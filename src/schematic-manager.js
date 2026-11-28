import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_VOLUME = 4_000_000;
const MAX_DEPTH = 64;

const cleanBlock = (name) => String(name).replace(/^minecraft:/, "").split("[")[0];

/**
 * Minimal zero-dependency NBT reader supporting gzipped and uncompressed NBT.
 */
function readNbt(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder();
  let at = 0;

  const need = (n) => {
    if (at + n > bytes.length) throw new Error("Schematic file ended unexpectedly.");
  };
  const u8 = () => { need(1); return bytes[at++]; };
  const i16 = () => { need(2); const v = view.getInt16(at); at += 2; return v; };
  const i32 = () => { need(4); const v = view.getInt32(at); at += 4; return v; };
  const i64 = () => { need(8); const v = view.getBigInt64(at); at += 8; return v; };
  const str = () => {
    need(2);
    const n = view.getUint16(at);
    at += 2;
    need(n);
    const s = utf8.decode(bytes.subarray(at, at + n));
    at += n;
    return s;
  };
  const count = () => {
    const n = i32();
    if (n < 0) throw new Error("Schematic has negative list length.");
    return n;
  };

  const payload = (type, depth) => {
    if (depth > MAX_DEPTH) throw new Error("Schematic NBT nests too deeply.");
    switch (type) {
      case 1: { need(1); return view.getInt8(at++); }
      case 2: return i16();
      case 3: return i32();
      case 4: return i64();
      case 5: { need(4); const v = view.getFloat32(at); at += 4; return v; }
      case 6: { need(8); const v = view.getFloat64(at); at += 8; return v; }
      case 7: { const n = count(); need(n); const v = bytes.slice(at, at + n); at += n; return v; }
      case 8: return str();
      case 9: {
        const inner = u8();
        const n = count();
        const list = [];
        for (let i = 0; i < n; i++) list.push(payload(inner, depth + 1));
        return list;
      }
      case 10: {
        const out = {};
        for (;;) {
          const t = u8();
          if (t === 0) return out;
          out[str()] = payload(t, depth + 1);
        }
      }
      case 11: {
        const n = count();
        need(n * 4);
        const v = new Int32Array(n);
        for (let i = 0; i < n; i++) v[i] = i32();
        return v;
      }
      case 12: {
        const n = count();
        need(n * 8);
        const v = new BigInt64Array(n);
        for (let i = 0; i < n; i++) v[i] = i64();
        return v;
      }
      default:
        throw new Error(`Unknown NBT tag ${type}.`);
    }
  };

  if (u8() !== 10) throw new Error("Schematic must start with a compound NBT tag.");
  str();
  return payload(10, 0);
}

function decompressNbt(fileBytes) {
  if (fileBytes.length > MAX_FILE_BYTES) {
    throw new Error("Schematic file exceeds 16MB limit.");
  }
  if (fileBytes[0] === 0x0a) return readNbt(fileBytes);
  try {
    return readNbt(gunzipSync(fileBytes));
  } catch (err) {
    throw new Error(`Invalid or corrupted schematic NBT: ${err.message}`);
  }
}

function packedValue(longs, index, bits) {
  const start = index * bits;
  const word = start >> 6;
  const end = (start + bits - 1) >> 6;
  const shift = BigInt(start & 63);
  const mask = (1n << BigInt(bits)) - 1n;
  const low = BigInt.asUintN(64, longs[word]) >> shift;
  if (word === end) return Number(low & mask);
  return Number((low | (BigInt.asUintN(64, longs[end]) << (64n - shift))) & mask);
}

function readLitematic(fileBytes) {
  const root = decompressNbt(fileBytes);
  if (!root.Regions || typeof root.Regions !== "object") {
    throw new Error("File has no Litematica Regions.");
  }

  const regions = [];
  for (const [name, region] of Object.entries(root.Regions)) {
    const { Position: pos, Size: size, BlockStatePalette: palette, BlockStates: longs } = region;
    if (!pos || !size || !Array.isArray(palette) || !(longs instanceof BigInt64Array)) {
      throw new Error(`Litematic region "${name}" is incomplete.`);
    }
    const sx = Math.abs(size.x);
    const sy = Math.abs(size.y);
    const sz = Math.abs(size.z);
    const volume = sx * sy * sz;
    if (!volume) continue;
    if (volume > MAX_VOLUME) throw new Error(`Region "${name}" exceeds max volume (${MAX_VOLUME}).`);

    const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
    if (longs.length * 64 < volume * bits) {
      throw new Error(`Region "${name}" has truncated BlockStates.`);
    }

    const min = {
      x: pos.x + (size.x < 0 ? size.x + 1 : 0),
      y: pos.y + (size.y < 0 ? size.y + 1 : 0),
      z: pos.z + (size.z < 0 ? size.z + 1 : 0),
    };
    regions.push({
      name, min, sx, sy, sz, volume, bits, longs,
      palette: palette.map((entry) => ({
        name: cleanBlock(entry.Name),
        properties: Object.fromEntries(Object.entries(entry.Properties || {}).map(([k, v]) => [k, String(v)])),
      })),
    });
  }

  if (!regions.length) throw new Error("Litematic schematic has no blocks.");
  const lo = {
    x: Math.min(...regions.map((r) => r.min.x)),
    y: Math.min(...regions.map((r) => r.min.y)),
    z: Math.min(...regions.map((r) => r.min.z)),
  };

  const blocks = new Map();
  for (const r of regions) {
    for (let i = 0; i < r.volume; i++) {
      const state = r.palette[packedValue(r.longs, i, r.bits)];
      if (!state) continue;
      const x = i % r.sx;
      const z = Math.floor(i / r.sx) % r.sz;
      const y = Math.floor(i / (r.sx * r.sz));
      const offset = { x: r.min.x + x - lo.x, y: r.min.y + y - lo.y, z: r.min.z + z - lo.z };
      const key = `${offset.x},${offset.y},${offset.z}`;
      if (["air", "cave_air", "void_air", "structure_void"].includes(state.name)) {
        if (state.name !== "structure_void") blocks.delete(key);
        continue;
      }
      blocks.set(key, { offset, name: state.name, properties: state.properties });
    }
  }
  return Array.from(blocks.values());
}

function readSpongeOrLegacySchematic(fileBytes) {
  const root = decompressNbt(fileBytes);
  const w = Number(root.Width || 0);
  const h = Number(root.Height || 0);
  const l = Number(root.Length || 0);
  if (!w || !h || !l) throw new Error("Schematic missing Width/Height/Length.");
  if (w * h * l > MAX_VOLUME) throw new Error("Schematic exceeds max volume.");

  const blocks = [];

  // Sponge format (.schem / modern .schematic with Palette + BlockData)
  if (root.Palette && root.BlockData) {
    const idToName = {};
    for (const [blockName, paletteId] of Object.entries(root.Palette)) {
      idToName[Number(paletteId)] = cleanBlock(blockName);
    }

    const data = root.BlockData;
    let idx = 0;
    let posIndex = 0;
    const total = w * h * l;

    while (idx < data.length && posIndex < total) {
      let value = 0;
      let varintLen = 0;
      while (idx < data.length) {
        const b = data[idx++];
        value |= (b & 0x7f) << (varintLen * 7);
        varintLen++;
        if ((b & 0x80) === 0) break;
      }

      const name = idToName[value];
      const y = Math.floor(posIndex / (w * l));
      const z = Math.floor((posIndex % (w * l)) / w);
      const x = posIndex % w;
      posIndex++;

      if (name && !["air", "cave_air", "void_air", "structure_void"].includes(name)) {
        blocks.push({ offset: { x, y, z }, name, properties: {} });
      }
    }
    return blocks;
  }

  // Legacy MCEdit .schematic (Blocks byte array with numeric legacy IDs)
  if (root.Blocks) {
    const LEGACY_IDS = {
      1: "stone", 2: "grass_block", 3: "dirt", 4: "cobblestone", 5: "oak_planks",
      7: "bedrock", 12: "sand", 13: "gravel", 17: "oak_log", 18: "oak_leaves",
      20: "glass", 24: "sandstone", 35: "white_wool", 41: "gold_block", 42: "iron_block",
      45: "bricks", 48: "mossy_cobblestone", 49: "obsidian", 50: "torch", 53: "oak_stairs",
      54: "chest", 57: "diamond_block", 58: "crafting_table", 61: "furnace", 65: "ladder",
      89: "glowstone", 98: "stone_bricks", 155: "quartz_block"
    };
    const rawBlocks = root.Blocks;
    const total = Math.min(rawBlocks.length, w * h * l);
    for (let i = 0; i < total; i++) {
      const id = rawBlocks[i] & 0xff;
      if (id === 0) continue;
      const name = LEGACY_IDS[id] || "cobblestone";
      const y = Math.floor(i / (w * l));
      const z = Math.floor((i % (w * l)) / w);
      const x = i % w;
      blocks.push({ offset: { x, y, z }, name, properties: {} });
    }
    return blocks;
  }

  throw new Error("Unsupported .schematic structure (missing Palette/BlockData or Blocks).");
}

/**
 * Schematic Manager
 * Loads .litematic and .schematic/.schem files from the schematics directory.
 */
export class SchematicManager {
  constructor(schematicsDir) {
    this.schematicsDir = schematicsDir || path.resolve(process.cwd(), "schematics");
  }

  async listSchematics() {
    try {
      await fs.mkdir(this.schematicsDir, { recursive: true });
      const files = await fs.readdir(this.schematicsDir);
      return files.filter((f) => f.endsWith(".litematic") || f.endsWith(".schematic") || f.endsWith(".schem"));
    } catch {
      return [];
    }
  }

  async loadSchematic(filename) {
    const filePath = path.isAbsolute(filename) ? filename : path.join(this.schematicsDir, filename);
    const fileBytes = await fs.readFile(filePath);
    const lower = filePath.toLowerCase();

    if (lower.endsWith(".litematic")) {
      return {
        filename: path.basename(filePath),
        format: "litematic",
        blocks: readLitematic(fileBytes),
      };
    }

    if (lower.endsWith(".schematic") || lower.endsWith(".schem")) {
      return {
        filename: path.basename(filePath),
        format: "schematic",
        blocks: readSpongeOrLegacySchematic(fileBytes),
      };
    }

    throw new Error(`Unsupported schematic format: ${filename}. Supported: .litematic, .schematic, .schem`);
  }
}
