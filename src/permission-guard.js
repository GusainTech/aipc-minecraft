/**
 * Permission Guard for AiPC
 * Ensures the bot only obeys whitelisted/authenticated players.
 */

export class PermissionGuard {
  constructor(config = {}) {
    this.allowedPlayers = new Set(
      (config.allowed_players || []).map((p) => p.trim().toLowerCase())
    );
  }

  /**
   * Check if a player is authorized to give commands.
   * If whitelist is empty, all players are authorized by default.
   */
  isAuthorized(playerName) {
    if (this.allowedPlayers.size === 0) {
      return true;
    }
    if (!playerName) return false;
    return this.allowedPlayers.has(playerName.trim().toLowerCase());
  }

  /**
   * Add a player to the whitelist.
   */
  allowPlayer(playerName) {
    if (!playerName) return;
    this.allowedPlayers.add(playerName.trim().toLowerCase());
  }

  /**
   * Remove a player from the whitelist.
   */
  revokePlayer(playerName) {
    if (!playerName) return;
    this.allowedPlayers.delete(playerName.trim().toLowerCase());
  }

  /**
   * Get list of authorized players.
   */
  getAllowedPlayers() {
    return Array.from(this.allowedPlayers);
  }
}
