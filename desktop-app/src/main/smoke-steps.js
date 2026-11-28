// Where a smoke run is. The checks name each phase as they start it; the SMOKE_RESULT line
// (main.js) lists the phases with their start times, and the watchdog's error names the phase
// it expired in, so a run that was only slow reads differently from one that hung. Smoke only.

const started = Date.now();
const steps = [];

export function smokeStep(name) {
    steps.push({ name, at: Date.now() - started });
}

// "name@ms" per phase, in order: ms since this module loaded, about when main.js started.
export function smokeSteps() {
    return steps.map(({ name, at }) => `${name}@${at}`);
}

export function currentSmokeStep() {
    return steps.at(-1)?.name ?? 'startup';
}
