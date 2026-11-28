











export const SET_SPAWN_KEY = "block.minecraft.set_spawn";
const BED_KEY = /^block\.minecraft\.bed\./;
const AFTER_SPAWN = {
  "block.minecraft.bed.no_sleep": "It's not night and there's no thunderstorm, so I didn't lie down.",
  "block.minecraft.bed.not_safe": "Monsters are nearby, so I didn't lie down.",
};
const BEFORE_SPAWN = {
  "block.minecraft.bed.occupied": { reason: "bed_occupied", sentence: "The bed is occupied, so the server didn't set my spawn point there." },
  "block.minecraft.bed.obstructed": { reason: "bed_obstructed", sentence: "The bed is obstructed: a block above it is in the way, so the server didn't set my spawn point there." },
  "block.minecraft.bed.too_far_away": { reason: "bed_too_far", sentence: "I was too far from the bed when I clicked it, so the server didn't set my spawn point there." },
};


export function watchBedUse(bot) {
  const keys = [];
  const listener = message => {
    const key = message?.translate ?? message?.json?.translate;
    if (key === SET_SPAWN_KEY || BED_KEY.test(key || "")) keys.push(key);
  };
  bot.on?.("message", listener);
  return {
    get keys() { return [...keys]; },
    get spawnSet() { return keys.includes(SET_SPAWN_KEY); },
    get bedKey() { return keys.find(key => BED_KEY.test(key)) ?? null; },
    dispose: () => bot.removeListener?.("message", listener),
  };
}




export const bedUseSettled = ({ bedKey, sleeping }) => !!bedKey || !!sleeping;





export function bedUseOutcome({ spawnSet = false, bedKey = null, sleeping = false }) {
  const refusal = BEFORE_SPAWN[bedKey];
  if (refusal && !spawnSet) return { spawn_point: "not_set", status: "failed", reason: refusal.reason, sentence: refusal.sentence, lying_down: false };
  const then = sleeping ? "It's night, so I lay down in it; I stay in bed until morning or until I use wake."
    : AFTER_SPAWN[bedKey] ?? "";
  if (spawnSet) return { spawn_point: "set", status: "completed", sentence: `The server set my spawn point at this bed.${then ? ` ${then}` : ""}`, lying_down: !!sleeping };
  if (sleeping || AFTER_SPAWN[bedKey]) return { spawn_point: "already_here", status: "completed",
    sentence: `My spawn point was already this bed; the server says "Respawn point set" only when it moves.${then ? ` ${then}` : ""}`, lying_down: !!sleeping };
  return { spawn_point: "unknown", status: null, sentence: "The server didn't say whether my spawn point was set at this bed.", lying_down: false };
}
