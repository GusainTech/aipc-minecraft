import { createHash } from "node:crypto";

const transientFields = new Set(["count", "slot", "stackId", "displayName", "stackSize"]);
const derivedFields = ["customName", "customLore", "durabilityUsed", "enchants"];



function normalized(value, ancestors = []) {
  if (value === null) return ["null"];
  const type = typeof value;
  if (type !== "object") return [type, type === "number"
    ? Object.is(value, -0) ? "-0" : String(value) : String(value)];
  if (ancestors.includes(value)) return ["cycle", ancestors.indexOf(value)];
  const next = [...ancestors, value];
  if (ArrayBuffer.isView(value)) return [value.constructor.name,
    Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex")];
  if (value instanceof ArrayBuffer) return ["ArrayBuffer", Buffer.from(value).toString("hex")];
  if (Array.isArray(value)) return ["array", value.map(entry => normalized(entry, next))];
  if (value instanceof Map) return ["map", [...value].map(([key, entry]) =>
    [normalized(key, next), normalized(entry, next)]).sort(compare)];
  if (value instanceof Set) return ["set", [...value].map(entry => normalized(entry, next)).sort(compare)];
  return ["object", Object.keys(value).sort().map(key => [key, normalized(value[key], next)])];
}
const compare = (left, right) => {
  const a = JSON.stringify(left), b = JSON.stringify(right);
  return a < b ? -1 : a > b ? 1 : 0;
};




export function itemReference(item) {
  if (!item) return null;
  const properties = [];
  for (const key of [...new Set([...Object.keys(item), ...derivedFields])].sort()) {
    if (transientFields.has(key)) continue;
    let value;
    try { value = item[key]; } catch { continue; } // Older protocol getters may be unsupported.
    if (value === undefined && !Object.hasOwn(item, key)) continue;

    properties.push([key, ["components", "removedComponents"].includes(key) && Array.isArray(value)
      ? ["unordered", value.map(entry => normalized(entry)).sort(compare)] : normalized(value)]);
  }

  return `item:${createHash("sha256").update(JSON.stringify(properties)).digest("hex").slice(0, 32)}`;
}
