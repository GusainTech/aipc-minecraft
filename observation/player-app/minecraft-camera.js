import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { minecraftDirectory } from "../../minecraft/player-app/minecraft-block-models.js";
import { DEFAULT_CAMERA } from "./block-visibility.js";

const execute = promisify(execFile);
const windowSizeScript = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class AroViewport { [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; } [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; } [StructLayout(LayoutKind.Sequential)] public struct Placement { public int Length,Flags,Show; public Point Min,Max; public Rect Normal; } [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out Rect rect); [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hWnd, ref Placement placement); [DllImport("user32.dll")] public static extern uint GetWindowLong(IntPtr hWnd,int index); [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool AdjustWindowRectExForDpi(ref Rect rect,uint style,bool menu,uint exStyle,uint dpi); }'
$gameWindow = Get-Process javaw -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like 'Minecraft*' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($gameWindow) {
  $gameRect = New-Object AroViewport+Rect
  [void][AroViewport]::GetClientRect($gameWindow.MainWindowHandle, [ref]$gameRect)
  if ($gameRect.Right -le 0 -or $gameRect.Bottom -le 0) {
    $gamePlacement = New-Object AroViewport+Placement
    $gamePlacement.Length = [Runtime.InteropServices.Marshal]::SizeOf($gamePlacement)
    if ([AroViewport]::GetWindowPlacement($gameWindow.MainWindowHandle,[ref]$gamePlacement)) {
      $gameBorder = New-Object AroViewport+Rect
      [void][AroViewport]::AdjustWindowRectExForDpi([ref]$gameBorder,[AroViewport]::GetWindowLong($gameWindow.MainWindowHandle,-16),$false,[AroViewport]::GetWindowLong($gameWindow.MainWindowHandle,-20),[AroViewport]::GetDpiForWindow($gameWindow.MainWindowHandle))
      $gameRect.Right = $gamePlacement.Normal.Right - $gamePlacement.Normal.Left - ($gameBorder.Right - $gameBorder.Left)
      $gameRect.Bottom = $gamePlacement.Normal.Bottom - $gamePlacement.Normal.Top - ($gameBorder.Bottom - $gameBorder.Top)
    }
  }
  @{width=$gameRect.Right;height=$gameRect.Bottom} | ConvertTo-Json -Compress
}
`;

export async function readMinecraftCamera({ optionsPath = path.join(minecraftDirectory(), "options.txt"), readWindow = true } = {}) {
  const camera = { ...DEFAULT_CAMERA };
  try {
    const options = Object.fromEntries((await fs.readFile(optionsPath, "utf8")).split(/\r?\n/).map(line => {
      const split = line.indexOf(":"); return [line.slice(0, split), line.slice(split + 1)];
    }));
    const fov = Number(options.fov), distance = Number(options.renderDistance);
    if (Number.isFinite(fov) && fov >= -1 && fov <= 1) camera.vertical_fov_degrees = 70 + 40 * fov;
    if (Number.isInteger(distance) && distance > 0) camera.render_distance_chunks = Math.min(32, distance);


    const cloudRange = Number(options.cloudRange);
    camera.far_clip_blocks = Math.max(camera.render_distance_chunks * 64,
      Number.isInteger(cloudRange) && cloudRange > 0 ? cloudRange * 16 : 0);
    const w = Number(options.overrideWidth), h = Number(options.overrideHeight);
    if (w > 0 && h > 0) { camera.width = w; camera.height = h; }
  } catch { /* Use the standard vanilla camera when no saved options exist. */ }
  if (readWindow && process.platform === "win32") {
    try {
      const { stdout } = await execute("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(windowSizeScript, "utf16le").toString("base64")],
        { timeout: 4000, windowsHide: true });
      const size = JSON.parse(stdout.trim());
      if (size.width > 0 && size.height > 0) Object.assign(camera, size);
    } catch { /* A minimized/closed client has no readable viewport. */ }
  }
  return camera;
}
