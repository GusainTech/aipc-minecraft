




import { itemReference } from "./item-reference.js";

const label = name => String(name || "item").replaceAll("_", " ");
const stackSize = item => item?.stackSize || 64;


export function furnaceSlotRoom(there, item) {
  if (!there) return { same: true, room: stackSize(item) };
  if (itemReference(there) !== itemReference(item)) return { same: false, room: 0 };
  return { same: true, room: Math.max(0, stackSize(there) - there.count) };
}



export function furnaceLoadProblem({ role, there, item, count }) {
  if (!count || !item) return null;
  const { same, room } = furnaceSlotRoom(there, item);
  if (room >= count) return null;
  const held = `${there.count} ${label(there.name)}`;
  if (role === "input") return same
    ? { reason: "input_slot_full", room, message: `The furnace's input slot already holds ${held}, and only ${room} more fit in it, so I loaded nothing. ${room ? `I can add up to ${room}.` : "Nothing more fits until some of it has smelted."}` }
    : { reason: "other_input", room: 0, message: "The furnace already holds a different input item. I can take it out with the transfer action (withdraw), or smelt that item instead." };
  return same
    ? { reason: "fuel_slot_full", room, message: `The furnace's fuel slot already holds ${held}, and only ${room} more fit in it, so I loaded nothing. I can add ${room ? `up to ${room}` : "no"} fuel, or smelt with fuel_count 0 to burn what is there.` }
    : { reason: "other_fuel", room: 0, message: `The furnace already has ${held} as fuel, and its fuel slot takes only more of that, so I loaded nothing. I can smelt with fuel_count 0 to burn the ${label(there.name)}, or take it out with the transfer action (withdraw) first.` };
}
