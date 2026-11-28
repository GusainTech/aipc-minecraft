import { randomBytes } from "node:crypto";

export class RandomValues {
  constructor() {
    this.streams = new Map();
  }
  sample(nodeId, seed) {
    const key = `${nodeId}:${seed}`;
    if (!this.streams.has(key)) {
      const actualSeed = seed || randomBytes(8).toString("hex");
      let state = 2166136261;
      for (const char of `${actualSeed}:${nodeId}`)
        state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
      this.streams.set(key, { state, seed: actualSeed, count: 0 });
    }
    const stream = this.streams.get(key);
    stream.state = (Math.imul(stream.state, 1664525) + 1013904223) >>> 0;
    stream.count++;
    return {
      seed: stream.seed,
      draw: stream.count,
      unit: stream.state / 4294967296,
    };
  }
}
