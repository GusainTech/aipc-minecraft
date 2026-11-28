// Encrypted single-file store for the device token record. No electron import: main.js injects
// electron's safeStorage. There is no plaintext fallback: without working encryption nothing is
// read or written. Content is never logged.

import fs from 'node:fs';
import path from 'node:path';

const UNAVAILABLE_MESSAGE = 'Secure storage is not available.';

/**
 * @param {{file: string, safeStorage: object|null|undefined, fsImpl?: typeof fs}} options
 */
export function createSecureStore({ file, safeStorage, fsImpl = fs }) {
    function isAvailable() {
        try {
            return Boolean(safeStorage) && safeStorage.isEncryptionAvailable() === true;
        } catch {
            return false;
        }
    }

    function read() {
        if (!isAvailable()) {
            return null;
        }
        try {
            const encrypted = fsImpl.readFileSync(file);
            const parsed = JSON.parse(safeStorage.decryptString(encrypted));
            return parsed !== null && typeof parsed === 'object' ? parsed : null;
        } catch {
            // Missing, undecryptable or corrupt: behave as empty.
            return null;
        }
    }

    // Same-folder temp file plus rename, so a crash never leaves a half-written file.
    function write(data) {
        if (!isAvailable()) {
            throw new Error(UNAVAILABLE_MESSAGE);
        }
        const tempFile = `${file}.${process.pid}.tmp`;
        try {
            fsImpl.mkdirSync(path.dirname(file), { recursive: true });
            fsImpl.writeFileSync(tempFile, safeStorage.encryptString(JSON.stringify(data)));
            fsImpl.renameSync(tempFile, file);
        } catch (err) {
            try {
                fsImpl.rmSync(tempFile, { force: true });
            } catch {
                // Nothing to clean up.
            }
            throw err;
        }
    }

    function clear() {
        fsImpl.rmSync(file, { force: true });
    }

    return { isAvailable, read, write, clear };
}

/**
 * In-memory store with the same interface. Tests and e2e runs use it so they never touch the real
 * userData folder.
 */
export function createMemorySecureStore() {
    let held = null;
    return {
        isAvailable: () => true,
        read: () => (held === null ? null : structuredClone(held)),
        write: (data) => {
            held = structuredClone(data);
        },
        clear: () => {
            held = null;
        }
    };
}
