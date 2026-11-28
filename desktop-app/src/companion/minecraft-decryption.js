import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Transform } from 'node:stream';

const CFB8 = 'aes-128-cfb8';
const ECB = 'aes-128-ecb';
const BLOCK_BYTES = 16;
const BATCH_BYTES = 8192;
const installed = new WeakSet();

export class Cfb8Decipher extends Transform {
    #cipher;
    #window;
    #blocks;

    constructor(key, iv) {
        super();
        if (iv.byteLength !== BLOCK_BYTES) throw new TypeError('Invalid AES-CFB8 IV');
        this.#cipher = crypto.createCipheriv(ECB, key, null).setAutoPadding(false);
        this.#window = Buffer.allocUnsafe(BLOCK_BYTES + BATCH_BYTES);
        this.#window.set(iv);
        this.#blocks = Buffer.allocUnsafe(BATCH_BYTES * BLOCK_BYTES);
    }

    _transform(chunk, _encoding, callback) {
        // Give the engine's own event loop a turn between bursts of synchronous packet decoding.
        setImmediate(() => {
            if (this.destroyed) { callback(this.errored); return; }
            let output;
            try { output = this.#decrypt(chunk); }
            catch (error) { callback(error); return; }
            callback(null, output);
        });
    }

    #decrypt(chunk) {
        const output = Buffer.allocUnsafe(chunk.length);
        for (let offset = 0; offset < chunk.length; offset += BATCH_BYTES) {
            const size = Math.min(BATCH_BYTES, chunk.length - offset);
            chunk.copy(this.#window, BLOCK_BYTES, offset, offset + size);
            // NIST SP 800-38A section 6.3: each AES input is the preceding 16
            // bytes of ciphertext (or IV), independent of the preceding AES outputs.
            for (let index = 0; index < size; index++) {
                this.#window.copy(this.#blocks, index * BLOCK_BYTES, index, index + BLOCK_BYTES);
            }
            const encrypted = this.#cipher.update(this.#blocks.subarray(0, size * BLOCK_BYTES));
            for (let index = 0; index < size; index++) {
                output[offset + index] = encrypted[index * BLOCK_BYTES] ^ this.#window[BLOCK_BYTES + index];
            }
            this.#window.copy(this.#window, 0, size, size + BLOCK_BYTES);
        }
        return output;
    }

    _flush(callback) {
        try { this.#cipher.final(); }
        catch (error) { callback(error); return; }
        callback();
    }

    _destroy(error, callback) {
        this.#cipher.destroy();
        this.#cipher = null;
        this.#window.fill(0);
        this.#blocks.fill(0);
        callback(error);
    }
}

// Minecraft-protocol captures this export when its client module loads.
// Each companion utility process owns a single pinned dependency tree.
export function installMinecraftDecryption(engineDir) {
    const ciphers = crypto.getCiphers();
    if (ciphers.includes(CFB8) || !ciphers.includes(ECB)) return false;
    const require = createRequire(path.join(engineDir, 'package.json'));
    const protocol = path.join(engineDir, 'node_modules', 'minecraft-protocol', 'src');
    const encryption = require(path.join(protocol, 'transforms', 'encryption.js'));
    if (installed.has(encryption)) return true;
    if (require.cache[require.resolve(path.join(protocol, 'client.js'))]) {
        throw new Error('Minecraft decryption must be installed before the protocol client loads');
    }
    const original = encryption.createDecipher;
    encryption.createDecipher = secret => {
        try { return new Cfb8Decipher(secret, secret); }
        catch { return original(secret); }
    };
    installed.add(encryption);
    return true;
}
