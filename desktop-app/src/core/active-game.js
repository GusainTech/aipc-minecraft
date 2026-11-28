import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OS_ENV_KEYS, pickEnv } from './child-env.js';

// The game's working folder, read from its process parameters (PEB, CurrentDirectory): every launcher starts
// the game in its game folder, and Prism and MultiMC pass --gameDir on stdin only (owner request 2026-10-28:
// any launcher). Read-only (query and memory-read rights on a same-user process); Java cannot change it.
const CWD_TYPE = [
    'using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Text;',
    'public static class AroProcCwd {',
    ' [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int c, byte[] i, int l, out int r);',
    ' [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int a, bool i, int p);',
    ' [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadProcessMemory(IntPtr h, IntPtr a, byte[] b, IntPtr s, out IntPtr r);',
    ' [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);',
    ' [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsWow64Process(IntPtr h, out bool w);',
    ' static byte[] Read(IntPtr h, long a, int n) { byte[] b = new byte[n]; IntPtr g;',
    '  if (!ReadProcessMemory(h, new IntPtr(a), b, new IntPtr(n), out g) || g.ToInt64() != n) throw new Win32Exception(); return b; }',
    ' public static string Get(int pid) {',
    '  if (IntPtr.Size != 8) return null;',
    '  IntPtr h = OpenProcess(0x1000 | 0x0010, false, pid); if (h == IntPtr.Zero) return null;',
    '  try { bool w; int r; if (!IsWow64Process(h, out w)) w = false;',
    '   if (w) { byte[] p = new byte[8]; if (NtQueryInformationProcess(h, 26, p, 8, out r) != 0) return null;',
    '    long pp = BitConverter.ToUInt32(Read(h, BitConverter.ToInt64(p, 0) + 0x10, 4), 0); byte[] u = Read(h, pp + 0x24, 8);',
    '    return Encoding.Unicode.GetString(Read(h, BitConverter.ToUInt32(u, 4), BitConverter.ToUInt16(u, 0))); }',
    '   byte[] b = new byte[48]; if (NtQueryInformationProcess(h, 0, b, 48, out r) != 0) return null;',
    '   long q = BitConverter.ToInt64(Read(h, BitConverter.ToInt64(b, 8) + 0x20, 8), 0); byte[] s = Read(h, q + 0x38, 16);',
    '   return Encoding.Unicode.GetString(Read(h, BitConverter.ToInt64(s, 8), BitConverter.ToUInt16(s, 0)));',
    '  } finally { CloseHandle(h); } } }'
].join(' ');

// The command is fixed. Only a validated decimal PID enters its private environment. AnsiCodePage is the
// system code page, in which Java on Windows reads argument files. The working folder is read only when the
// command line carries no --gameDir (the same test as workingFolderSource): a game from the official launcher
// never runs the memory read, and its result would not be used anyway.
export const GAME_DIR_ON_COMMAND_LINE = String.raw`(^|\s)"?--gameDir\b`;
export const PROCESS_QUERY = '$p = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $env:COMPANION_GAME_PID); $cwd = $null; '
    + `if ($p -and $p.CommandLine -and $p.CommandLine -cnotmatch '${GAME_DIR_ON_COMMAND_LINE}') { `
    + `try { Add-Type -TypeDefinition '${CWD_TYPE}'; $cwd = [AroProcCwd]::Get([int]$env:COMPANION_GAME_PID) } catch { } }; `
    + '$p | Select-Object ProcessId,Name,CommandLine,'
    + " @{Name='CreatedAt';Expression={ if ($_.CreationDate) { [string]$_.CreationDate.ToFileTimeUtc() } else { $null } }},"
    + " @{Name='AnsiCodePage';Expression={ [int][System.Text.Encoding]::Default.CodePage }},"
    + " @{Name='Cwd';Expression={ $cwd }}"
    + ' | ConvertTo-Json -Compress';

// Windows argv quoting: backslashes are literal except directly before a quote.
// Keep the token array private: a game launch can contain account credentials.
function windowsArguments(commandLine) {
    if (typeof commandLine !== 'string' || commandLine.length > 65536 || /[\r\n\0]/.test(commandLine)) return null;
    const values = [];
    let value = '', quoted = false, started = false;
    const token = () => {
        if (!started) return;
        values.push(value);
        value = ''; started = false;
    };
    for (let i = 0; i < commandLine.length; i += 1) {
        const char = commandLine[i];
        if (!quoted && /[\t ]/.test(char)) { token(); continue; }
        started = true;
        if (char === '\\') {
            let count = 1;
            while (commandLine[i + count] === '\\') count += 1;
            if (commandLine[i + count] === '"') {
                value += '\\'.repeat(Math.floor(count / 2));
                if (count % 2) value += '"'; else quoted = !quoted;
                i += count;
            } else { value += '\\'.repeat(count); i += count - 1; }
        } else if (char === '"') {
            if (quoted && commandLine[i + 1] === '"') { value += '"'; i += 1; }
            else quoted = !quoted;
        }
        else value += char;
    }
    token();
    return quoted ? null : values;
}

