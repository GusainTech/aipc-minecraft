import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isObject } from "./files.js";
import { NODE_SUFFIX, NOT_NODE_FOLDERS } from "./workspace.js";

export function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}
export const inputType = (spec) =>
  typeof spec === "string" ? spec : spec.type;
export const acceptsType = (expected, actual) =>
  expected === "any" ||
  actual === "any" ||
  actual.split("|").every((part) => expected.split("|").includes(part));
export function matches(value, spec) {
  return (
    inputType(spec) === "any" ||
    inputType(spec).split("|").includes(typeOf(value))
  );
}

async function nodeFiles(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!NOT_NODE_FOLDERS.has(entry.name) && !entry.name.startsWith("."))
        found.push(...(await nodeFiles(path.join(folder, entry.name))));
    } else if (entry.name.endsWith(NODE_SUFFIX)) found.push(path.join(folder, entry.name));
  }
  return found;
}


export async function discoverNodes(folders) {
  const registry = new Map();
  const files = (await Promise.all([folders].flat().map(nodeFiles))).flat()
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
  for (const full of files) {
    const modified = (await stat(full)).mtimeMs;
    const module = await import(
      `${pathToFileURL(full).href}?version=${modified}`
    );
    for (const [name, definition] of Object.entries(module)) {
      if (!isObject(definition) || !["event", "task"].includes(definition.kind))
        continue;
      if (!/^[a-z][a-z0-9_]*$/.test(name) || registry.has(name))
        throw new Error(`Invalid or duplicate node export: ${name}.`);
      if (
        !isObject(definition.inputs) ||
        !isObject(definition.outputs) ||
        !Array.isArray(definition.executionOutputs) ||
        !definition.executionOutputs.length
      )
        throw new Error(
          `Node ${name} needs inputs, outputs and executionOutputs.`,
        );
      for (const [port, spec] of Object.entries({
        ...definition.inputs,
        ...definition.outputs,
      })) {
        if (
          !/^[a-z][a-z0-9_]*$/.test(port) ||
          !/^(any|string|number|boolean|object|array|null)(\|(string|number|boolean|object|array|null))*$/.test(
            inputType(spec) || "",
          )
        )
          throw new Error(`Invalid port ${name}.${port}.`);
      }
      if (
        definition.executionOutputs.some(
          (exit) => typeof exit !== "string" || !exit,
        ) ||
        new Set(definition.executionOutputs).size !==
          definition.executionOutputs.length
      )
        throw new Error(`Invalid execution outputs for ${name}.`);
      if (
        typeof definition[definition.kind === "event" ? "subscribe" : "run"] !==
        "function"
      )
        throw new Error(
          `Node ${name} needs its ${definition.kind === "event" ? "subscribe" : "run"} function.`,
        );
      registry.set(name, definition);
    }
  }
  return registry;
}

export function publicNodes(registry) {
  return Object.fromEntries(
    [...registry].map(([name, def]) => [
      name,
      {
        name,
        label: def.label || name,
        description: def.description || "",
        kind: def.kind,
        inputs: def.inputs,
        outputs: def.outputs,
        executionOutputs: def.executionOutputs,
        color: def.color || "neutral",
        requiresApiKey: Boolean(def.requiresApiKey),
        runtimePolicies: def.runtimePolicies || [],
        eventBehavior: { coalesce: Boolean(def.coalesce), snapshotInputs: def.snapshotInputs || ["conversation"],
          consumesPendingAtNext: Boolean(def.consumesPendingAtNext) },
      },
    ]),
  );
}

export function validateResult(definition, result) {
  if (!isObject(result) || !isObject(result.data))
    throw new Error("Node must return { data: object, exit: string }.");
  if (!definition.executionOutputs.includes(result.exit))
    throw new Error(`Unknown execution output: ${result.exit}.`);
  for (const [port, type] of Object.entries(definition.outputs)) {
    if (!matches(result.data[port], type))
      throw new Error(
        `Output ${port} must be ${inputType(type)}; received ${typeOf(result.data[port])}.`,
      );
  }
  for (const port of Object.keys(result.data))
    if (!Object.hasOwn(definition.outputs, port))
      throw new Error(`Undeclared output: ${port}.`);
}
