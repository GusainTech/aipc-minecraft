// Entry point of the companion process (an Electron utility process, utilityProcess.fork). See
// companion-host.js for the messages, and companion-runtime.js for what the process runs.
import { hostCompanion } from './companion-host.js';

hostCompanion(process.parentPort);
