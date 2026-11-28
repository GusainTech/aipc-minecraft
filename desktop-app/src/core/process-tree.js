import { spawn } from 'node:child_process';
import path from 'node:path';

/**
 * Kill a process and all of its children.
 * Windows uses an absolute taskkill.exe path so PATH cannot redirect it.
 */
export function killProcessTree(pid, {
    platform = process.platform,
    spawnImpl = spawn,
    timeoutMs = 5000
} = {}) {
    if (!Number.isInteger(pid) || pid <= 0) {
        return Promise.reject(new TypeError('pid must be a positive integer.'));
    }

    if (platform !== 'win32') {
        try {
            process.kill(pid, 'SIGKILL');
            return Promise.resolve({ ok: true, code: 0 });
        } catch (error) {
            return Promise.resolve({ ok: false, code: error.code || null });
        }
    }

    return new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = (result) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };

        const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        let child;
        try {
            child = spawnImpl(taskkill, ['/PID', String(pid), '/T', '/F'], {
                windowsHide: true,
                stdio: 'ignore',
                shell: false
            });
        } catch (error) {
            finish({ ok: false, code: error.code || null });
            return;
        }
        timer = setTimeout(() => finish({ ok: false, code: 'ETIMEDOUT' }), timeoutMs);
        child.once('error', (error) => finish({ ok: false, code: error.code || null }));
        child.once('exit', (code) => finish({ ok: code === 0, code }));
    });
}
