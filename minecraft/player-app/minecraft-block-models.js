import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { PNG } from "pngjs";
import minecraftData from "minecraft-data";
import prismarineBlock from "prismarine-block";
import { DEFAULT_MINECRAFT_VERSION } from "../minecraft-versions.js";

export function minecraftDirectory() {
  return path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Roaming"), ".minecraft");
}

export const installedGameJar = version => path.join(minecraftDirectory(), "versions", version, `${version}.jar`);


export const hasInstalledGameFiles = version => fs.existsSync(installedGameJar(version));


export function installedAssets(version) {
  const jar = installedGameJar(version);
  try {
    return unzipSync(fs.readFileSync(jar), { filter: entry =>
      /^assets\/minecraft\/(blockstates\/.*\.json|models\/.*\.json|textures\/block\/.*\.png)$/.test(entry.name) });
  } catch { return {}; }
}

const faces = {
  north: [[1, 1, 0], [0, 1, 0], [0, 0, 0], [1, 0, 0]],
  south: [[0, 1, 1], [1, 1, 1], [1, 0, 1], [0, 0, 1]],
  west: [[0, 1, 0], [0, 1, 1], [0, 0, 1], [0, 0, 0]],
  east: [[1, 1, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1]],
  up: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
  down: [[0, 0, 1], [1, 0, 1], [1, 0, 0], [0, 0, 0]],
};
const dirs = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
const cube = [0, 0, 0, 1, 1, 1];
const assetName = name => name?.replace(/^minecraft:/, "") || "";
function rotate(point, axis, degrees, origin = [.5, .5, .5], rescale = false) {
  if (!degrees) return point;
  const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const p = point.map((v, i) => v - origin[i]);
  const pairs = { x: [1, 2], y: [2, 0], z: [0, 1] }, [u, v] = pairs[axis];
  const scale = rescale ? 1 / Math.cos(a) : 1;
  const first = (p[u] * c - p[v] * s) * scale, second = (p[u] * s + p[v] * c) * scale;
  p[u] = first; p[v] = second;
  return p.map((value, i) => value + origin[i]);
}
function match(properties, condition) {
  if (!condition) return true;
  if (typeof condition === "string") condition = Object.fromEntries(condition.split(",").filter(Boolean).map(item => item.split("=")));
  if (condition.OR) return condition.OR.some(part => match(properties, part));
  if (condition.AND) return condition.AND.every(part => match(properties, part));
  return Object.entries(condition).every(([key, value]) => String(value).split("|").includes(String(properties[key])));
}
function boxQuads(shape) {
  return Object.entries(faces).map(([face, vertices]) => ({
    points: vertices.map(p => p.map((v, i) => shape[i + (v ? 3 : 0)])),
    face, cull: dirs[face], uv: [[0, 0], [16, 0], [16, 16], [0, 16]], texture: null,
  }));
}

