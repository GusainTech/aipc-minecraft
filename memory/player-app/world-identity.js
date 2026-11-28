import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { minecraftDirectory } from "../../minecraft/player-app/minecraft-block-models.js";
import { readJSON, writeJSON, safeId } from "../../runtime/files.js";

const execute = promisify(execFile);



export async function inspectLocalWorlds(port, { run = execute, directory = minecraftDirectory() } = {}) {
  if (process.platform !== "win32") return { candidates: [], reason: "Automatic world detection is available on Windows." };
  const script = `
$targetPort = ${Number(port)}
$defaultGameDirectory = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(directory).toString("base64")}'))
$owner = Get-NetTCPConnection -LocalPort $targetPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess
$gameDirectory = $defaultGameDirectory
if ($owner) {
  $gameProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$owner" -ErrorAction SilentlyContinue
  if ($gameProcess.Name -notin @('java.exe', 'javaw.exe')) { $owner = $null }
  $gameCommand = $gameProcess.CommandLine
  if ($gameCommand -match '--gameDir\\s+(?:"([^"]+)"|([^\\s]+))') {
    $gameDirectory = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
  }
}
$rows = @()
foreach ($save in @(Get-ChildItem -LiteralPath (Join-Path $gameDirectory 'saves') -Directory -ErrorAction SilentlyContinue)) {
  if (!(Test-Path -LiteralPath (Join-Path $save.FullName 'level.dat'))) { continue }
  $locked = $false
  $lockFile = $null
  try {
    $lockFile = [IO.File]::Open((Join-Path $save.FullName 'session.lock'), [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)
    $lockFile.Lock(0, 1)
    $lockFile.Unlock(0, 1)
  } catch {
    $nativeCode = $_.Exception.GetBaseException().HResult -band 65535
    $locked = $nativeCode -in @(32, 33)
  } finally { if ($lockFile) { $lockFile.Dispose() } }
  $rows += @{name=$save.Name; save_path=$save.FullName; active=$locked}
}
@{owner_found=[bool]$owner; directory=$gameDirectory; candidates=$rows} | ConvertTo-Json -Depth 4 -Compress
`;
  try {
    const { stdout } = await run("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
      "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { timeout: 15000, windowsHide: true });
    const result = JSON.parse(stdout.trim());
    const active = result.candidates.filter(candidate => candidate.active);
    return { ...result, detected: result.owner_found && active.length === 1 ? active[0] : null };
  } catch {
    return { candidates: [], detected: null, reason: "Choose the Minecraft world for this connection." };
  }
}

export class WorldRegistry {
  constructor(root, { inspect = inspectLocalWorlds } = {}) {
    this.file = path.join(root, "data", "worlds.json");
    this.inspect = inspect;
  }
  async list() { return readJSON(this.file, []); }
  async register(name, savePath = null) {
    const worlds = await this.list();
    const normalized = savePath ? path.resolve(savePath).toLowerCase() : null;
    const existing = normalized && worlds.find(world => world.save_path?.toLowerCase() === normalized);
    if (existing) return existing;
    if (!String(name || "").trim()) throw new Error("Enter a world name.");
    const world = { id: "w" + (Math.max(0, ...worlds.map(item => Number(item.id.slice(1)) || 0)) + 1),
      name: String(name).trim().slice(0, 120), save_path: savePath ? path.resolve(savePath) : null };
    await writeJSON(this.file, [...worlds, world]);
    return world;
  }
  async options(port) {
    const result = await this.inspect(port);
    const worlds = await this.list();
    return { worlds, candidates: result.candidates || [], detected: result.detected || null, reason: result.reason || null };
  }
  async resolve(port, selected) {
    if (selected) {
      safeId(selected);
      const world = (await this.list()).find(item => item.id === selected);
      if (!world) throw new Error("World not found.");
      return { ...world, identification: "selected" };
    }
    const options = await this.options(port);
    if (options.detected) return { ...await this.register(options.detected.name, options.detected.save_path), identification: "automatic" };
    throw Object.assign(new Error("Choose the Minecraft world before inviting."), {
      statusCode: 409, world_selection: options,
    });
  }
}
