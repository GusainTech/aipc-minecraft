import { HEAP_MB, companionEnv } from './companion-process.js';

// Counts a .litematic file's cells before Aro gets it (#219: one build_schematic job places at most the engine's
// SCHEMATIC_MAX_CELLS). The count is the engine's own (src/companion/schematic-size.js), from the same staged
// companion the game runs, in a short Electron utility process per file (src/companion/schematic-size-entry.js),
// one file at a time, so a large file never holds up the window. `fork` is Electron's utilityProcess.fork, passed
// in by main.js; nothing here imports electron. The process gets the companion's environment allowlist and heap
// cap, so it reads whatever the companion can, and is ended by its own handle after the answer or the timeout.
// measure(bytes) resolves to { ok: true, cells, max }, { ok: false, code: 'unreadable' }, or null when the count
// is unknown (no staged companion, an engine staged before the limit was shared, a crash, the timeout); the game
// then decides, as before.

const MEASURE_MS = 60000;

function readAnswer(message) {
    if (message?.ok === true && Number.isSafeInteger(message.cells) && message.cells >= 0 && Number.isSafeInteger(message.max) && message.max > 0) {
        return { ok: true, cells: message.cells, max: message.max };
    }
    return message?.ok === false && message.code === 'unreadable' ? { ok: false, code: 'unreadable' } : null;
}

export function createSchematicSizer({ fork, entry, sourceDir, heapMb = HEAP_MB, env = companionEnv(), timeoutMs = MEASURE_MS }) {
    function measureOnce(bytes) {
        return new Promise((resolve) => {
            let child = null, timer = null, done = false;
            const settle = (answer) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                try { child?.kill(); } catch { /* Already gone. */ }
                resolve(answer);
            };
            try { child = fork(entry, [], { serviceName: 'Aro schematic size', stdio: 'ignore', env, execArgv: [`--js-flags=--max-old-space-size=${heapMb}`] }); } catch { settle(null); return; }
            timer = setTimeout(() => settle(null), timeoutMs);
            child.on('message', (message) => {
                if (message?.type === 'hello') {
                    try { child.postMessage({ type: 'measure', sourceDir, bytes }); } catch { settle(null); }
                } else if (message?.type === 'size') settle(readAnswer(message));
            });
            child.once('exit', () => settle(null));
        });
    }
    let queue = Promise.resolve();
    return {
        measure(bytes) {
            const turn = queue.then(() => measureOnce(bytes));
            queue = turn.catch(() => {});
            return turn;
        }
    };
}
