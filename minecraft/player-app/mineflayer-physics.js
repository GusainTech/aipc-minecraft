





export function applyVanillaPlayerWidth(bot) {
  if (bot?.registry?.version?.type !== "pc" || bot.registry.entitiesByName?.player?.width !== 0.6 || bot.physics?.playerHalfWidth !== 0.3) return false;
  bot.physics.playerHalfWidth = Math.fround(0.6) / 2;
  return true;
}
