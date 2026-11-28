










const PASSABLE = /(?:_door|_fence_gate|_trapdoor|_carpet|torch|_sign|_banner|_button|_pressure_plate|rail|ladder|vine|_sapling|flower|tulip|short_grass|^grass$|fern|dead_bush|snow$|^air$|cave_air|void_air|lever|tripwire|redstone_wire|_plate)$/;
const LIQUID = /^(water|lava|bubble_column)$/;
const STEP = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const bare = name => typeof name === "string" ? name.replace(/^minecraft:/, "") : "";
const key = (x, y, z) => `${x},${y},${z}`;

export function roomProblems(cells, blockAt) {
  const plan = new Map(cells.map(cell => [key(cell.position.x, cell.position.y, cell.position.z), cell]));
  const nameAt = (x, y, z) => {
    const cell = plan.get(key(x, y, z));
    if (cell) return bare(cell.item);
    return blockAt({ x, y, z })?.name ?? null;
  };

  const solid = (x, y, z) => {
    const name = nameAt(x, y, z);
    if (name == null || PASSABLE.test(name) || LIQUID.test(name)) return false;
    const cell = plan.get(key(x, y, z));
    return cell ? true : blockAt({ x, y, z })?.boundingBox === "block";
  };
  const room = (x, y, z) => !solid(x, y, z) && !LIQUID.test(nameAt(x, y, z) || "");
  const unknown = (x, y, z) => nameAt(x, y, z) == null;
  const standable = (x, y, z) => room(x, y, z) && room(x, y + 1, z) && (solid(x, y - 1, z) || unknown(x, y - 1, z));
  const problems = [];



  for (const cell of cells) {
    if (!/_door$/.test(bare(cell.item)) || cell.half_of) continue;
    const { x, y, z } = cell.position;
    const facing = (cell.properties || []).find(prop => prop.name === "facing")?.value;


    const step = solid(x - 1, y, z) && solid(x + 1, y, z) ? [0, 1] : solid(x, y, z - 1) && solid(x, y, z + 1) ? [1, 0] : STEP[facing] ?? null;
    if (!step) continue;
    for (const sign of [1, -1]) {
      const sx = x + step[0] * sign, sz = z + step[1] * sign;
      if ([0, -1, 1].some(dy => standable(sx, y + dy, sz))) continue;
      const feet = nameAt(sx, y, sz), head = nameAt(sx, y + 1, sz);
      problems.push({ reason: "door_without_room", door: { x, y, z }, side: { x: sx, y, z: sz },
        feet_block: feet, head_block: head, sentence: `The door at ${x}, ${y}, ${z} has no spot to stand at ${sx}, ${y}, ${sz} on one side`
          + (solid(sx, y, sz) ? ` (${feet} is where feet would go)` : solid(sx, y + 1, sz) ? ` (${head} is where a head would go)` : " (no floor under it)") + "." });
      break;
    }
  }



  const xs = cells.map(cell => cell.position.x), zs = cells.map(cell => cell.position.z), ys = cells.map(cell => cell.position.y);
  const lo = { x: Math.min(...xs), z: Math.min(...zs), y: Math.min(...ys) }, hi = { x: Math.max(...xs), z: Math.max(...zs), y: Math.max(...ys) };
  let best = -1, sample = null, columns = 0;
  for (let x = lo.x + 1; x < hi.x; x++) for (let z = lo.z + 1; z < hi.z; z++) {

    for (let y = lo.y + 1; y <= hi.y; y++) {
      const cell = plan.get(key(x, y, z));
      if (!cell || !solid(x, y, z) || solid(x, y - 1, z)) continue;
      let floor = y - 1;
      while (floor >= lo.y - 1 && !solid(x, floor, z)) floor--;
      if (floor < lo.y - 1) break;
      const gap = y - floor - 1;
      columns++;
      if (gap > best) { best = gap; sample = { floor: { x, y: floor, z }, roof: { x, y, z } }; }
      break;
    }
  }
  if (columns && best === 1) problems.push({ reason: "no_room_inside", room_height: 1, roofed_columns: columns, ...sample,
    sentence: `Under its roof the plan leaves only 1 block of room (at ${sample.floor.x}, ${sample.floor.z}: floor at height ${sample.floor.y}, roof at ${sample.roof.y}), so nobody could stand inside.` });
  return problems;
}

export function roomSentence(problems) {
  const fix = problems.some(problem => problem.reason === "no_room_inside")
    ? " Standing needs 2 free blocks above the floor: make the walls a block higher, or put the floor in the ground layer instead of on top of it."
    : " Leave free cells with ground under them in front of and behind each door.";
  return `I haven't built it: ${problems.map(problem => problem.sentence).join(" ")}${fix}`;
}
