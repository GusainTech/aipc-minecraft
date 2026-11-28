import fs from 'node:fs/promises';
import path from 'node:path';

const WINDOWS_EPOCH = 116444736000000000n;
// Ubuntu x64 and arm64 expose process start time in units of 1/100 second.
const FILETIME_TICKS_PER_CLOCK_TICK = 100000n;
const FILETIME_TICKS_PER_SECOND = 10000000n;

function startTicks(stat) {
    // The comm field is parenthesized and may itself contain spaces or closing parentheses.
    const end = stat.lastIndexOf(')');
    const ticks = end < 0 ? null : stat.slice(end + 1).trim().split(/\s+/)[19];
    return /^\d+$/.test(ticks ?? '') ? BigInt(ticks) : null;
}

function listeners(text, family, ports) {
    const rows = [];
    for (const line of text.split('\n').slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (fields[3] !== '0A') continue;
        const [address, portHex] = fields[1].split(':');
        const port = Number.parseInt(portHex, 16);
        if (!ports.has(port)) continue;
        // The proc tables use little-endian 32-bit words on the supported Linux targets.
        const loopback = family === 4 ? address === '0100007F' : address === '0000000000000000FFFF00000100007F';
        rows.push({ inode: fields[9], port, address: loopback ? '127.0.0.1' : address });
    }
    return rows;
}

async function optionalRead(read, { permission = false } = {}) {
    try {
        return await read();
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ESRCH'
            || (permission && ['EACCES', 'EPERM'].includes(error?.code))) return null;
        throw error;
    }
}

// Inspect only PIDs and ports mentioned in Helper session files. The network
// table contains other listeners on those ports too, even when their owning
// process cannot be examined. Keep those rows so they can veto the invitation.
export async function snapshotLinuxSessions(sessions, { fsImpl = fs, includeProcesses = true, includeTcp = true } = {}) {
    const ports = new Set();
    const pids = new Set();
    for (const { pid, port } of sessions) {
        if (!Number.isSafeInteger(pid) || pid < 1) continue;
        pids.add(pid);
        if (includeTcp && Number.isInteger(port) && port > 0 && port <= 65535) ports.add(port);
    }
    const [stat, tcp, tcp6] = await Promise.all([
        includeProcesses ? fsImpl.readFile('/proc/stat', 'utf8') : '',
        ports.size ? fsImpl.readFile('/proc/net/tcp', 'utf8') : '',
        ports.size ? optionalRead(() => fsImpl.readFile('/proc/net/tcp6', 'utf8')) : ''
    ]);
    const boot = /^btime (\d+)$/m.exec(stat);
    if (includeProcesses && !boot) throw new Error('Linux process boot time is unavailable.');
    const bootFiletime = boot === null ? null : WINDOWS_EPOCH + BigInt(boot[1]) * FILETIME_TICKS_PER_SECOND;
    const rows = [...listeners(tcp, 4, ports), ...listeners(tcp6 ?? '', 6, ports)];
    const inodes = new Set(rows.map(row => row.inode));
    const owners = new Map();
    const processes = [];
    for (const pid of pids) {
        let process;
        try {
            process = await inspectProcess(pid, inodes, fsImpl);
        } catch (error) {
            if (!['EACCES', 'EPERM'].includes(error?.code)) throw error;
            if (includeProcesses) processes.push({ pid, inaccessible: true });
            continue;
        }
        if (!process) continue;
        const { name, ticks, sockets } = process;
        if (bootFiletime !== null) {
            processes.push({
                pid, name, createdAt: String(bootFiletime + ticks * FILETIME_TICKS_PER_CLOCK_TICK),
                processStartId: String(ticks)
            });
        }
        for (const inode of sockets) {
            const owner = owners.get(inode);
            owners.set(inode, owner === undefined ? pid : null);
        }
    }
    const tcpRows = rows.map(({ inode, port, address }) => ({
        pid: owners.get(inode) ?? null, local: { address, port }, state: 'LISTENING'
    }));
    return { processes, tcpRows };
}

async function inspectProcess(pid, inodes, fsImpl) {
    const dir = `/proc/${pid}`;
    const before = await optionalRead(() => fsImpl.readFile(`${dir}/stat`, 'utf8'));
    const ticks = before === null ? null : startTicks(before);
    if (ticks === null) return null;
    const exePath = `${dir}/exe`;
    const executable = await optionalRead(() => fsImpl.readlink(exePath));
    if (executable === null) return null;
    const executableName = path.posix.basename(executable);
    const unlinkedJava = executableName === 'java (deleted)'
        && (await optionalRead(() => fsImpl.stat(exePath)))?.nlink === 0;
    const name = unlinkedJava ? 'java' : executableName;
    const sockets = new Set();
    if (name === 'java' && inodes.size > 0) {
        const descriptors = await optionalRead(() => fsImpl.readdir(`${dir}/fd`), { permission: true });
        for (const fd of descriptors ?? []) {
            const target = await optionalRead(() => fsImpl.readlink(`${dir}/fd/${fd}`), { permission: true });
            const inode = /^socket:\[(\d+)\]$/.exec(target ?? '')?.[1];
            if (inodes.has(inode)) sockets.add(inode);
        }
    }
    const after = await optionalRead(() => fsImpl.readFile(`${dir}/stat`, 'utf8'));
    return after !== null && ticks === startTicks(after) ? { name, ticks, sockets } : null;
}
