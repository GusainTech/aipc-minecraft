import pathfinderPackage from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { createRequire } from "node:module";
import { doorwayAxis, passageBounds, gateBoundsAlong } from "./passage.js";
const GATE = /_fence_gate$/;

const { Movements } = pathfinderPackage;
const require = createRequire(import.meta.url);
const Move = require("mineflayer-pathfinder/lib/move.js");

const SUBMERGED = /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/;
const openDoor = block => /_(door|fence_gate)$/.test(block?.name || "") && block.getProperties?.().open === true;
const intersects = (a, b) => a[0] < b[3] - 1e-6 && a[3] > b[0] + 1e-6 && a[1] < b[4] - 1e-6 && a[4] > b[1] + 1e-6 && a[2] < b[5] - 1e-6 && a[5] > b[2] + 1e-6;
const passageFeet = Symbol("companion.openPassageFeet");




const SIDEWAYS_GAP = Symbol("companion.sidewaysDoorGap");


export const CLOSED_DOOR_STEP = Symbol("companion.closedDoorStep");
const FACINGS = ["north", "south", "east", "west"];
export const closedHandDoor = block => /_(door|fence_gate)$/.test(block?.name || "") && block.name !== "iron_door"
  && block.getProperties?.().open === false && FACINGS.includes(block.getProperties().facing);
const doorAxis = block => ["north", "south"].includes(block.getProperties().facing) ? "z" : "x";
const lowerHalf = block => block.position.offset(0, block.getProperties().half === "upper" ? -1 : 0, 0);

export function installDoorWaypointCorrection(bot) {
  if (typeof bot.prependListener !== "function") return () => {};
  const correct = result => {
    const movements = bot.pathfinder?.movements;
    if (!(movements instanceof DoorAwareMovements)) return;
    const path = result?.path || [];
    path.forEach((point, index) => {
      const gap = point[SIDEWAYS_GAP];
      if (!gap || point.toBreak?.length || point.toPlace?.length) return;
      point.x = gap.node.x + 0.5; point.y = gap.node.y; point.z = gap.node.z + 0.5;
      point[gap.axis] = gap.center;

      for (const near of [path[index - 1], path[index + 1]])
        if (near && Math.floor(near[gap.axis]) === Math.floor(gap.center) && !near[SIDEWAYS_GAP]) near[gap.axis] = gap.center;
    });
    for (const point of path) {
      if (point[SIDEWAYS_GAP]) continue;



      const closed = point[CLOSED_DOOR_STEP];
      if (closed && !point.toBreak?.length && !point.toPlace?.length) {
        point.x = closed.node.x + 0.5; point.y = closed.node.y; point.z = closed.node.z + 0.5;
        continue;
      }
      const original = point[passageFeet];
      if (!original || point.toBreak?.length || point.toPlace?.length) continue;
      const block = bot.blockAt(new Vec3(original.x, original.y, original.z));
      if (!openDoor(block) || !movements.passageBodyClear(original) || !movements.doorClearance(original.from, original)) continue;



      point.x = original.x + 0.5; point.y = original.y; point.z = original.z + 0.5;
    }
  };
  bot.prependListener("path_update", correct);
  return () => bot.removeListener("path_update", correct);
}




export class DoorAwareMovements extends Movements {

  swimSubmergedCost = 0;


  sealedDoors = new Set();
  sealed(block) {
    const lower = lowerHalf(block);
    return this.sealedDoors.has(`${lower.x},${lower.y},${lower.z}`);
  }





  sideways(block) {
    if (!/_door$/.test(block?.name || "") || block.name === "iron_door") return false;
    const way = doorwayAxis(position => this.bot.blockAt(position), lowerHalf(block));
    return !!way && way !== doorAxis(block);
  }


