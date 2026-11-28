

export const CONTEXT_FORMATS = ["full", "compact"];
export const COMPACT_CONTEXT_NOTICE = "Memory tables use companion_tables_v1: columns maps a table name to ordered field names; {\"$row\":[tableName,...values]} is one object with those fields, including nested rows. Arrays retain their original order. {\"$text\":n} refers to texts[n]. {\"$literal\":object} escapes an original object with a reserved key. Read the expanded records exactly as if they had arrived in their original form. No records or values were omitted.";
const reserved = new Set(["$row", "$text", "$literal"]);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const serializedSize = value => JSON.stringify(value).length;

export function compactContext(value) {
  if (!isObject(value) && !Array.isArray(value)) return value;


  const canonical = JSON.parse(JSON.stringify(value));
  const shapes = new Map(), texts = new Map();
  const inspect = (item, label = "record") => {
    if (typeof item === "string" && item.length >= 100) texts.set(item, (texts.get(item) || 0) + 1);
    else if (Array.isArray(item)) item.forEach(child => inspect(child, label));
    else if (isObject(item)) {
      const keys = Object.keys(item), signature = JSON.stringify(keys);
      const shape = shapes.get(signature) || { keys, count: 0, label };
      shape.count++; shapes.set(signature, shape);
      for (const [key, child] of Object.entries(item)) inspect(child, key);
    }
  };
  inspect(canonical);
  const columns = Object.create(null), selected = new Map(), labels = new Map();
  for (const [signature, shape] of shapes) {


    const saving = shape.count * (signature.length - 18) - signature.length - 40;
    if (shape.count < 3 || shape.keys.length < 2 || saving < 80) continue;
    const base = shape.label.replace(/[^a-zA-Z0-9_]/g, "") || "record";
    let count = (labels.get(base) || 0) + 1;
    let name = count === 1 ? base : `${base}_${count}`;
    while (Object.hasOwn(columns, name)) name = `${base}_${++count}`;
    labels.set(base, count);
    columns[name] = shape.keys; selected.set(signature, name);
  }
  const sharedTexts = [...texts].filter(([text, count]) => count >= 3 && (count - 1) * text.length > count * 18 + 40).map(([text]) => text);
  const textIndices = new Map(sharedTexts.map((text, index) => [text, index]));
  const encode = item => {
    if (typeof item === "string" && textIndices.has(item)) return { $text: textIndices.get(item) };
    if (Array.isArray(item)) return item.map(encode);
    if (!isObject(item)) return item;
    const table = selected.get(JSON.stringify(Object.keys(item)));
    if (table) return { $row: [table, ...Object.values(item).map(encode)] };
    const object = Object.fromEntries(Object.entries(item).map(([key, child]) => [key, encode(child)]));
    return Object.keys(item).some(key => reserved.has(key)) ? { $literal: object } : object;
  };
  const compact = { encoding: "companion_tables_v1", columns, ...(sharedTexts.length ? { texts: sharedTexts } : {}), data: encode(canonical) };
  return serializedSize(compact) + 80 < serializedSize(value) ? compact : value;
}



export function expandContext(value) {
  if (value?.encoding !== "companion_tables_v1") return value;
  const object = item => Object.fromEntries(Object.entries(item).map(([key, child]) => [key, decode(child)]));
  const decode = item => {
    if (Array.isArray(item)) return item.map(decode);
    if (!isObject(item)) return item;
    if (Object.hasOwn(item, "$literal")) return object(item.$literal);
    if (Object.hasOwn(item, "$text")) {
      if (!Number.isInteger(item.$text) || typeof value.texts?.[item.$text] !== "string") throw new Error("Invalid compact memory text reference.");
      return value.texts[item.$text];
    }
    if (Object.hasOwn(item, "$row")) {
      const [name, ...values] = item.$row;
      const keys = value.columns?.[name];
      if (!Array.isArray(keys) || keys.length !== values.length) throw new Error("Invalid compact memory row.");
      return Object.fromEntries(keys.map((key, index) => [key, decode(values[index])]));
    }
    return object(item);
  };
  return decode(value.data);
}

export function contextFormat(input) {
  const format = input.context_format ?? "full";
  if (!CONTEXT_FORMATS.includes(format)) throw new Error(`Context format must be one of: ${CONTEXT_FORMATS.join(", ")}.`);
  return format;
}
