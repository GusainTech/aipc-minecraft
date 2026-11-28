import path from "node:path";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";











export const TRACE_BLOB_KIND = "trace_blob";
export const TRACE_BLOB_REF = "$blob";


export const TRACE_BLOB_LITERAL = "$trace_literal";
export const TRACE_BLOB_TEXT = "$text";
export const TRACE_BLOB_POLICY = Object.freeze({

  min_characters: 512,


  list_characters: 4096, list_entry_characters: 100,

  text_characters: 4096, text_piece_characters: 512,
});
const sha256 = text => createHash("sha256").update(text).digest("hex");
const blobHash = text => sha256(text).slice(0, 32);
const soleKey = value => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  return keys.length === 1 ? keys[0] : null;
};
const isRef = value => soleKey(value) === TRACE_BLOB_REF && typeof value[TRACE_BLOB_REF] === "string";
const isMarker = value => [TRACE_BLOB_REF, TRACE_BLOB_LITERAL, TRACE_BLOB_TEXT].includes(soleKey(value));



const GEAR = Uint32Array.from({ length: 256 }, (_, index) => parseInt(sha256(`companion-trace-gear-${index}`).slice(0, 8), 16));
function textPieces(text, average) {
  const bits = Math.max(4, Math.round(Math.log2(average))), mask = (~0 << (32 - bits)) >>> 0;
  const minimum = average >> 2, maximum = average * 8, pieces = [];
  let start = 0, hash = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    hash = ((hash << 1) + GEAR[code & 255]) >>> 0;
    const length = index + 1 - start;

    if (code >= 0xd800 && code <= 0xdbff) continue;
    if (length >= minimum && (hash & mask) === 0 || length >= maximum) {
      pieces.push(text.slice(start, index + 1)); start = index + 1; hash = 0;
    }
  }
  if (start < text.length) pieces.push(text.slice(start));
  return pieces;
}

export class TraceBlobEncoder {
  constructor(policy = {}) {
    this.policy = { ...TRACE_BLOB_POLICY, ...policy };
    this.written = new Set();
  }


  encode(record) {
    const { min_characters: min, list_characters: listMin, list_entry_characters: entryMin,
      text_characters: textMin, text_piece_characters: pieceSize } = this.policy;
    const blobs = [], added = [];
    const store = (text) => {
      const hash = blobHash(text);
      if (!this.written.has(hash)) {
        this.written.add(hash); added.push(hash);
        blobs.push(`{"kind":"${TRACE_BLOB_KIND}","hash":"${hash}","value":${text}}`);
      }
      return { [TRACE_BLOB_REF]: hash };
    };

    const visit = (value) => {
      if (typeof value === "string") {
        if (value.length >= textMin) {
          const pieces = textPieces(value, pieceSize);
          if (pieces.length > 1) return [store(JSON.stringify({ [TRACE_BLOB_TEXT]: pieces.map(piece =>
            piece.length >= entryMin ? store(JSON.stringify(piece)) : piece) })), null];
        }
        const text = JSON.stringify(value);
        return text.length >= min ? [store(text), null] : [value, text];
      }
      if (!value || typeof value !== "object") return [value, JSON.stringify(value)];
      let encoded;
      if (Array.isArray(value)) {
        const items = value.map(visit);
        const length = items.reduce((sum, [, text]) => sum + (text?.length ?? 80), 0);
        encoded = items.map(([item, text]) => length >= listMin && text && text.length >= entryMin
          && item && typeof item === "object" ? store(text) : item);
      } else {
        encoded = {};
        for (const [key, item] of Object.entries(value)) {
          if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
          encoded[key] = visit(item)[0];
        }
        if (isMarker(value)) encoded = { [TRACE_BLOB_LITERAL]: encoded };
      }
      const text = JSON.stringify(encoded);
      return text.length >= min ? [store(text), null] : [encoded, text];
    };
    const encoded = {};
    for (const [key, item] of Object.entries(record)) {
      if (item === undefined) continue;
      encoded[key] = visit(item)[0];
    }
    return { lines: [...blobs, JSON.stringify(encoded)], added };
  }
  forget(hashes) { for (const hash of hashes) this.written.delete(hash); }
}

const BLOB_PREFIX = `{"kind":"${TRACE_BLOB_KIND}","hash":"`, HASH_LENGTH = 32, VALUE_KEY = '","value":';
export class TraceBlobDecoder {
  constructor() { this.blobs = new Map(); this.missing = new Set(); }


