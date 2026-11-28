


export const OVERWORLD = "overworld", NETHER = "the_nether", END = "the_end";
export const dimensionName = value => typeof value === "string" ? value.replace(/^minecraft:/, "") : null;

export function portalLeadsTo(portal, dimension) {
  const here = dimensionName(dimension);
  if (portal === "nether_portal") return here === NETHER ? OVERWORLD : here === OVERWORLD ? NETHER : null;
  if (portal === "end_portal") return here === END ? OVERWORLD : here ? END : null;
  if (portal === "end_gateway") return here;
  return null;
}
const ADVANCEMENT_DIMENSIONS = Object.freeze({ "story/enter_the_nether": NETHER, "story/enter_the_end": END });
export const advancementDimension = id => ADVANCEMENT_DIMENSIONS[id] ?? null;
