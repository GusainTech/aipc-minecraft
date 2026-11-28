









import { createHash } from "node:crypto";

const SHA256 = /^[0-9a-f]{64}$/;
const NAME = /^[A-Za-z0-9_]{1,16}$/;
export const MAX_OTHER_AROS = 16;

/**
 * A roles report checked: { owner_sha256: 64 lowercase hex or null, aros: Minecraft names, inviter_sha256: 64 lowercase
 * hex or null }. Anything else is no roles.
 */
export function normalizeWorldRoles(roles) {
  if (!roles || typeof roles !== "object") return null;
  const owner = typeof roles.owner_sha256 === "string" && SHA256.test(roles.owner_sha256) ? roles.owner_sha256 : null;
  const inviter = typeof roles.inviter_sha256 === "string" && SHA256.test(roles.inviter_sha256) ? roles.inviter_sha256 : null;
  const aros = [];
  for (const name of Array.isArray(roles.aros) ? roles.aros : []) {
    if (typeof name !== "string" || !NAME.test(name) || aros.some((known) => known.toLowerCase() === name.toLowerCase())) continue;
    aros.push(name);
    if (aros.length === MAX_OTHER_AROS) break;
  }
  return owner || aros.length || inviter ? { owner_sha256: owner, aros, inviter_sha256: inviter } : null;
}

/** Whether a player is another person's Aro by a checked roles report. */
export function isOtherAro(name, roles) {
  return typeof name === "string" && Boolean(roles?.aros?.some((aro) => aro.toLowerCase() === name.toLowerCase()));
}

const hashName = (name) => createHash("sha256").update(name.toLowerCase(), "utf8").digest("hex");

/** Whether a player is the world owner by a checked roles report (the hash of their name, any letter case). */
export function isWorldOwner(name, roles) {
  return typeof name === "string" && /^[A-Za-z0-9_]{1,16}$/.test(name) && Boolean(roles?.owner_sha256) && hashName(name) === roles.owner_sha256;
}

/** The online player who invited this companion by a checked roles report (any letter case), or null when unknown or offline. */
export function invitedBy(names, roles) {
  if (!roles?.inviter_sha256 || !Array.isArray(names)) return null;
  return names.find((name) => typeof name === "string" && NAME.test(name) && hashName(name) === roles.inviter_sha256) ?? null;
}

/**
 * The roles of the online players (not this companion): { world_owner?, other_aros? }, or null when no
 * online player has a known role. Minecraft names are case-insensitive, as the Helper's hash is.
 */
export function playerRoles(names, roles) {
  if (!roles || !Array.isArray(names) || !names.length) return null;
  const owner = roles.owner_sha256 ? names.find((name) => hashName(name) === roles.owner_sha256) ?? null : null;
  const aros = names.filter((name) => name !== owner && roles.aros.some((aro) => aro.toLowerCase() === name.toLowerCase()));
  if (!owner && !aros.length) return null;
  return { ...(owner ? { world_owner: owner } : {}), ...(aros.length ? { other_aros: aros } : {}) };
}
