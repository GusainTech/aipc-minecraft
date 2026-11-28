




export const MULTIPLAYER_MARKER = "<!-- companion:multiplayer -->";

/** Whether a decision's observation carries the multiplayer part (player-app/multiplayer.js multiplayerObservation). */
export function multiplayerActive(observation) {
  const value = observation?.multiplayer;
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * The decision prompt for one observation: the marker becomes the multiplayer part, followed by a blank line, in
 * multiplayer, and nothing alone or without the part. A template without the marker is returned as it is.
 * @param {string} prompt The decide.prompt.md template.
 * @param {string|null|undefined} part The multiplayer part (missing outside the decision service, and in a bundle
 *     recorded before it existed).
 * @param {object} observation The decision's observation.
 */
export function withMultiplayer(prompt, part, observation) {
  if (typeof prompt !== "string" || !prompt.includes(MULTIPLAYER_MARKER)) return prompt;
  const text = multiplayerActive(observation) && typeof part === "string" && part.trim() ? `${part.trim()}\n\n` : "";
  return prompt.split(MULTIPLAYER_MARKER).join(text);
}
