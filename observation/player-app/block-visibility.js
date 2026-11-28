

const minus = (a, b) => a.map((v, i) => v - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const point = value => [value.x, value.y, value.z];

export const DEFAULT_CAMERA = Object.freeze({ vertical_fov_degrees: 70, width: 1280, height: 720, render_distance_chunks: 12 });
export const NEARBY_BLOCK_DISTANCE = 8;

export function cameraBasis(yaw, pitch) {
  return { forward: [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)],
    right: [Math.cos(yaw), 0, -Math.sin(yaw)],
    up: [Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch)] };
}

export function relativePoint(position, origin, yaw) {
  const dx = position.x - origin.x, dy = position.y - origin.y, dz = position.z - origin.z;
  const rounded = value => +value.toFixed(1);
  return { forward: rounded(-Math.sin(yaw) * dx - Math.cos(yaw) * dz),
    right: rounded(Math.cos(yaw) * dx - Math.sin(yaw) * dz), up: rounded(dy) };
}

export function relativePosition(position, origin, yaw) {
  return relativePoint({ x: position.x + .5, y: position.y + .5, z: position.z + .5 }, origin, yaw);
}




export function summarizeVisibleBlocks(hits, origin, yaw) {
  const groups = new Map();
  for (const hit of hits) {
    let group = groups.get(hit.name);
    if (!group) {
      group = { name: hit.name, sample_position: hit.position, visible_count: 0,
        nearest: hit.distance, nearby: [], distant: [] };
      groups.set(hit.name, group);
    }
    group.visible_count++; group.nearest = Math.min(group.nearest, hit.distance);
    if (hit.distance <= NEARBY_BLOCK_DISTANCE) group.nearby.push({
      position: { ...hit.position }, ...(Number.isInteger(hit.stateId) ? { state_id: hit.stateId } : {}), relative: relativePosition(hit.position, origin, yaw), distance: hit.distance });
    else for (let i = 0; i < 9; i++) {
      if (!(hit.regionMask & (1 << i))) continue;
      const region = `${["upper", "middle", "lower"][Math.floor(i / 3)]}_${["left", "center", "right"][i % 3]}`;
      let part = group.distant.find(part => part.screen_region === region);
      if (!part) {
        part = { screen_region: region, count: 0, distance_range: [hit.distance, hit.distance],
          representative: { position: { ...hit.position }, ...(Number.isInteger(hit.stateId) ? { state_id: hit.stateId } : {}), relative: relativePosition(hit.position, origin, yaw) } };
        group.distant.push(part);
      } else if (hit.distance < part.distance_range[0]) {

        part.representative = { position: { ...hit.position }, ...(Number.isInteger(hit.stateId) ? { state_id: hit.stateId } : {}), relative: relativePosition(hit.position, origin, yaw) };
      }
      part.count++; part.distance_range[0] = Math.min(part.distance_range[0], hit.distance);
      part.distance_range[1] = Math.max(part.distance_range[1], hit.distance);
    }
  }
  return [...groups.values()].sort((a, b) => a.nearest - b.nearest).map(({ nearest, ...group }) => {
    group.nearby.sort((a, b) => a.distance - b.distance);
    return group;
  });
}