export function gameDirectoryArgument(commandLine) {
    const values = windowsArguments(commandLine);
    return values ? gameDirectoryIn(values) : null;
}

// Java argument files (`java @file`), as the JDK launcher reads them (libjli args.c; checked against
// JDK 21 and 25). Arguments are separated by whitespace; ' or " quote, and quotes may join parts of one
// argument; a backslash is literal outside quotes and escapes the next character inside them (\n \r \t \f,
// a line break continues the argument); # at the start of an argument comments out the rest of the line.
// Three forms give no arguments here: a # inside an argument (the JDK keeps or drops the part before it
// depending on its read buffer), a quote left open at the end, and a byte order mark (Java fails on it).
const ARGUMENT_FILE_SPACE = new Set([' ', '\t', '\n', '\r', '\f']);
const ARGUMENT_FILE_ESCAPES = { n: '\n', r: '\r', t: '\t', f: '\f' };

export function argumentFileArguments(text) {
    if (typeof text !== 'string' || text.startsWith('\uFEFF')) return null;
    const values = [];
    let value = '', started = false, quote = null;
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (quote) {
            if (char === quote) { quote = null; continue; }
            if (char !== '\\') { value += char; continue; }
            i += 1;
            if (i >= text.length) return null;
            if (text[i] === '\r' || text[i] === '\n') {
                if (text[i] === '\r' && text[i + 1] === '\n') i += 1;
                while (text[i + 1] === ' ' || text[i + 1] === '\t' || text[i + 1] === '\f') i += 1;
            } else value += ARGUMENT_FILE_ESCAPES[text[i]] ?? text[i];
            continue;
        }
        if (ARGUMENT_FILE_SPACE.has(char)) {
            if (started) { values.push(value); value = ''; started = false; }
        } else if (char === '#') {
            if (started) return null;
            while (i + 1 < text.length && text[i + 1] !== '\n' && text[i + 1] !== '\r') i += 1;
        } else {
            started = true;
            if (char === '"' || char === '\'') quote = char; else value += char;
        }
    }
    if (quote) return null;
    if (started) values.push(value);
    return values;
}

// Launcher options whose value is the next argument, and those whose next argument is the main jar or module
// (JDK java.c). The launcher expands @files only before the main class and stops at --disable-@files.
const LAUNCHER_VALUE_OPTIONS = new Set(['-cp', '-classpath', '--class-path', '-p', '--module-path',
    '--upgrade-module-path', '--add-modules', '--enable-native-access', '--limit-modules', '--add-exports',
    '--add-opens', '--add-reads', '--patch-module', '--source', '-d', '--describe-module']);
const LAUNCHER_MAIN_OPTIONS = new Set(['-jar', '-m', '--module']);
const MAX_ARGUMENT_FILES = 8;

/**
 * The game folder of a command line whose arguments may sit in argument files. Each @file before the main
 * class is read with readArgumentFile(path) -> text or null; a relative path (the game's working folder is
 * unknown), an unreadable file or any doubt gives null. The arguments stay inside this function.
 * @param {string} commandLine
 * @param {{ readArgumentFile: (file: string) => Promise<string|null> }} options
 * @returns {Promise<string|null>}
 */
export async function gameDirectoryWithArgumentFiles(commandLine, options) {
    const values = await gameArgumentsWithArgumentFiles(commandLine, options);
    return values ? gameDirectoryIn(values) : null;
}

// The arguments of a command line with each @file before the main class expanded, or null on any doubt.
// Private to this module: callers get only what is derived from them.
async function gameArgumentsWithArgumentFiles(commandLine, { readArgumentFile }) {
    const values = windowsArguments(commandLine);
    if (!values) return null;
    const expanded = values.slice(0, 1);
    let main = false, expectValue = false, expectMain = false, expand = true, files = 0;
    const visit = (value) => {
        expanded.push(value);
        if (main) return;
        if (expectMain || (!expectValue && !value.startsWith('-'))) { main = true; return; }
        if (expectValue) { expectValue = false; return; }
        if (value === '--disable-@files') expand = false;
        else if (LAUNCHER_MAIN_OPTIONS.has(value)) expectMain = true;
        else if (LAUNCHER_VALUE_OPTIONS.has(value)) expectValue = true;
    };
    for (const value of values.slice(1)) {
        if (main || !expand || !value.startsWith('@')) { visit(value); continue; }
        if (value.startsWith('@@')) { visit(value.slice(1)); continue; }
        const file = value.slice(1);
        if (++files > MAX_ARGUMENT_FILES || !isGameDirectoryPath(file)) return null;
        const inner = argumentFileArguments(await readArgumentFile(path.win32.normalize(file)));
        if (!inner) return null;
        for (const item of inner) visit(item);
    }
    return main ? expanded : null;
}

