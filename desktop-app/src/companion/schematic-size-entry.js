// Entry point of the schematic size check (an Electron utility process, utilityProcess.fork, one per file; see
// src/main/schematic-sizer.js). It says 'hello' once it listens, takes one { type: 'measure', sourceDir, bytes }
// and answers { type: 'size', ...measureSchematic's answer }; the main process then ends it.
import { measureSchematic } from './schematic-size.js';

const parent = process.parentPort;
parent.on('message', (event) => {
    const message = event?.data ?? event;
    if (message?.type !== 'measure') return;
    const bytes = message.bytes instanceof ArrayBuffer ? new Uint8Array(message.bytes) : message.bytes;
    void measureSchematic({ sourceDir: message.sourceDir, bytes }).catch(() => ({ ok: false, code: 'unsupported' }))
        .then((answer) => parent.postMessage({ type: 'size', ...answer }));
});
parent.postMessage({ type: 'hello' });
