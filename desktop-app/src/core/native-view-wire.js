// Private loopback stream, never a service API. Pixels and the capability token stay in RAM.
export const NATIVE_MAGIC = 0x41525631;
export const NATIVE_MAX_WIDTH = 1920;
export const NATIVE_MAX_HEIGHT = 1080;
// Which renderer drew a view frame, for the staging performance log only: the attach renderer
// (the invited game's own renderer through the agent) or Aro's renderer. 1 is retired.
export const VIEW_RENDER_SOURCE = Object.freeze({ ATTACHED: 2, ARO: 3 });
export const NATIVE_STATUS_FIELDS = Object.freeze(['statusCode', 'renderMs', 'readbackMs', 'transmitMs', 'primaryFrameMs',
    'sourceGapMs', 'frames', 'frameBytes', 'capabilities', 'captured', 'primaryRestores', 'errors', 'renderCalls',
    'transformMask', 'failureStage', 'readbackBusy', 'agentRevision', 'primaryGapMs', 'ackWaitMs',
    'skipReadback', 'skipDeadline', 'skipAck', 'extraPolls', 'sendBufferBytes']);
const MAX_PAYLOAD = NATIVE_MAX_WIDTH * NATIVE_MAX_HEIGHT * 4 + 24;

// The agent's camera for Aro: behind Aro (the game's THIRD_PERSON_BACK) or through Aro's eyes (FIRST_PERSON).
export const NATIVE_CAMERA = Object.freeze({ third: 0, first: 1 });

// CONFIG: op 1, epoch, width, height, fps, camera, six big-endian ints.
export function nativeConfig({ epoch, width, height, fps, camera }) {
    if (!Number.isSafeInteger(epoch) || epoch < 1 || epoch > 0x7fffffff || !Number.isInteger(width) || width < 1 || width > NATIVE_MAX_WIDTH
        || !Number.isInteger(height) || height < 1 || height > NATIVE_MAX_HEIGHT || ![0, 60].includes(fps)
        || !Object.values(NATIVE_CAMERA).includes(camera)) throw new Error('Invalid native view configuration');
    const value = Buffer.alloc(24);
    [1, epoch, width, height, fps, camera].forEach((n, i) => value.writeInt32BE(n, i * 4));
    return value;
}
export function nativeAck(epoch, sequence) {
    if (![epoch, sequence].every(n => Number.isSafeInteger(n) && n > 0 && n <= 0x7fffffff)) throw new Error('Invalid native view acknowledgement');
    const value = Buffer.alloc(12); [2, epoch, sequence].forEach((n, i) => value.writeInt32BE(n, i * 4)); return value;
}
export const nativeStop = () => { const value = Buffer.alloc(4); value.writeInt32BE(3); return value; };

// Fixed order: night vision, blindness, darkness, conduit power, nausea, fire resistance.
// No registry objects or arbitrary game data cross this private control boundary.
export function validNativeEffects(effects) {
    return Array.isArray(effects) && effects.length === 6 && effects.every(pair => Array.isArray(pair) && pair.length === 2
        && Number.isInteger(pair[0]) && pair[0] >= -1 && pair[0] <= 0x7fffffff
        && Number.isInteger(pair[1]) && pair[1] >= 0 && pair[1] <= 255);
}
export function nativeEffects(epoch, effects) {
    if (!Number.isInteger(epoch) || epoch < 1 || epoch > 0x7fffffff || !validNativeEffects(effects)) throw new Error('Invalid native effect state');
    const value = Buffer.alloc(56); value.writeInt32BE(4); value.writeInt32BE(epoch, 4);
    effects.flat().forEach((number, i) => value.writeInt32BE(number, 8 + i * 4)); return value;
}

// Exactly one allocation per packet. Repeated Buffer.concat on multi-megabyte frames makes
// fragmented TCP delivery quadratic and was a large cost in the HTTP experiment.
export function createNativeDecoder({ onFrame, onStatus, onFrameStart }) {
    let header = Buffer.alloc(8), headerAt = 0, payload = null, payloadAt = 0, type = 0;
    return {
        feed(bytes) {
            let at = 0;
            while (at < bytes.length) {
                if (!payload) {
                    const count = Math.min(8 - headerAt, bytes.length - at);
                    bytes.copy(header, headerAt, at, at + count); headerAt += count; at += count;
                    if (headerAt !== 8) continue;
                    const length = header.readInt32BE(0); type = header.readInt32BE(4);
                    if (![1, 2].includes(type) || length < (type === 1 ? 28 : 2) || length > (type === 1 ? MAX_PAYLOAD : 8192))
                        throw new Error('Invalid native view packet');
                    if (type === 1) onFrameStart?.();
                    payload = Buffer.allocUnsafe(length); payloadAt = 0;
                }
                const count = Math.min(payload.length - payloadAt, bytes.length - at);
                bytes.copy(payload, payloadAt, at, at + count); payloadAt += count; at += count;
                if (payloadAt !== payload.length) continue;
                const value = payload, kind = type; payload = null; headerAt = 0;
                if (kind === 1) {
                    const sequence = value.readInt32BE(0), epoch = value.readInt32BE(4), time = Number(value.readBigInt64BE(8));
                    const width = value.readInt32BE(16), height = value.readInt32BE(20);
                    if (sequence < 1 || epoch < 1 || time < 0 || !Number.isSafeInteger(time) || width < 1 || width > NATIVE_MAX_WIDTH
                        || height < 1 || height > NATIVE_MAX_HEIGHT || value.length !== 24 + width * height * 4) throw new Error('Invalid native view pixels');
                    onFrame({ type: 'native', sequence, epoch, time, width, height, flipY: true, pixels: value.subarray(24) });
                } else {
                    const parsed = JSON.parse(value.toString('utf8'));
                    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Invalid native view status');
                    const status = Object.fromEntries(NATIVE_STATUS_FIELDS.filter(key => typeof parsed[key] === 'number'
                        && Number.isFinite(parsed[key]) && parsed[key] >= 0 && parsed[key] <= 1e9).map(key => [key, parsed[key]]));
                    onStatus(status);
                }
            }
        },
        close() { payload = null; header = Buffer.alloc(8); headerAt = payloadAt = 0; }
    };
}
