import { createHash } from "node:crypto";
import { decisionSchema, playDecisionSchema, compactPlayDecisionSchema } from "./llm.js";






const DATA = new Set(["enum", "const", "default", "examples", "required"]);

export function schemaStructure(schema) {
  if (Array.isArray(schema)) return schema.map(schemaStructure);
  if (!schema || typeof schema !== "object") return schema;
  const result = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "description") continue;

    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value))
      result[key] = Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, schemaStructure(entry)]));
    else result[key] = DATA.has(key) ? value : schemaStructure(value);
  }
  return result;
}


export const schemaStructureHash = schema =>
  createHash("sha256").update(JSON.stringify(schemaStructure(JSON.parse(JSON.stringify(schema))))).digest("hex");



export const GATEWAY_SCHEMA_HASHES = Object.freeze([decisionSchema, playDecisionSchema, compactPlayDecisionSchema].map(schemaStructureHash));
