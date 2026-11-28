function gameEvent(name, label, description) {
  return {
    kind: "event",
    label,
    description,
    color: "blue",
    inputs: {},
    outputs: { event: "object" },
    executionOutputs: ["done"],
    coalesce: true,
    snapshotInputs: ["observation"],
    subscribe({ game }, emit) {
      const listener = (event) => emit({ data: { event }, exit: "done" });
      game.on(name, listener);
      return () => game.off(name, listener);
    },
  };
}

export const on_death = gameEvent(
  "death",
  "Death",
  "Starts a flow when this companion dies. Observation keeps the time and place of the latest death.",
);

export const on_respawn = gameEvent(
  "respawn",
  "Respawn",
  "Starts a flow after this companion returns to life following a death. First entry and dimension changes do not trigger it.",
);
