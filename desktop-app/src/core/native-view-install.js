// Loaded agents remain locked by a Windows JVM after their socket closes. Install only
// verified app binaries outside the app directory, never game data or credentials.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DEFAULT_INSTALL_ROOT, createWindowsAclTool, ensureInstallRoot, ensureSubdir,
    checkFolderSafety, checkFileSafety } from './helper-install.js';

const JAR = 'native-view-agent.jar', MANIFEST = 'manifest.json', SHA = /^[a-f0-9]{64}$/;
// One Windows PowerShell ACL read of the cache took 3.7 s with the PC at 96% CPU, but more than the
// Helper's 15 s twice while Aro was joining (0.6.0, 2026-11-12), which left 26.3 without a view.
// 30 s still leaves the 26.3 view's 45 s start window room for the 12 s attach.
export const NATIVE_CACHE_ACL_TIMEOUT_MS = 30000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
    && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...expected].sort());
const fail = () => { throw Object.assign(new Error('The native view binary cache could not be verified.'), { code: 'ENATIVE_INSTALL' }); };
const normalized = value => process.platform === 'win32' ? value.toLowerCase() : value;
function absolute(value) {
    if (typeof value !== 'string' || !path.isAbsolute(value) || /^[\\/]{2}/.test(value) || /[<>"|?*]/.test(value)
        || [...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
        || value.replace(/^[a-z]:/i, '').includes(':') || value.split(/[\\/]/).some(part => part === '..' || part === '.' || /[. ]$/.test(part))) fail();
    return path.resolve(value);
}
function regular(fsImpl, file, limit) {
    const stat = fsImpl.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 1 || stat.size > limit
        || normalized(fsImpl.realpathSync(file)) !== normalized(path.resolve(file))) fail();
    return stat;
}
function regularDirectory(fsImpl, dir) {
    const stat = fsImpl.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || normalized(fsImpl.realpathSync(dir)) !== normalized(dir)) fail();
}
function parseManifest(bytes) {
    const value = JSON.parse(bytes.toString('utf8'));
    if (!keys(value, ['schema', 'minecraftVersion', 'javaRelease', 'sources', 'sourceSha256', 'jar'])
        || value.schema !== 1 || value.minecraftVersion !== '26.3' || value.javaRelease !== 25 || !SHA.test(value.sourceSha256)
        || !keys(value.jar, ['name', 'sha256', 'size']) || value.jar.name !== JAR || !SHA.test(value.jar.sha256)
        || !Number.isSafeInteger(value.jar.size) || value.jar.size < 1 || value.jar.size > 64 * 1024 * 1024
        || !Array.isArray(value.sources) || !value.sources.length || value.sources.length > 1024) fail();
    const seen = new Set(), sources = value.sources.map(source => {
        if (!keys(source, ['path', 'sha256']) || typeof source.path !== 'string' || source.path.length > 512 || !SHA.test(source.sha256)
            || !/^(?:src\/[A-Za-z0-9_$/.-]+\.java|build\.mjs|manifest\.mf)$/.test(source.path)
            || source.path.split('/').some(part => part === '..' || part === '.' || !part) || seen.has(source.path)) fail();
        seen.add(source.path); return { path: source.path, sha256: source.sha256 };
    });
    if (!seen.has('build.mjs') || !seen.has('manifest.mf') || !sources.some(source => source.path.endsWith('.java'))
        || hash(JSON.stringify(sources)) !== value.sourceSha256) fail();
    return { schema: 1, minecraftVersion: '26.3', javaRelease: 25, sources, sourceSha256: value.sourceSha256,
        jar: { name: JAR, sha256: value.jar.sha256, size: value.jar.size } };
}
function readBundle(fsImpl, jar) {
    const manifestPath = path.join(path.dirname(jar), MANIFEST);
    regular(fsImpl, manifestPath, 1024 * 1024);
    const manifestBytes = fsImpl.readFileSync(manifestPath), manifest = parseManifest(manifestBytes);
    const stat = regular(fsImpl, jar, 64 * 1024 * 1024);
    if (stat.size !== manifest.jar.size) fail();
    const bytes = fsImpl.readFileSync(jar);
    if (hash(bytes) !== manifest.jar.sha256) fail();
    return { manifestBytes, manifest, bytes };
}
const exists = (fsImpl, file) => {
    try { fsImpl.lstatSync(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
};
const checked = async result => { if (!(await result).ok) fail(); };

export async function prepareNativeViewJar({ jar, root = DEFAULT_INSTALL_ROOT, fsImpl = fs, aclTool = createWindowsAclTool({ timeoutMs: NATIVE_CACHE_ACL_TIMEOUT_MS }) } = {}) {
    let stage = null;
    const created = [];
    try {
        jar = absolute(jar); root = absolute(root);
        if (path.basename(jar) !== JAR) fail();
        const source = readBundle(fsImpl, jar), parent = path.join(root, 'native-view');
        const version = path.join(parent, source.manifest.jar.sha256), target = path.join(version, JAR);
        const rootCheck = exists(fsImpl, root) ? root : path.dirname(root);
        if (normalized(fsImpl.realpathSync(rootCheck)) !== normalized(rootCheck)) fail();
        async function verify(directory, tool = aclTool) {
            await checked(checkFolderSafety({ dir: directory, aclTool: tool, fsImpl, allowInherited: true }));
            if (JSON.stringify(fsImpl.readdirSync(directory).sort()) !== JSON.stringify([MANIFEST, JAR].sort())) fail();
            for (const name of [JAR, MANIFEST]) await checked(checkFileSafety({ file: path.join(directory, name), aclTool: tool, fsImpl }));
            const value = readBundle(fsImpl, path.join(directory, JAR));
            if (JSON.stringify(value.manifest) !== JSON.stringify(source.manifest)) fail();
        }
        const manifestPath = path.join(version, MANIFEST);
        const result = reused => ({ jar: target, manifestPath, sourceSha256: source.manifest.sourceSha256, reused });
        if (typeof aclTool.readAclBatch === 'function' && exists(fsImpl, version)) {
            const folders = [root, parent, version];
            const targets = [...folders, target, manifestPath];
            for (const folder of folders) regularDirectory(fsImpl, folder);
            regular(fsImpl, target, 64 * 1024 * 1024);
            regular(fsImpl, manifestPath, 1024 * 1024);
            const identities = targets.map(file => fsImpl.lstatSync(file, { bigint: true }));
            // Read every ACL afresh for this reuse, then apply the same trust
            // rules without creating or repairing a path that disappeared.
            const snapshot = await aclTool.readAclBatch(targets);
            await checked(ensureInstallRoot({ root, aclTool: snapshot, fsImpl, existingOnly: true }));
            await checked(ensureSubdir({ dir: parent, aclTool: snapshot, fsImpl, existingOnly: true }));
            await verify(version, snapshot);
            for (let index = 0; index < targets.length; index++) {
                const current = fsImpl.lstatSync(targets[index], { bigint: true }), original = identities[index];
                if (current.dev !== original.dev || current.ino !== original.ino) fail();
            }
            return result(true);
        }
        await checked(ensureInstallRoot({ root, aclTool, fsImpl }));
        await checked(ensureSubdir({ dir: parent, aclTool, fsImpl }));
        if (exists(fsImpl, version)) { await verify(version); return result(true); }
        stage = path.join(parent, `.native-${source.manifest.jar.sha256}-${randomBytes(8).toString('hex')}`);
        const directory = await ensureSubdir({ dir: stage, aclTool, fsImpl });
        if (!directory.ok || !directory.created) { stage = null; fail(); }
        for (const [name, bytes] of [[JAR, source.bytes], [MANIFEST, source.manifestBytes]]) {
            const file = path.join(stage, name);
            fsImpl.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
            const stat = fsImpl.lstatSync(file); created.push({ file, ino: stat.ino, dev: stat.dev });
        }
        await verify(stage);
        if (exists(fsImpl, version)) { await verify(version); return result(true); }
        try { fsImpl.renameSync(stage, version); stage = null; }
        catch (error) {
            if (!exists(fsImpl, version)) throw error;
            await verify(version); return result(true);
        }
        await verify(version);
        return result(false);
    } catch { fail(); }
    finally {
        // Never recursively remove a cache or repair an existing version. Only our exact
        // temporary files, still with their original identities and trusted ACLs, are removed.
        if (stage) {
            try {
                await checked(checkFolderSafety({ dir: stage, aclTool, fsImpl, allowInherited: true }));
                for (const item of created) {
                    const stat = regular(fsImpl, item.file, 64 * 1024 * 1024);
                    if (stat.ino !== item.ino || stat.dev !== item.dev) continue;
                    await checked(checkFileSafety({ file: item.file, aclTool, fsImpl }));
                    fsImpl.unlinkSync(item.file);
                }
                fsImpl.rmdirSync(stage);
            } catch { /* Leave an unverified or nonempty temporary folder alone. */ }
        }
    }
}
