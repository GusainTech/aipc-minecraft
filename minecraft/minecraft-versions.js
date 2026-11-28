import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const DEFAULT_MINECRAFT_VERSION = "1.21.6";
const compatibility = JSON.parse(readFileSync(new URL("./patches/minecraft-26.3/manifest.json", import.meta.url), "utf8"));




export const VERSION_POLICY = Object.freeze({
  edition: "java",
  families: Object.freeze(["1.20", "1.21", "26"]),
  releases_only: true,
});
const IN_SCOPE = /^(?:1\.20(?:\.\d+)?|1\.21(?:\.\d+)?|26\.\d+(?:\.\d+)?)$/;



const PLAYED = Object.freeze({
  "1.20": Object.freeze({ validation: "live_vanilla_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.20-20261030.json" }),
  "1.20.1": Object.freeze({ validation: "live_vanilla_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.20.1-20261030.json" }),
  "1.20.2": Object.freeze({ validation: "live_vanilla_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.20.2-20261030.json" }),
  "1.20.3": Object.freeze({ validation: "live_vanilla_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.20.3-20261030.json" }),
  "1.20.4": Object.freeze({ validation: "live_vanilla_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.20.4-20261030.json" }),
  "1.20.5": Object.freeze({ validation: "live_vanilla_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.20.5-20261030.json" }),
  "1.20.6": Object.freeze({ validation: "live_vanilla_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.20.6-20261030.json" }),
  "1.21.6": Object.freeze({ validation: "live_lan_validated", validation_evidence: "companion v0.5 live LAN sessions" }),
  "1.21.11": Object.freeze({ validation: "live_lan_probe",
    validation_evidence: "eval/measure/results/live-version-probe-1.21.11-20261019.json" }),
  "26.1.2": Object.freeze({ validation: "live_lan_probe",
    validation_evidence: "eval/measure/results/live-version-probe-26.1.2-20261019.json" }),
  "26.3": Object.freeze({ validation: compatibility.validation.level,
    validation_evidence: `engine/minecraft/patches/minecraft-26.3/${compatibility.validation.evidence}` }),
});




function dataVersionFor(release, releases, minecraftData) {
  const matching = name => {
    const data = minecraftData(name);
    return data && data.version.version === release.protocol ? data.version.minecraftVersion : null;
  };
  const exact = matching(release.name);
  if (exact) return exact;
  for (const other of releases)
    if (other.protocol === release.protocol && other.name !== release.name && matching(other.name)) return matching(other.name);
  return null;
}

function runnable(dataVersion, { minecraftData, prismarineChunk, prismarineBlock, physicsFeatures }, latestProtocol) {
  const data = minecraftData(dataVersion);
  if (!data || data.version.version > latestProtocol) return "beyond_mineflayer_latest";
  try { prismarineChunk(dataVersion); } catch { return "no_chunk_reader"; }
  try { prismarineBlock(dataVersion); } catch { return "no_block_registry"; }


  if (!physicsFeatures.some(feature => feature.versions.includes(data.version.majorVersion))) return "no_physics_profile";
  return null;
}

