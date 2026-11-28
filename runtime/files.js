import {
  mkdir,
  readFile,
  writeFile,
  rename,
  readdir,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PROMPT_FOLDER, PROMPT_SUFFIX } from "./workspace.js";

export const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const clone = (value) => structuredClone(value);
const unsafe = new Set(["__proto__", "prototype", "constructor"]);

export function safeParts(value) {
  const parts = value.split(".");
  if (parts.some((part) => !part || unsafe.has(part)))
    throw new Error("Invalid data path.");
  return parts;
}

export function getPath(object, reference) {
  return safeParts(reference).reduce(
    (value, part) =>
      value != null && Object.hasOwn(Object(value), part)
        ? value[part]
        : undefined,
    object,
  );
}

export function setPath(object, reference, value) {
  const parts = safeParts(reference);
  let current = object;
  for (const part of parts.slice(0, -1)) {
    if (!isObject(current[part])) current[part] = {};
    current = current[part];
  }
  current[parts.at(-1)] = clone(value);
}

export function safeId(id) {
  if (
    typeof id !== "string" ||
    !/^[a-z][a-z0-9_-]{0,47}$/.test(id) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)
  ) {
    throw new Error(
      "Use an ID starting with a lowercase letter, followed by letters, numbers, hyphens or underscores (up to 48 characters).",
    );
  }
  return id;
}

export function promptName(name) {
  if (
    typeof name !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}\.prompt\.md$/.test(name) ||
    name.includes("..")
  )
    throw new Error(`Use a simple filename ending in ${PROMPT_SUFFIX} inside ${PROMPT_FOLDER}/.`);
  safeId(name.split(".")[0].toLowerCase());
  return name;
}

export function traceName(name) {
  if (typeof name !== "string" || !/^session-[a-zA-Z0-9-]+\.jsonl$/.test(name))
    throw new Error("Invalid session filename.");
  return name;
}

export function deletionTargets(values, validate = safeId) {
  if (!Array.isArray(values) || !values.length)
    throw new Error("Choose at least one item to delete.");
  return [...new Set(values.map(value => validate(value)))];
}

export async function promptPath(root, reference) {
  if (typeof reference !== "string" || !reference.startsWith("@prompts/"))
    throw new Error(`File references must point to @prompts/<name>${PROMPT_SUFFIX}.`);
  const file = path.join(root, PROMPT_FOLDER, promptName(reference.slice(9)));
  const resolved = await realpath(file);
  const folder = await realpath(path.join(root, PROMPT_FOLDER));
  if (path.dirname(resolved) !== folder)
    throw new Error(`Prompt file must stay inside ${PROMPT_FOLDER}/.`);
  return file;
}

export async function readJSON(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && fallback !== undefined)
      return clone(fallback);
    throw error;
  }
}

export async function atomicWrite(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, text, { mode: 0o600 });
  await rename(temp, file);
}

export const writeJSON = (file, value) =>
  atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);

export async function listFiles(folder, extension) {
  await mkdir(folder, { recursive: true });
  return (await readdir(folder, { withFileTypes: true }))
    .filter(
      (item) => item.isFile() && (!extension || item.name.endsWith(extension)),
    )
    .map((item) => item.name)
    .sort();
}

export function errorInfo(error) {
  return {
    name: error.name || "Error",
    message: error.message || String(error),
  };
}
