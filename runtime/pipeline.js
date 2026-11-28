import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { parseDocument, stringify } from "yaml";
import {
  atomicWrite,
  getPath,
  safeParts,
  isObject,
  promptPath,
  listFiles,
} from "./files.js";
import { matches, typeOf, inputType, acceptsType } from "./registry.js";
import { PIPELINE_FILE } from "./workspace.js";

export function parsePipeline(text) {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length)
    throw new Error(document.errors.map((error) => error.message).join("\n"));
  const pipeline = document.toJS({ maxAliasCount: 20 });
  if (!isObject(pipeline))
    throw new Error("The pipeline must be an object with a steps list.");
  return pipeline;
}
const isPipelineFile = (file) =>
  typeof file === "string" && /^(?:examples\/)?[^/\\:\0]+\.ya?ml$/i.test(file);

async function pipelinePath(root, file, { examples = null } = {}) {
  if (!isPipelineFile(file))
    throw new Error("Choose a YAML file in the project root or examples/.");

  const inExamples = file.startsWith("examples/");
  if (inExamples && !examples) throw new Error("This companion has no examples/ folder.");
  const base = inExamples ? examples : root;
  const target = path.join(base, ...(inExamples ? file.split("/").slice(1) : file.split("/")));
  const relative = path.relative(await realpath(base), await realpath(target));
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new Error("Workflow files must stay inside the project.");
  return target;
}
export async function listPipelines(root, { examples = null } = {}) {
  const files = [
    ...(await listFiles(root)),
    ...(examples ? await listFiles(examples) : []).map(
      (name) => `examples/${name}`,
    ),
  ].filter(isPipelineFile);
  return files.sort((a, b) =>
    a === PIPELINE_FILE ? -1 : b === PIPELINE_FILE ? 1 : a.localeCompare(b),
  );
}
export const readPipeline = async (root, file = PIPELINE_FILE, options = {}) =>
  parsePipeline(await readFile(await pipelinePath(root, file, options), "utf8"));
export const writePipeline = async (root, pipeline, file = PIPELINE_FILE, options = {}) =>
  atomicWrite(
    await pipelinePath(root, file, options),
    stringify(pipeline, { lineWidth: 0 }),
  );

export function promptReferences(pipeline) {
  const references = new Set();
  const visit = value => {
    if (typeof value === "string" && value.startsWith("@prompts/")) references.add(value.slice(9));
    else if (Array.isArray(value)) value.forEach(visit);
    else if (isObject(value)) Object.values(value).forEach(visit);
  };
  for (const step of pipeline.steps || [])
    for (const key of ["inputs", "task_state_updates", "memory_updates"]) visit(step[key]);
  visit(pipeline.outputs);
  return references;
}

export async function resolveValue(value, scope, root) {
  if (typeof value === "string" && value.startsWith("@"))
    return readFile(await promptPath(root, value), "utf8");
  if (typeof value === "string" && value.startsWith("$")) {
    const result = getPath(scope, value.slice(1));
    if (result === undefined)
      throw new Error(`Missing runtime value: ${value}.`);
    return structuredClone(result);
  }
  if (Array.isArray(value))
    return Promise.all(value.map((item) => resolveValue(item, scope, root)));
  if (isObject(value)) {
    const entries = [];
    for (const [key, item] of Object.entries(value)) {
      safeParts(key);
      entries.push([key, await resolveValue(item, scope, root)]);
    }
    return Object.fromEntries(entries);
  }
  return value;
}

export function renderPrompt(template, input, formatValue) {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, field) => {
    const value = getPath(input, field);
    if (formatValue) return formatValue(value, field);
    if (value == null) return "";
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  });
}

export function nextStep(step, exit) {
  return typeof step.next === "string"
    ? step.next
    : (step.next?.[exit] ?? null);
}

export function pipelineNeedsApiKey(pipeline, registry) {
  const steps = new Map((pipeline.steps || []).map((step) => [step.id, step]));
  const visited = new Set();
  const visit = (step) => {
    if (!step || visited.has(step.id)) return false;
    visited.add(step.id);
    if (registry.get(step.node)?.requiresApiKey) return true;
    const targets =
      typeof step.next === "string"
        ? [step.next]
        : Object.values(step.next || {});
    return targets.some((id) => visit(steps.get(id)));
  };
  return [...steps.values()]
    .filter((step) => registry.get(step.node)?.kind === "event")
    .some(visit);
}