  wayThrough(block) {
    if (GATE.test(block.name)) return doorwayAxis(position => this.bot.blockAt(position), block.position, 1) ?? doorAxis(block);
    return this.sideways(block) ? (doorAxis(block) === "x" ? "z" : "x") : doorAxis(block);
  }
  getBlock(pos, dx, dy, dz) {
    const block = super.getBlock(pos, dx, dy, dz);


    if ((closedHandDoor(block) || openDoor(block) && this.sideways(block)) && !this.sealed(block))
      return { ...block, safe: !this.blocksToAvoid.has(block.type), physical: false, height: block.position.y };
    if (!openDoor(block)) return block;
    const half = (this.bot.entity?.width || 0.6) / 2;
    const centerBody = [0.5 - half, 0, 0.5 - half, 0.5 + half, 1, 0.5 + half];
    if (block.shapes.some(shape => intersects(centerBody, shape))) return block;
    return { ...block, safe: !this.blocksToAvoid.has(block.type), physical: false, height: block.position.y };
  }

  getNeighbors(node) {




    if (typeof node.hash === "string") {
      const [x, y, z] = node.hash.split(",").map(Number);
      if (x !== node.x || y !== node.y || z !== node.z) node = { x, y, z, remainingBlocks: node.remainingBlocks };
    }
    const neighbors = super.getNeighbors(node);
    this.getWaterMoves(node, neighbors);
    return neighbors.filter(next => this.doorClearance(node, next) && this.closedDoorStep(node, next)).map(next => {
      const block = this.bot.blockAt(new Vec3(next.x, next.y, next.z));
      if (openDoor(block)) next[passageFeet] = { x: next.x, y: next.y, z: next.z, from: { x: node.x, y: node.y, z: node.z } };



      const door = [0, 1].map(dy => this.bot.blockAt(new Vec3(next.x, next.y + dy, next.z)))
        .find(block => closedHandDoor(block) || openDoor(block) && this.sideways(block));
      const sideways = door && this.sideways(door);
      if (sideways && !closedHandDoor(door)) next[CLOSED_DOOR_STEP] = { ...lowerHalf(door).floored(), axis: this.wayThrough(door), swing_aside: true, node: { x: next.x, y: next.y, z: next.z } };
      else if (sideways) {

        const across = doorAxis(door), [low, high] = across === "x" ? [door.shapes[0][0], door.shapes[0][3]] : [door.shapes[0][2], door.shapes[0][5]];
        const center = next[across] + (low > 0.5 ? low / 2 : (high + 1) / 2);
        next[SIDEWAYS_GAP] = { axis: across, center, node: { x: next.x, y: next.y, z: next.z } };
      } else {
        const crossed = this.crossedDoor(node, next);
        if (crossed) next[CLOSED_DOOR_STEP] = { ...lowerHalf(crossed).floored(), axis: this.wayThrough(crossed), node: { x: next.x, y: next.y, z: next.z } };
      }
      return next;
    });
  }









  crossedDoor(node, next) {
    const axis = next.x !== node.x ? "x" : "z", step = Math.sign(next[axis] - node[axis]);
    for (const [cell, into] of [[node, false], [next, true]]) {
      const door = [0, 1].map(dy => this.bot.blockAt(new Vec3(cell.x, cell.y + dy, cell.z))).find(closedHandDoor);
      if (!door || this.sideways(door) || this.wayThrough(door) !== axis) continue;
      if (into) return door;
      const panel = gateBoundsAlong(passageBounds(door), door, axis);
      if (GATE.test(door.name)) {
        const at = this.bot.entity?.position;
        if (at && [at.x, at.y + 1e-6, at.z].map(Math.floor).join() === `${cell.x},${cell.y},${cell.z}` && Math.sign(at[axis] - panel.center) === -step) return door;
      } else if (step === (panel.center < door.position[axis] + .5 ? -1 : 1)) return door; // the panel's edge of the cell
    }
    return null;
  }













