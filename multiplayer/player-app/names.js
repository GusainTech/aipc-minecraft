


const NAME = /^[A-Za-z0-9_]{1,16}$/;
export const ARO_WORD = "aro";

/** Whether text names one of these players, with an optional @ and a repeated last letter ("aroo"), in any case. */
export function namesPlayer(text, names) {
  if (typeof text !== "string") return false;
  return names.some((name) => typeof name === "string" && NAME.test(name)
    && new RegExp(`(^|[^A-Za-z0-9_])@?${name}${name.at(-1)}*(?![A-Za-z0-9_])`, "i").test(text));
}

/**
 * The names a line calls: "you" for this companion (its own name, or "aro" while no other player is literally named
 * aro), and each other online player it names. An empty list names nobody.
 * @param {string} text The line.
 * @param {{ you: string, others: string[] }} players This companion's name and the other online players.
 * @returns {string[]}
 */
export function addressees(text, { you, others = [] }) {
  const to = [];
  const someoneIsAro = others.some((name) => typeof name === "string" && name.toLowerCase() === ARO_WORD);
  if (namesPlayer(text, [you]) || (!someoneIsAro && namesPlayer(text, [ARO_WORD]))) to.push("you");
  for (const name of others) if (typeof name === "string" && name !== you && namesPlayer(text, [name])) to.push(name);
  return to;
}