// Where the running game's Minecraft client jar may lie, for Aro's view (src/core/game-jar.js turns this into
// the places to look): the classpath entries that are a client jar (a version folder's own jar
// <root>\versions\<id>\<id>.jar, or Prism's and MultiMC's minecraft-<version>-client.jar library), and the
// launcher folders such a jar sits in: the one holding the classpath's libraries, the one holding --assetsDir,
// for a Prism or MultiMC instance (<root>\instances\<name>\.minecraft) its root, and the game folder. Paths
// only, each a safe absolute path; every other argument stays in this module.
const CLASSPATH_OPTIONS = new Set(['-cp', '-classpath', '--class-path']);
const CLIENT_JAR = /\\versions\\([^\\]+)\\\1\.jar$|\\minecraft-[^\\]+-client\.jar$/i;
const MAX_HINT_JARS = 8, MAX_HINT_ROOTS = 6;

export function gameJarHints(values, gameDir = null) {
    const jars = [], roots = [];
    const add = (list, max, value) => {
        if (!isGameDirectoryPath(value)) return;
        const normal = path.win32.normalize(value);
        if (list.length < max && !list.some((known) => known.toLowerCase() === normal.toLowerCase())) list.push(normal);
    };
    const list = Array.isArray(values) ? values : [];
    for (let i = 0; i + 1 < list.length; i++) {
        if (CLASSPATH_OPTIONS.has(list[i])) {
            for (const entry of list[i + 1].split(';')) {
                if (!isGameDirectoryPath(entry)) continue;
                const file = path.win32.normalize(entry);
                if (CLIENT_JAR.test(file)) add(jars, MAX_HINT_JARS, file);
                const libraries = /^(.+?)\\libraries\\/i.exec(file);
                if (libraries) add(roots, MAX_HINT_ROOTS, libraries[1]);
            }
        } else if (list[i] === '--assetsDir' && isGameDirectoryPath(list[i + 1])) {
            const assets = path.win32.normalize(list[i + 1]);
            if (path.win32.basename(assets).toLowerCase() === 'assets') add(roots, MAX_HINT_ROOTS, path.win32.dirname(assets));
        }
    }
    if (isGameDirectoryPath(gameDir)) {
        // A Prism or MultiMC instance's jar is in its launcher's root, not in the instance.
        const instance = /^(.+)\\instances\\[^\\]+\\\.?minecraft$/i.exec(path.win32.normalize(gameDir));
        if (instance) add(roots, MAX_HINT_ROOTS, instance[1]);
        add(roots, MAX_HINT_ROOTS, gameDir);
    }
    return { jars, roots };
}

// Exactly one `--gameDir <path>` (never the = form) with a safe absolute path, else null.
function gameDirectoryIn(values) {
    let found = null;
    for (let i = 0; i < values.length; i++) {
        if (values[i].startsWith('--gameDir=')) return null;
        if (values[i] !== '--gameDir') continue;
        if (found !== null || !values[i + 1] || values[i + 1].startsWith('--')) return null;
        found = values[++i];
    }
    if (!isGameDirectoryPath(found)) return null;
    return path.win32.normalize(found);
}