  getWaterMoves(node, neighbors) {
    const here = this.getBlock(node, 0, 0, 0);
    if (!SUBMERGED.test(here.name || "")) return;
    const above = this.getBlock(node, 0, 1, 0), cost = 1 + this.liquidCost;


    if (SUBMERGED.test(this.getBlock(node, 0, -1, 0).name || "")) neighbors.push(new Move(node.x, node.y - 1, node.z, node.remainingBlocks, cost + this.swimSubmergedCost));
    if (SUBMERGED.test(above.name || "")) {
      neighbors.push(new Move(node.x, node.y + 1, node.z, node.remainingBlocks, cost));
      return;
    }

    if (!above.safe || above.physical || !this.getBlock(node, 0, 2, 0).safe) return;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const support = this.getBlock(node, dx, 0, dz), feet = this.getBlock(node, dx, 1, dz), head = this.getBlock(node, dx, 2, dz);
      if (!support.physical || support.height > node.y + 1 + 1e-6 || !feet.safe || feet.liquid || !head.safe || head.liquid) continue;
      const total = cost + 1 + this.exclusionStep(feet);
      if (total > 100) continue;
      neighbors.push(new Move(node.x + dx, node.y + 1, node.z + dz, node.remainingBlocks, total));
    }
  }




  closedDoorStep(node, next) {
    const doors = [node, next].flatMap(cell => [0, 1].map(dy => this.bot.blockAt(new Vec3(cell.x, cell.y + dy, cell.z))))
      .filter(block => closedHandDoor(block) || openDoor(block) && this.sideways(block));
    if (!doors.length) return true;
    if (doors.some(door => this.sealed(door))) return false;
    const dx = next.x - node.x, dz = next.z - node.z;
    return Math.abs(next.y - node.y) <= 1 && Math.abs(dx) + Math.abs(dz) === 1 && doors.every(door => this.wayThrough(door) === (dx ? "x" : "z"));
  }

  passageBodyClear(position) {
    const half = (this.bot.entity?.width || 0.6) / 2, height = this.bot.entity?.height || 1.8;
    const body = [position.x + 0.5 - half, position.y, position.z + 0.5 - half, position.x + 0.5 + half, position.y + height, position.z + 0.5 + half];
    for (let x = Math.floor(body[0]); x <= Math.floor(body[3] - 1e-6); x++) {
      for (let y = Math.floor(body[1]); y <= Math.floor(body[4] - 1e-6); y++) {
        for (let z = Math.floor(body[2]); z <= Math.floor(body[5] - 1e-6); z++) {
          const block = this.bot.blockAt(new Vec3(x, y, z));
          if (!block || block.shapes.some(s => intersects(body, [x + s[0], y + s[1], z + s[2], x + s[3], y + s[4], z + s[5]]))) return false;
        }
      }
    }
    return true;
  }

  doorClearance(from, to) {
    const half = (this.bot.entity?.width || 0.6) / 2, height = this.bot.entity?.height || 1.8;
    const swept = [Math.min(from.x, to.x) + 0.5 - half, Math.min(from.y, to.y), Math.min(from.z, to.z) + 0.5 - half,
      Math.max(from.x, to.x) + 0.5 + half, Math.max(from.y, to.y) + height, Math.max(from.z, to.z) + 0.5 + half];
    for (let x = Math.floor(swept[0]); x <= Math.floor(swept[3] - 1e-6); x++) {
      for (let y = Math.floor(swept[1]); y <= Math.floor(swept[4] - 1e-6); y++) {
        for (let z = Math.floor(swept[2]); z <= Math.floor(swept[5] - 1e-6); z++) {
          const block = this.bot.blockAt(new Vec3(x, y, z));

          if (!openDoor(block) || this.sideways(block)) continue;


          if (block.shapes.some(s => intersects(swept, [x + s[0], y + s[1], z + s[2], x + s[3], y + s[4], z + s[5]]))) return false;
        }
      }
    }
    return true;
  }
}