export async function validatePipeline(pipeline, registry, root, scope = {}) {
  const errors = [],
    warnings = [];
  const issue = (list, step, message) =>
    list.push({ step_id: step?.id || null, message });
  if (!Array.isArray(pipeline?.steps) || !pipeline.steps.length)
    return {
      errors: [{ step_id: null, message: "Add at least one event node." }],
      warnings,
    };
  const steps = new Map();
  const parents = new Map();
  for (const step of pipeline.steps) {
    if (
      !isObject(step) ||
      typeof step.id !== "string" ||
      !/^[a-z][a-z0-9_]*$/.test(step.id) ||
      ["__proto__", "constructor", "prototype"].includes(step.id)
    ) {
      issue(
        errors,
        step,
        "Each step needs a unique ID using lowercase letters, numbers and underscores.",
      );
      continue;
    }
    if (steps.has(step.id))
      issue(errors, step, `Duplicate step ID: ${step.id}.`);
    steps.set(step.id, step);
    parents.set(step.id, new Set());
    if (!registry.has(step.node))
      issue(errors, step, `Unknown registered node: ${step.node}.`);
    if (step.inputs !== undefined && !isObject(step.inputs))
      issue(errors, step, "inputs must be an object.");
    for (const update of ["task_state_updates", "memory_updates"]) {
      if (step[update] !== undefined && !isObject(step[update]))
        issue(errors, step, `${update} must be an object.`);
    }
  }
  const edges = new Map();
  for (const step of steps.values()) {
    const definition = registry.get(step.node);
    const targets =
      typeof step.next === "string"
        ? [step.next]
        : isObject(step.next)
          ? Object.values(step.next)
          : [];
    if (
      step.next !== undefined &&
      step.next !== null &&
      typeof step.next !== "string" &&
      !isObject(step.next)
    )
      issue(
        errors,
        step,
        "next must be a step ID, an execution-output map, or null.",
      );
    if (isObject(step.next))
      for (const exit of Object.keys(step.next))
        if (definition && !definition.executionOutputs.includes(exit))
          issue(errors, step, `Unknown execution port: ${exit}.`);
    edges.set(
      step.id,
      targets.filter(
        (target) => typeof target === "string" && steps.has(target),
      ),
    );
    for (const target of targets) {
      if (target === null) continue;
      if (typeof target !== "string" || !steps.has(target))
        issue(
          errors,
          step,
          `Execution target does not exist: ${String(target)}.`,
        );
      else {
        parents.get(target).add(step.id);
        if (registry.get(steps.get(target).node)?.kind === "event")
          issue(
            errors,
            step,
            "Execution connections cannot lead into an event node.",
          );
      }
    }
  }
  const visiting = new Set(),
    visited = new Set();
  function walk(id) {
    if (visiting.has(id)) {
      issue(errors, steps.get(id), "Execution cycles are not supported.");
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const target of edges.get(id) || []) walk(target);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of steps.keys()) walk(id);
  const events = [...steps.values()].filter(
    (step) => registry.get(step.node)?.kind === "event",
  );
  if (!events.some(step => step.node === "on_play_event"))
    for (const step of steps.values())
      if (step.node === "apply_play_decision")
        issue(errors, step, "Play execution needs an on_play_event node for action results, important game changes, and recovery retries.");
  if (!events.length)
    issue(errors, null, "The pipeline needs an event node to start a flow.");
  const reachable = new Set();
  const visitReachable = (id) => {
    if (reachable.has(id)) return;
    reachable.add(id);
    for (const target of edges.get(id) || []) visitReachable(target);
  };
  for (const event of events) visitReachable(event.id);
  for (const step of steps.values())
    if (!reachable.has(step.id))
      issue(warnings, step, "This node has no execution path from an event.");

  const guaranteed = new Map();
  function ancestors(id, seen = new Set()) {
    if (guaranteed.has(id)) return guaranteed.get(id);
    if (seen.has(id)) return new Set();
    const nextSeen = new Set([...seen, id]);
    const sets = [...(parents.get(id) || [])]
      .filter((parent) => reachable.has(parent))
      .map((parent) => new Set([...ancestors(parent, nextSeen), parent]));
    const intersection = sets.length
      ? new Set(
          [...sets[0]].filter((value) => sets.every((set) => set.has(value))),
        )
      : new Set();
    guaranteed.set(id, intersection);
    return intersection;
  }
  async function check(
    value,
    step,
    expected,
    allowCurrent = false,
    ordered = true,
  ) {
    if (typeof value === "string" && value.startsWith("@")) {
      try {
        await promptPath(root, value);
      } catch (error) {
        issue(errors, step, `File reference ${value}: ${error.message}`);
      }
      if (expected && !["any", "string"].includes(inputType(expected)))
        issue(
          errors,
          step,
          `File contents are string data, expected ${inputType(expected)}.`,
        );
    } else if (typeof value === "string" && value.startsWith("$")) {
      let parts;
      try {
        parts = safeParts(value.slice(1));
      } catch (error) {
        issue(errors, step, error.message);
        return;
      }
      const [source, id, port, ...tail] = parts;
      let knownType;
      if (source === "steps") {
        const sourceDef = registry.get(steps.get(id)?.node);
        if (!sourceDef || (port && !Object.hasOwn(sourceDef.outputs, port))) {
          issue(errors, step, `Unknown data port: ${value}.`);
          return;
        }
        knownType = port ? inputType(sourceDef.outputs[port]) : "object";
        if (
          ordered &&
          reachable.has(step?.id) &&
          !(allowCurrent && id === step?.id) &&
          !ancestors(step.id).has(id)
        )
          issue(
            errors,
            step,
            `Data source ${id} is not guaranteed to run before this step.`,
          );
        if (tail.length && !["object", "array", "any"].includes(knownType))
          issue(
            errors,
            step,
            `Cannot read a field from ${value}; ${port} is ${knownType}.`,
          );
        if (tail.length) knownType = undefined;
      } else if (
        !["character", "observation", "task_state", "memory", "conversation", "play"].includes(source)
      ) {
        issue(errors, step, `Unknown runtime source: $${source}.`);
        return;
      } else {
        const resolved = getPath(scope, value.slice(1));
        if (resolved !== undefined) knownType = typeOf(resolved);
        else if (source === "character" && scope.character)
          issue(errors, step, `Unknown character field: ${value}.`);
        else if (parts.length === 1) knownType = "object";
        else
          issue(
            warnings,
            step,
            `Runtime field ${value} cannot be verified until execution.`,
          );
      }
      if (
        expected &&
        knownType &&
        inputType(expected) !== "any" &&
        knownType !== "any" &&
        !acceptsType(inputType(expected), knownType)
      )
        issue(
          errors,
          step,
          `Type mismatch: ${value} is ${knownType}; expected ${inputType(expected)}.`,
        );
    } else {
      if (expected && !matches(value, expected))
        issue(
          errors,
          step,
          `Expected ${inputType(expected)}; received ${typeOf(value)}.`,
        );
      if (Array.isArray(value))
        for (const item of value)
          await check(item, step, null, allowCurrent, ordered);
      if (isObject(value))
        for (const [key, item] of Object.entries(value)) {
          try {
            safeParts(key);
          } catch (error) {
            issue(errors, step, error.message);
          }
          await check(item, step, null, allowCurrent, ordered);
        }
    }
  }

  for (const step of steps.values()) {
    const definition = registry.get(step.node);
    if (!definition || (step.inputs !== undefined && !isObject(step.inputs)))
      continue;
    for (const [port, spec] of Object.entries(definition.inputs)) {
      if (!Object.hasOwn(step.inputs || {}, port)) {
        if (typeof spec === "object" && Object.hasOwn(spec, "default"))
          continue;
        issue(errors, step, `Input ${port} is not connected.`);
      } else await check(step.inputs[port], step, spec);
    }
    for (const port of Object.keys(step.inputs || {}))
      if (!Object.hasOwn(definition.inputs, port))
        issue(errors, step, `Undeclared input port: ${port}.`);
    for (const field of ["task_state_updates", "memory_updates"])
      if (isObject(step[field]))
        for (const [key, value] of Object.entries(step[field])) {
          try {
            safeParts(key);
          } catch (error) {
            issue(errors, step, error.message);
          }
          await check(value, step, null, true);
        }
    const prompt = step.inputs?.prompt;
    if (typeof prompt === "string") {
      let template;
      try {
        template = prompt.startsWith("@")
          ? await readFile(await promptPath(root, prompt), "utf8")
          : prompt.startsWith("$")
            ? undefined
            : prompt;
      } catch {
        /* File error is already reported. */
      }
      if (template)
        for (const field of new Set(
          [...template.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map(
            (match) => match[1],
          ),
        )) {
          if (!Object.hasOwn(step.inputs || {}, field.split(".")[0]))
            issue(
              warnings,
              step,
              `Prompt expects {{${field}}}, but its input is missing. It will render as an empty string.`,
            );
        }
    }
  }
  if (pipeline.outputs !== undefined) {
    if (!isObject(pipeline.outputs))
      issue(errors, null, "outputs must be an object.");
    else await check(pipeline.outputs, null, null, false, false);
  }
  return { errors, warnings };
}
