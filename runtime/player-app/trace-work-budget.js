import { setImmediate } from "node:timers/promises";



export function createTraceWorkBudget({ budgetMs = 12, now = () => performance.now(), yieldToLoop = setImmediate } = {}) {
  let spentMs = 0;
  return {
    measure(work) {
      const began = now();
      try { return work(); }
      finally { spentMs += Math.max(0, now() - began); }
    },
    checkpoint() {
      if (spentMs < budgetMs) return null;
      spentMs = 0;
      return yieldToLoop();
    },
  };
}
