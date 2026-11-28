const INITIAL_BUDGET = 1280 * 720, MIN_BUDGET = 640 * 360;
const GRACE_MS = 3000;

// This controller only chooses capture pixels. The Mini window keeps its requested size.
// Call sample once per source reporting window, never with cumulative frame counts.
export function createNativeViewQuality({ now = () => performance.now() } = {}) {
    let viewport = { width: 1280, height: 720 }, budget = INITIAL_BUDGET, previous = null, lowWindows = 0;
    function clock() {
        const value = now();
        if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid native quality clock');
        return value;
    }
    let lastClock = clock(), configuredAt = lastClock;
    function dimensions() {
        const scale = Math.min(1, 1920 / viewport.width, 1080 / viewport.height,
            Math.sqrt(budget / (viewport.width * viewport.height)));
        return { width: Math.max(1, Math.floor(viewport.width * scale)), height: Math.max(1, Math.floor(viewport.height * scale)) };
    }
    function result(at) {
        const size = dimensions();
        const changed = !previous || previous.width !== size.width || previous.height !== size.height;
        previous = size;
        if (changed && at !== undefined) configuredAt = at;
        return { ...size, budget, changed };
    }
    const unchanged = () => ({ ...dimensions(), budget, changed: false });
    function configurationClock() {
        const at = clock();
        if (at < lastClock) throw new RangeError('Native quality clock moved backwards');
        lastClock = at;
        return at;
    }
    return {
        resize(size) {
            if (![size?.width, size?.height].every(value => Number.isInteger(value) && value >= 1 && value <= 32768))
                throw new RangeError('Invalid native quality viewport');
            const at = configurationClock();
            viewport = { width: size.width, height: size.height };
            const value = result(at);
            if (value.changed) lowWindows = 0;
            return value;
        },
        reset() {
            const at = configurationClock();
            budget = INITIAL_BUDGET; lowWindows = 0; configuredAt = at;
            return result(at);
        },
        sample(value) {
            // A source reports around 1 Hz; tolerate timer jitter but reject an old/cumulative
            // window or malformed measurement rather than inventing low source throughput.
            if (!Number.isSafeInteger(value?.frames) || value.frames < 0 || !Number.isFinite(value?.elapsedMs)
                || value.elapsedMs < 500 || value.elapsedMs > 5000) return unchanged();
            let at;
            try { at = clock(); } catch { return unchanged(); }
            if (at < lastClock) return unchanged();
            lastClock = at;
            if (at - configuredAt < GRACE_MS) { lowWindows = 0; return unchanged(); }
            const fps = value.frames * 1000 / value.elapsedMs;
            lowWindows = fps < 45 ? lowWindows + 1 : 0;
            if (fps < 30 || lowWindows >= 2) {
                budget = Math.max(MIN_BUDGET, Math.floor(budget * .75));
                lowWindows = 0;
                return result(at);
            }
            return unchanged();
        }
    };
}