  line(text) {
    const start = BLOB_PREFIX.length + HASH_LENGTH;
    if (text.startsWith(BLOB_PREFIX) && text.startsWith(VALUE_KEY, start) && text.endsWith("}")) {

      this.blobs.set(text.slice(BLOB_PREFIX.length, start), text.slice(start + VALUE_KEY.length, -1));
      return null;
    }
    let record;
    try { record = JSON.parse(text); } catch { return null; }
    return this.record(record);
  }
  record(record) {
    if (record?.kind === TRACE_BLOB_KIND && typeof record.hash === "string") {
      this.blobs.set(record.hash, JSON.stringify(record.value));
      return null;
    }
    return this.resolve(record);
  }
  resolve(value) {
    if (!value || typeof value !== "object") return value;
    if (isRef(value)) {
      const text = this.blobs.get(value[TRACE_BLOB_REF]);
      if (text === undefined) { this.missing.add(value[TRACE_BLOB_REF]); return value; }
      return this.resolve(JSON.parse(text));
    }
    if (Array.isArray(value)) return value.map(item => this.resolve(item));
    if (soleKey(value) === TRACE_BLOB_TEXT && Array.isArray(value[TRACE_BLOB_TEXT]))
      return value[TRACE_BLOB_TEXT].map(piece => this.resolve(piece)).join("");
    const source = soleKey(value) === TRACE_BLOB_LITERAL && soleKey(value[TRACE_BLOB_LITERAL]) ? value[TRACE_BLOB_LITERAL] : value;
    const result = {};
    for (const [key, item] of Object.entries(source)) result[key] = this.resolve(item);
    return result;
  }
}


export function decodeTraceText(text) {
  const decoder = new TraceBlobDecoder(), records = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const record = decoder.line(line);
    if (record) records.push(record);
  }
  return records;
}


export async function* readTraceRecords(file) {
  const decoder = new TraceBlobDecoder();
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const record = decoder.line(line);
    if (record) yield record;
  }
}

export async function readTrace(file) {
  const records = [];
  for await (const record of readTraceRecords(file)) records.push(record);
  return records;
}




export function requestPromptText(request) {
  const text = content => typeof content === "string" ? content
    : Array.isArray(content) ? content.map(part => typeof part === "string" ? part : part?.text ?? "").join("") : "";
  if (!request || typeof request !== "object") return null;
  if (typeof request.input === "string") return request.input;
  if (Array.isArray(request.input)) return request.input.map(message => text(message?.content)).join("");
  if (Array.isArray(request.contents)) return request.contents.map(message => text(message?.parts)).join("");
  if (Array.isArray(request.messages)) return request.messages.map(message => text(message?.content)).join("");
  return null;
}

export function llmRequestPrompt(record) {
  return typeof record?.prompt === "string" ? record.prompt : requestPromptText(record?.request);
}



export const DECISION_INPUT_SHARED = Object.freeze([["prompt"], ["character"], ["play", "catalog"]]);
export const DECISION_INPUT_SHARED_FOLDER = "shared";

export function shareDecisionInput(payload) {
  const shared = [];
  let result = payload;
  for (const keys of DECISION_INPUT_SHARED) {
    const parent = keys.slice(0, -1).reduce((value, key) => value?.[key], result), key = keys.at(-1);
    if (!parent || typeof parent !== "object" || parent[key] == null || typeof parent[key] !== "object" && typeof parent[key] !== "string") continue;
    const text = JSON.stringify(parent[key]);
    if (text.length < TRACE_BLOB_POLICY.min_characters) continue;
    const hash = blobHash(text);
    shared.push({ hash, text });

    const copy = value => ({ ...value });
    result = copy(result);
    let holder = result;
    for (const step of keys.slice(0, -1)) { holder[step] = copy(holder[step]); holder = holder[step]; }
    holder[key] = { [TRACE_BLOB_REF]: hash };
  }
  return { value: result, shared };
}

export async function resolveDecisionInput(value, folder) {
  for (const keys of DECISION_INPUT_SHARED) {
    const parent = keys.slice(0, -1).reduce((item, key) => item?.[key], value), key = keys.at(-1);
    if (!isRef(parent?.[key])) continue;
    const hash = parent[key][TRACE_BLOB_REF];
    if (!/^[a-f0-9]{32}$/.test(hash)) throw new Error("Invalid shared decision input reference.");
    parent[key] = JSON.parse(await readFile(path.join(folder, DECISION_INPUT_SHARED_FOLDER, `${hash}.json`), "utf8"));
  }
  return value;
}


export async function readDecisionInput(folder, id) {
  return resolveDecisionInput(JSON.parse(await readFile(path.join(folder, `${id}.json`), "utf8")), folder);
}