// The game folder of a launch without --gameDir on its command line (Prism and MultiMC send it on stdin): the
// working folder every launcher starts the game in. Only when the command line names no --gameDir at all (a
// refused or unreadable one stays refused), and only a safe absolute path.
export function workingFolderSource(commandLine, cwd) {
    if (typeof commandLine !== 'string' || /(?:^|\s)"?--gameDir\b/.test(commandLine) || typeof cwd !== 'string') return null;
    const folder = cwd.replace(/[\\/]+$/, '');
    return isGameDirectoryPath(folder) ? path.win32.normalize(folder) : null;
}

export function isGameDirectoryPath(value) {
    if (typeof value !== 'string' || value.length > 1024 || !/^[A-Za-z]:[\\/]/.test(value)
        || /[\p{C}<>"|?*]/u.test(value) || value.slice(2).includes(':')) return false;
    const parts = value.slice(3).split(/[\\/]/);
    return parts.length > 0 && parts.every((part) => part && part !== '.' && part !== '..' && !/[ .]$/.test(part)
        && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}

// The folder must be a real absolute directory: no link or junction, the same path as its real one.
export function realGameDirectory(source) {
    if (!isGameDirectoryPath(source)) throw new Error('The running game folder could not be verified.');
    try {
        if (fs.lstatSync(source).isSymbolicLink() || !fs.statSync(source).isDirectory()
            || path.resolve(source).toLowerCase() !== fs.realpathSync(source).toLowerCase()) throw new Error('not a real directory');
        return source;
    } catch { throw new Error('The running game folder could not be verified.'); }
}

// Every PowerShell process query (this read, the client list and the one-PID client read in
// helper-attach.js) gets this limit. On the owner's PC with Windows Defender scanning each
// powershell.exe start, the client list took 10.8-32 s at high CPU (2026-11-12) and 5 s and 8 s
// made Aro's View give up on the player's game.
export const PROCESS_QUERY_TIMEOUT_MS = 30000;

// Raw command lines exist only during this bounded read and are never returned or logged.
export async function readActiveGameProcess(pid, {
    signal, execFileImpl = execFile, platform = process.platform, env = process.env,
    systemRoot = process.env.SystemRoot, fsImpl = fs.promises
} = {}) {
    signal?.throwIfAborted();
    if (platform !== 'win32' || !Number.isSafeInteger(pid) || pid < 1) throw new Error('Active game inspection is unavailable.');
    const text = await new Promise((resolve, reject) => {
        try {
            execFileImpl(path.join(systemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
                ['-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY], {
                    timeout: PROCESS_QUERY_TIMEOUT_MS, maxBuffer: 128 * 1024, windowsHide: true, shell: false, signal,
                    env: { ...pickEnv(env, OS_ENV_KEYS), COMPANION_GAME_PID: String(pid) }
                }, (error, stdout) => error ? reject(new Error('Active game inspection failed.')) : resolve(stdout));
        } catch { reject(new Error('Active game inspection failed.')); }
    });
    signal?.throwIfAborted();
    let value;
    try {
        value = JSON.parse(text.replace(/^\uFEFF/, '').trim() || 'null');
    } catch { throw new Error('Active game inspection failed.'); }
    if (!value || Array.isArray(value) || value.ProcessId !== pid || typeof value.Name !== 'string'
        || !['java.exe', 'javaw.exe'].includes(value.Name.toLowerCase()) || typeof value.CreatedAt !== 'string'
        || !/^\d{1,19}$/.test(value.CreatedAt)) return null;
    // A launcher may start the game as `java @file`; its arguments are then in that file.
    const values = await gameArgumentsWithArgumentFiles(value.CommandLine, {
        readArgumentFile: (file) => readArgumentFile(file, { fsImpl, codePage: value.AnsiCodePage })
    }).catch(() => null);
    const source = (values ? gameDirectoryIn(values) : null) ?? workingFolderSource(value.CommandLine, value.Cwd);
    // Hints for the client jar Aro's view reads; an argument file that could not be read still leaves
    // what the command line itself says.
    const gameJars = gameJarHints(values ?? windowsArguments(value.CommandLine), source);
    signal?.throwIfAborted();
    return { pid, name: value.Name, createdAt: value.CreatedAt, source, gameJars };
}

// Bounded like the command line: a regular file (never a link) of at most 1 MiB.
const MAX_ARGUMENT_FILE_BYTES = 1024 * 1024;
// Windows code pages and the WHATWG encodings that decode them.
const CODE_PAGE_ENCODINGS = new Map([[65001, 'utf-8'], [949, 'euc-kr'], [932, 'shift_jis'], [936, 'gbk'],
    [950, 'big5'], [874, 'windows-874'], ...[1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258].map((cp) => [cp, `windows-${cp}`])]);

export async function readArgumentFile(file, { fsImpl = fs.promises, codePage = null } = {}) {
    try {
        const stat = await fsImpl.lstat(file);
        if (!stat.isFile() || stat.size > MAX_ARGUMENT_FILE_BYTES) return null;
        const bytes = await fsImpl.readFile(file);
        if (bytes.length > MAX_ARGUMENT_FILE_BYTES) return null;
        if (bytes.every((byte) => byte < 0x80)) return bytes.toString('latin1');
        const encoding = CODE_PAGE_ENCODINGS.get(codePage);
        return encoding ? new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes) : null;
    } catch {
        return null;
    }
}
