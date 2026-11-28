import BitArray from "prismarine-chunk/src/pc/common/BitArrayNoSpan.js";
import containers from "prismarine-chunk/src/pc/common/PaletteContainer.js";

const { SingleValueContainer, IndirectPaletteContainer, DirectPaletteContainer } = containers;
const VOLUME = 4096;

function snapshotSection(section) {
  if (!section || section.isEmpty?.()) return null;
  const container = section.data;
  if (container instanceof SingleValueContainer && container.capacity === VOLUME)
    return { value: container.value };
  const bits = container?.data;
  if ((container instanceof IndirectPaletteContainer || container instanceof DirectPaletteContainer)
      && bits instanceof BitArray && bits.capacity === VOLUME) {
    return { bitsPerValue: bits.bitsPerValue, words: new Uint32Array(bits.data),
      palette: container instanceof IndirectPaletteContainer ? [...container.palette] : null };
  }

  const values = new Uint32Array(VOLUME), position = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < VOLUME; i++) {
    position.x = i & 15; position.y = i >> 8; position.z = (i >> 4) & 15;
    values[i] = section.get(position);
  }
  return values;
}



export function snapshotColumn(column) {
  const sections = column.sections.map(snapshotSection);
  return { column: { minY: column.minY, worldHeight: column.worldHeight, sections },
    transfer: sections.flatMap(section => section instanceof Uint32Array ? [section.buffer]
      : section?.words ? [section.words.buffer] : []) };
}

function expandSection(section) {
  if (!section || section instanceof Uint32Array) return section;
  const values = new Uint32Array(VOLUME);
  if ("value" in section) return values.fill(section.value);
  const { words, bitsPerValue, palette } = section;

  const data = words.byteOffset === 0 && words.byteLength === words.buffer.byteLength ? words.buffer : words;
  const bits = new BitArray({ capacity: VOLUME, bitsPerValue, data });
  for (let i = 0; i < VOLUME; i++) values[i] = palette ? palette[bits.get(i)] : bits.get(i);
  return values;
}


export function expandColumnSnapshot(column) {
  return { ...column, sections: column.sections.map(expandSection) };
}