export class BlockModels {
  constructor(version = DEFAULT_MINECRAFT_VERSION, assets = installedAssets(version)) {
    this.assets = assets;
    this.registry = minecraftData(version);
    this.Block = prismarineBlock(version);
    this.models = new Map(); this.states = new Map(); this.textures = new Map();
  }
  json(name) {
    const raw = this.assets[`assets/minecraft/${name}.json`];
    return raw ? JSON.parse(Buffer.from(raw).toString("utf8")) : null;
  }
  model(name) {
    name = assetName(name);
    if (this.models.has(name)) return this.models.get(name);
    const own = this.json(`models/${name}`);
    if (!own) return null;
    const parent = own.parent ? this.model(own.parent) : null;
    const result = { elements: own.elements || parent?.elements || [], textures: { ...parent?.textures, ...own.textures } };
    this.models.set(name, result);
    return result;
  }
  texture(name) {
    name = assetName(name);
    if (this.textures.has(name)) return this.textures.get(name);
    let result = null;
    const raw = this.assets[`assets/minecraft/textures/${name}.png`];
    if (raw) {
      const png = PNG.sync.read(Buffer.from(raw));

      const height = Math.min(png.width, png.height), alpha = new Uint8Array(png.width * height);
      let translucent = false, opaque = true;
      for (let i = 0; i < alpha.length; i++) {
        alpha[i] = png.data[i * 4 + 3];
        if (alpha[i] < 255) opaque = false;
        if (alpha[i] > 0 && alpha[i] < 255) translucent = true;
      }
      result = { width: png.width, height, alpha, translucent, opaque };
    }
    this.textures.set(name, result);
    return result;
  }
  state(stateId) {
    if (this.states.has(stateId)) return this.states.get(stateId);
    const block = this.Block.fromStateId(stateId, 0), name = block.name;
    const empty = ["air", "cave_air", "void_air", "structure_void", "barrier", "light"].includes(name);
    const state = this.json(`blockstates/${name}`), properties = block.getProperties();
    let variants = [];
    if (state?.variants) {
      const selected = Object.entries(state.variants).find(([condition]) => match(properties, condition))?.[1];
      if (selected) variants = [Array.isArray(selected) ? selected[0] : selected];
    } else if (state?.multipart) {
      variants = state.multipart.filter(part => match(properties, part.when))
        .map(part => Array.isArray(part.apply) ? part.apply[0] : part.apply);
    }
    const quads = [];
    for (const variant of variants) {
      const model = this.model(variant.model);
      for (const element of model?.elements || []) {
        for (const [face, spec] of Object.entries(element.faces || {})) {
          const corners = faces[face];
          if (!corners) continue;
          let points = corners.map(p => p.map((v, i) => (v ? element.to[i] : element.from[i]) / 16));
          if (element.rotation) points = points.map(p => rotate(p, element.rotation.axis, element.rotation.angle,
            element.rotation.origin.map(v => v / 16), element.rotation.rescale));
          for (const axis of ["x", "y"]) if (variant[axis]) points = points.map(p => rotate(p, axis, -variant[axis]));



          const sprite = value => value && typeof value === "object" ? value.sprite : value;
          let textureName = sprite(spec.texture);
          for (let i = 0; typeof textureName === "string" && textureName.startsWith("#") && i < 12; i++) textureName = sprite(model.textures[textureName.slice(1)]);
          const texture = this.texture(textureName);

          const a = element.from, b = element.to;
          const defaults = {
            north: [16 - b[0], 16 - b[1], 16 - a[0], 16 - a[1]],
            south: [a[0], 16 - b[1], b[0], 16 - a[1]],
            west: [a[2], 16 - b[1], b[2], 16 - a[1]],
            east: [16 - b[2], 16 - b[1], 16 - a[2], 16 - a[1]],
            up: [a[0], a[2], b[0], b[2]], down: [a[0], 16 - b[2], b[0], 16 - a[2]],
          };
          const [u0, v0, u1, v1] = spec.uv || defaults[face];
          let uv = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
          for (let i = 0; i < (spec.rotation || 0) / 90; i++) uv.unshift(uv.pop());
          let cull = spec.cullface ? dirs[spec.cullface] : null;
          if (cull) for (const axis of ["x", "y"]) if (variant[axis]) cull = rotate(cull, axis, -variant[axis], [0, 0, 0]).map(v => Math.round(v) || 0);
          quads.push({ points, uv, cull, texture });
        }
      }
    }
    const fluid = name === "water" || name === "lava";
    if (!empty && !quads.length) {
      let shapes = block.shapes?.length ? block.shapes : [cube];
      if (fluid) {
        const level = Number(properties.level) || 0;
        shapes = [[0, 0, 0, 1, level >= 8 ? 1 : (8 - level) / 9, 1]];
      }
      for (const shape of shapes) quads.push(...boxQuads(shape));
    }
    const fullCube = block.shapes?.length === 1 && block.shapes[0].every((v, i) => v === cube[i]);
    const result = { stateId, name, quads: empty ? [] : quads, fluid,
      translucent: name === "water" || name.includes("glass"),
      opaqueCube: fullCube && !block.transparent && !empty && quads.every(quad => !quad.texture || quad.texture.opaque),
      geometry: variants.length && quads.length ? "block_model" : "block_outline" };
    this.states.set(stateId, result);
    return result;
  }
}
