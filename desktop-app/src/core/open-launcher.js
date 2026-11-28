// Opening the official Minecraft Launcher (docs/multiplayer-launch-plan.md 2.5): a player who joins a friend's world
// with no game open gets the world first in Multiplayer, and the launcher opens so they only press Play. The
// Microsoft Store launcher (package Microsoft.4297127D64EC6, app Minecraft) opens by its app id through explorer.exe
// (it exits with 1 even when the launcher opens); the older launcher opens by its path. Nothing is installed or
// changed, and an open launcher only comes to the front.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const STORE_LAUNCHER_FAMILY = 'Microsoft.4297127D64EC6_8wekyb3d8bbwe';
export const STORE_LAUNCHER_APP = `${STORE_LAUNCHER_FAMILY}!Minecraft`;

/**
 * How to open the official launcher on this PC, or null: the Store launcher when its package folder is in this
 * Windows user's LocalAppData\Packages, else MinecraftLauncher.exe in Program Files (x86) or Program Files.
 * @param {object} [options] Options.
 * @param {Record<string, string|undefined>} [options.env] Environment (LOCALAPPDATA, SystemRoot, ProgramFiles(x86), ProgramFiles).
 * @param {Function} [options.exists] fs.existsSync replacement.
 * @returns {{ kind: 'store'|'legacy', file: string, args: string[] } | null}
 */
export function launcherCommand({ env = process.env, exists = fs.existsSync } = {}) {
    const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
    if (env.LOCALAPPDATA && systemRoot && exists(path.join(env.LOCALAPPDATA, 'Packages', STORE_LAUNCHER_FAMILY))) {
        return { kind: 'store', file: path.join(systemRoot, 'explorer.exe'), args: [`shell:AppsFolder\\${STORE_LAUNCHER_APP}`] };
    }
    for (const root of [env['ProgramFiles(x86)'], env.ProgramFiles]) {
        const file = root ? path.join(root, 'Minecraft Launcher', 'MinecraftLauncher.exe') : null;
        if (file && exists(file)) return { kind: 'legacy', file, args: [] };
    }
    return null;
}

/**
 * Opens the official launcher. Answers which one ('store' or 'legacy'), or null when this PC has none or it could
 * not be started.
 * @param {object} [options] launcherCommand's options and spawnImpl (child_process.spawn replacement).
 */
export function openLauncher({ env, exists, spawnImpl = spawn } = {}) {
    const command = launcherCommand({ env, exists });
    if (!command) return null;
    try {
        const child = spawnImpl(command.file, command.args, { detached: true, stdio: 'ignore' });
        child?.on?.('error', () => {});
        child?.unref?.();
        return command.kind;
    } catch {
        return null;
    }
}