export function sceneWorld(columns) {
  return {
    columns,
    stateAt(x, y, z) {
      const column = columns.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`);
      if (!column) return null;
      if (y < column.minY || y >= column.minY + column.worldHeight) return 0;
      const section = column.sections[(y - column.minY) >> 4];
      return section ? section[((y - column.minY) & 15) * 256 + (z & 15) * 16 + (x & 15)] : 0;
    },
  };
}

function clip(vertices, planes) {
  for (const plane of planes) {
    const out = [];
    for (let i = 0; i < vertices.length; i++) {
      const a = vertices[i], b = vertices[(i + 1) % vertices.length];
      const da = plane(a), db = plane(b);
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push(a.map((value, axis) => value + (b[axis] - value) * t));
      }
    }
    vertices = out;
    if (vertices.length < 3) return [];
  }
  return vertices;
}

function edge(a, b, x, y) { return (x - a[0]) * (b[1] - a[1]) - (y - a[1]) * (b[0] - a[0]); }
function rasterTriangle(a, b, c, width, height, texture, translucent, visit) {
  let area = edge(a, b, c[0], c[1]);
  if (Math.abs(area) < 1e-10) return;
  if (area < 0) { [b, c] = [c, b]; area = -area; }
  const minX = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]) - .5));
  const maxX = Math.min(width - 1, Math.floor(Math.max(a[0], b[0], c[0]) - .5));
  const minY = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]) - .5));
  const maxY = Math.min(height - 1, Math.floor(Math.max(a[1], b[1], c[1]) - .5));
  const inverseArea = 1 / area;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const aa = edge(b, c, x + .5, y + .5) * inverseArea;
    const bb = edge(c, a, x + .5, y + .5) * inverseArea;
    const cc = 1 - aa - bb;
    if (aa < -1e-8 || bb < -1e-8 || cc < -1e-8) continue;
    const inverseZ = aa * a[2] + bb * b[2] + cc * c[2];
    if (texture) {
      const u = (aa * a[3] + bb * b[3] + cc * c[3]) / inverseZ;
      const v = (aa * a[4] + bb * b[4] + cc * c[4]) / inverseZ;
      const tx = Math.max(0, Math.min(texture.width - 1, Math.floor(u / 16 * texture.width)));
      const ty = Math.max(0, Math.min(texture.height - 1, Math.floor(v / 16 * texture.height)));
      if (texture.alpha[ty * texture.width + tx] < (translucent ? 1 : 26)) continue;
    }
    visit(x, y, inverseZ);
  }
}

export function computeVisibility(world, models, view, { compact = false } = {}) {
  const { origin, yaw, pitch } = view, camera = { ...DEFAULT_CAMERA, ...view.camera };
  const scale = Math.min(1, 3840 / camera.width, 2160 / camera.height);
  const width = Math.max(1, Math.round(camera.width * scale));
  const height = Math.max(1, Math.round(camera.height * scale));
  const tanY = Math.tan(camera.vertical_fov_degrees * Math.PI / 360), tanX = tanY * width / height;
  const sideRadius = Math.hypot(1, tanX), verticalRadius = Math.hypot(1, tanY);
  const maxDistance = camera.far_clip_blocks || camera.render_distance_chunks * 64;
  const eye = point(origin), basis = cameraBasis(yaw, pitch);
  const transform = p => {
    const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2];
    return [dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2],
      dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2],
      dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2]];
  };
  const inFrustum = (px, py, pz, radius) => {
    const dx = px - eye[0], dy = py - eye[1], dz = pz - eye[2];
    const x = dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2];
    const y = dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2];
    const z = dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2];
    return z + radius > .01 && z - radius < maxDistance &&
      Math.abs(x) <= z * tanX + radius * sideRadius &&
      Math.abs(y) <= z * tanY + radius * verticalRadius;
  };
  const planes = [p => p[2] - .01, p => maxDistance - p[2],
    p => p[0] + p[2] * tanX, p => p[2] * tanX - p[0],
    p => p[1] + p[2] * tanY, p => p[2] * tanY - p[1]];
  const depth = new Float32Array(width * height), ids = new Int32Array(width * height);
  const blocks = [null], transparent = [];
  const opaqueStates = [];
  const isOpaque = state => state !== null && (opaqueStates[state] ??= models.state(state).opaqueCube);
  const tileSize = 16, tilesX = Math.ceil(width / tileSize), tilesY = Math.ceil(height / tileSize);
  const tileMin = new Float32Array(tilesX * tilesY), dirtyTiles = new Uint8Array(tileMin.length);
  const draw = (item, visit) => {
    const vertices = item.projected;
    for (let i = 1; i < vertices.length - 1; i++)
      rasterTriangle(vertices[0], vertices[i], vertices[i + 1], width, height, item.texture, item.translucent, visit);
  };
  const drawOpaque = item => draw(item, (x, y, inverseZ) => {
    const index = y * width + x;
    if (inverseZ > depth[index] + 1e-7) {
      depth[index] = inverseZ; ids[index] = item.id;
      dirtyTiles[Math.floor(y / tileSize) * tilesX + Math.floor(x / tileSize)] = 1;
    }
  });



  const boxOccluded = (x, y, z, size) => {
    let near = Infinity, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < 8; i++) {
      const dx = x + (i & 1 ? size : 0) - eye[0], dy = y + (i & 2 ? size : 0) - eye[1], dz = z + (i & 4 ? size : 0) - eye[2];
      const pz = dx * basis.forward[0] + dy * basis.forward[1] + dz * basis.forward[2];
      if (pz <= .01) return false;
      near = Math.min(near, pz);
      const px = (1 + (dx * basis.right[0] + dy * basis.right[1] + dz * basis.right[2]) / (pz * tanX)) * width / 2;
      const py = (1 - (dx * basis.up[0] + dy * basis.up[1] + dz * basis.up[2]) / (pz * tanY)) * height / 2;
      minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
    }
    const x0 = Math.max(0, Math.floor(minX)), x1 = Math.min(width - 1, Math.ceil(maxX));
    const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(height - 1, Math.ceil(maxY));
    if (x0 > x1 || y0 > y1) return true;
    const inverseNear = 1 / near + 1e-7;
    for (let ty = Math.floor(y0 / tileSize); ty <= Math.floor(y1 / tileSize); ty++)
      for (let tx = Math.floor(x0 / tileSize); tx <= Math.floor(x1 / tileSize); tx++) {
        const tile = ty * tilesX + tx;
        if (dirtyTiles[tile]) {
          let minimum = Infinity;
          for (let py = ty * tileSize; py < Math.min(height, (ty + 1) * tileSize); py++)
            for (let px = tx * tileSize; px < Math.min(width, (tx + 1) * tileSize); px++) minimum = Math.min(minimum, depth[py * width + px]);
          tileMin[tile] = minimum; dirtyTiles[tile] = 0;
        }
        if (tileMin[tile] < inverseNear) return false;
      }
    return true;
  };
  const frontFacing = (quad, x, y, z) => {

    const normal = quad.normal ||= cross(minus(quad.points[1], quad.points[0]), minus(quad.points[2], quad.points[0]));
    const p = quad.points[0];
    return normal[0] * (eye[0] - x - p[0]) + normal[1] * (eye[1] - y - p[1]) + normal[2] * (eye[2] - z - p[2]) < -1e-9;
  };
  const addQuad = (quad, x, y, z, id, translucent) => {
    if (!frontFacing(quad, x, y, z)) return;
    const points = quad.points.map(p => [p[0] + x, p[1] + y, p[2] + z]);
    const vertices = clip(points.map((p, i) => [...transform(p), ...quad.uv[i]]), planes);
    if (!vertices.length) return;
    const projected = vertices.map(([px, py, pz, u, v]) =>
      [(1 + px / (pz * tanX)) * width / 2, (1 - py / (pz * tanY)) * height / 2, 1 / pz, u / pz, v / pz]);
    const draw = { projected, id, texture: quad.texture, translucent,
      distance: Math.min(...vertices.map(p => p[2])) };
    if (translucent) transparent.push(draw);
    else drawOpaque(draw);
  };
  const sections = [];
  const centerX = Math.floor(origin.x / 16), centerZ = Math.floor(origin.z / 16);
  for (const [key, column] of world.columns) {
    const [cx, cz] = key.split(",").map(Number), bx = cx * 16, bz = cz * 16;
    if (Math.abs(cx - centerX) > camera.render_distance_chunks || Math.abs(cz - centerZ) > camera.render_distance_chunks) continue;
    for (let sectionIndex = 0; sectionIndex < column.sections.length; sectionIndex++) {
      const section = column.sections[sectionIndex], by = column.minY + sectionIndex * 16;
      if (!section || !inFrustum(bx + 8, by + 8, bz + 8, 9 * Math.sqrt(3))) continue;
      sections.push({ section, bx, by, bz, distance: transform([bx + 8, by + 8, bz + 8])[2] });
    }
  }
  sections.sort((a, b) => a.distance - b.distance);
  for (const { section, bx, by, bz } of sections) {
    if (boxOccluded(bx - .5, by - .5, bz - .5, 17)) continue;
    for (let index = 0; index < 4096; index++) {
        const stateId = section[index];
        if (!stateId) continue;
        const x = bx + (index & 15), y = by + (index >> 8), z = bz + ((index >> 4) & 15);


        if (isOpaque(stateId) &&
          isOpaque((index & 15) > 0 ? section[index - 1] : world.stateAt(x - 1, y, z)) &&
          isOpaque((index & 15) < 15 ? section[index + 1] : world.stateAt(x + 1, y, z)) &&
          isOpaque(((index >> 4) & 15) > 0 ? section[index - 16] : world.stateAt(x, y, z - 1)) &&
          isOpaque(((index >> 4) & 15) < 15 ? section[index + 16] : world.stateAt(x, y, z + 1)) &&
          isOpaque((index >> 8) > 0 ? section[index - 256] : world.stateAt(x, y - 1, z)) &&
          isOpaque((index >> 8) < 15 ? section[index + 256] : world.stateAt(x, y + 1, z))) continue;
        if (!inFrustum(x + .5, y + .5, z + .5, 1.5)) continue;
        const model = models.state(stateId);
        if (!model.quads.length) continue;
        const quads = [];
        for (const quad of model.quads) {
          if (!frontFacing(quad, x, y, z)) continue;
          if (quad.cull) {
            const other = world.stateAt(x + quad.cull[0], y + quad.cull[1], z + quad.cull[2]);
            if (other !== null) {
              const neighbor = models.state(other);
              if (neighbor.opaqueCube || ((model.translucent || model.fluid) && neighbor.name === model.name)) continue;
            }
          }
          quads.push(quad);
        }
        if (!quads.length || boxOccluded(x - .5, y - .5, z - .5, 2)) continue;
        const id = blocks.length;
        blocks.push({ name: model.name, stateId, position: { x, y, z },
          nearest: Infinity, minX: width, minY: height, maxX: 0, maxY: 0, regionMask: 0 });
        for (const quad of quads) {
          addQuad(quad, x, y, z, id, model.translucent || Boolean(quad.texture?.translucent));
        }
    }
  }


  const dimension = world.columns.values().next().value;
  if (dimension) for (let cx = centerX - camera.render_distance_chunks; cx <= centerX + camera.render_distance_chunks; cx++) {
    for (let cz = centerZ - camera.render_distance_chunks; cz <= centerZ + camera.render_distance_chunks; cz++) {
      if (world.columns.has(`${cx},${cz}`)) continue;
      const x = cx * 16, z = cz * 16, y = dimension.minY;
      if (!inFrustum(x + 8, origin.y, z + 8, Math.hypot(8, dimension.worldHeight))) continue;
      const box = [x, y, z, x + 16, y + dimension.worldHeight, z + 16];
      const corners = {
        north: [[box[3], box[4], box[2]], [box[0], box[4], box[2]], [box[0], box[1], box[2]], [box[3], box[1], box[2]]],
        south: [[box[0], box[4], box[5]], [box[3], box[4], box[5]], [box[3], box[1], box[5]], [box[0], box[1], box[5]]],
        west: [[box[0], box[4], box[2]], [box[0], box[4], box[5]], [box[0], box[1], box[5]], [box[0], box[1], box[2]]],
        east: [[box[3], box[4], box[5]], [box[3], box[4], box[2]], [box[3], box[1], box[2]], [box[3], box[1], box[5]]],
      };
      for (const points of Object.values(corners)) addQuad({ points, uv: [[0, 0], [16, 0], [16, 16], [0, 16]] }, 0, 0, 0, -1, false);
    }
  }
  const seen = new Set();
  const record = (id, x, y, inverseZ) => {
    const block = blocks[id];
    if (!block) return;
    seen.add(id);
    if (!compact) {
      block.minX = Math.min(block.minX, x); block.maxX = Math.max(block.maxX, x);
      block.minY = Math.min(block.minY, y); block.maxY = Math.max(block.maxY, y);
    }
    const rx = ((x + .5) * 2 / width - 1) * tanX, ry = (1 - (y + .5) * 2 / height) * tanY;
    block.nearest = Math.min(block.nearest, Math.hypot(rx, ry, 1) / inverseZ);
    block.regionMask |= 1 << (Math.min(2, Math.floor(y / height * 3)) * 3 + Math.min(2, Math.floor(x / width * 3)));
  };
  let unknownPixels = 0;
  for (let index = 0; index < ids.length; index++) {
    if (ids[index] === -1) unknownPixels++;
    else if (ids[index] > 0) record(ids[index], index % width, Math.floor(index / width), depth[index]);
  }
  for (const item of transparent) draw(item, (x, y, inverseZ) => {
    if (inverseZ + 1e-7 >= depth[y * width + x]) record(item.id, x, y, inverseZ);
  });
  const hits = compact ? null : [...seen].map(id => {
    const block = blocks[id];
    return { name: block.name, stateId: block.stateId, position: block.position,
      distance: +block.nearest.toFixed(2), regions: Array.from({ length: 9 }, (_, i) => i)
        .filter(i => block.regionMask & (1 << i))
        .map(i => `${["upper", "middle", "lower"][Math.floor(i / 3)]}_${["left", "center", "right"][i % 3]}`),
      screen_bounds: [block.minX / width, block.minY / height, (block.maxX + 1) / width, (block.maxY + 1) / height].map(v => +v.toFixed(4)) };
  }).sort((a, b) => a.distance - b.distance);
  function* visibleCells() {
    for (const id of seen) {
      const block = blocks[id];
      yield { name: block.name, stateId: block.stateId, position: block.position, distance: +block.nearest.toFixed(2), regionMask: block.regionMask };
    }
  }
  return { ...(compact ? { groups: summarizeVisibleBlocks(visibleCells(), origin, yaw) } : { hits }), unconfirmed: unknownPixels > 0,
    camera: { vertical_fov_degrees: camera.vertical_fov_degrees,
      horizontal_fov_degrees: +(Math.atan(tanX) * 360 / Math.PI).toFixed(1),
      width, height, max_distance_blocks: maxDistance } };
}