export function computeMinecraftVersions(libraries = {
  minecraftData: require("minecraft-data"),
  prismarineChunk: require("prismarine-chunk"),
  prismarineBlock: require("prismarine-block"),
  physicsFeatures: require("prismarine-physics/lib/features.json"),
  mineflayer: require("mineflayer/lib/version.js"),
}) {
  const { minecraftData, mineflayer } = libraries;
  const latestProtocol = minecraftData.versionsByMinecraftVersion.pc[mineflayer.latestSupportedVersion]?.version ?? -1;
  const seen = new Set(), releases = [];
  for (const entry of minecraftData.versions.pc) {
    if (entry.releaseType !== "release" || !IN_SCOPE.test(entry.minecraftVersion) || seen.has(entry.minecraftVersion)) continue;
    seen.add(entry.minecraftVersion);
    releases.push({ name: entry.minecraftVersion, protocol: entry.version, order: entry.dataVersion });
  }
  releases.sort((a, b) => a.protocol - b.protocol || a.order - b.order);



  const testedProtocols = new Set(mineflayer.testedVersions
    .map(name => minecraftData.versionsByMinecraftVersion.pc[name]?.version).filter(Number.isInteger));
  const rows = [], excluded = [];
  for (const release of releases) {
    const dataVersion = dataVersionFor(release, releases, minecraftData);
    const problem = dataVersion ? runnable(dataVersion, libraries, latestProtocol) : "no_matching_protocol_data";
    if (problem) { excluded.push({ version: release.name, protocol: release.protocol, reason: problem }); continue; }
    const upstream = testedProtocols.has(release.protocol);
    const played = PLAYED[release.name];


    rows.push({ version: release.name, protocol: release.protocol, data_version: dataVersion,
      status: played ? "supported" : upstream ? "compatible" : "experimental",
      upstream_tested: upstream, validation: played?.validation ?? "protocol_tests_only",
      ...(played?.validation_evidence ? { validation_evidence: played.validation_evidence } : {}),
      limitations: release.name === compatibility.version ? [...compatibility.limitations] : [] });
  }
  return { rows, excluded };
}


export function describeVersions(rows) {
  const runs = [];
  for (const row of rows) {
    const family = row.version.startsWith("1.20") ? "1.20" : row.version.startsWith("26.") ? "26" : "1.21", last = runs.at(-1);
    const shown = row.status === "experimental" ? "experimental" : "available";
    if (last && last.family === family && last.shown === shown) last.to = row.version;
    else runs.push({ family, shown, from: row.version, to: row.version });
  }
  return runs.map(run => (run.from === run.to ? run.from : `${run.from}–${run.to}`)
    + (run.shown === "experimental" ? " preview" : "")).join(", ");
}






const computed = JSON.parse(readFileSync(new URL("./minecraft-versions.json", import.meta.url), "utf8"));

export function minecraftSupport() {
  return { edition: "java", platform: "windows", default_version: DEFAULT_MINECRAFT_VERSION,
    policy: structuredClone(VERSION_POLICY), summary: describeVersions(computed.rows),
    versions: structuredClone(computed.rows), excluded: structuredClone(computed.excluded),
    status_meaning: {
      supported: "The companion has run on a real vanilla world (live sessions or the live probe), on upstream-tested libraries or on its pinned patches.",
      compatible: "Upstream-tested libraries; the companion has protocol tests but no live world session yet.",
      experimental: "Runs on the companion's pinned patches without a live world session; the libraries do not officially support it yet.",
    },
    compatibility_sources: structuredClone(compatibility.sources) };
}

export function resolveMinecraftVersion(status, rows = computed.rows) {
  const advertised = status?.version, protocol = advertised?.protocol;
  const name = typeof advertised?.name === "string" ? advertised.name.trim() : "";


  const version = rows.find(item => item.version === name);
  if (!version || version.protocol !== protocol) {
    const error = new Error(`Minecraft Java ${name || "unknown version"} (protocol ${protocol ?? "unknown"}) is not available in the companion. Available: ${describeVersions(rows)}. Snapshots and other versions are not supported.`);
    error.code = "MINECRAFT_UNSUPPORTED_VERSION";
    error.minecraft_version = name || null;
    error.minecraft_protocol = protocol ?? null;
    throw error;
  }
  return structuredClone(version);
}

export async function detectMinecraftVersion(port, { host = "127.0.0.1", timeout = 3000, ping } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Enter a LAN port between 1 and 65535.");
  const request = ping || (await import("minecraft-protocol")).default.ping;
  const status = await request({ host, port, version: DEFAULT_MINECRAFT_VERSION, closeTimeout: timeout, noPongTimeout: Math.min(timeout, 1000) });
  return resolveMinecraftVersion(status);
}
