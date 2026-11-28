



export const NAVIGATION_SLICE_MS = 8;

export function applyNavigationScheduling(pathfinder, search) {
  if (!pathfinder || search && Object.hasOwn(search, "tickTimeout")) return;
  const current = pathfinder.tickTimeout;
  pathfinder.tickTimeout = Number.isFinite(current) && current > 0
    ? Math.min(current, NAVIGATION_SLICE_MS) : NAVIGATION_SLICE_MS;
}
