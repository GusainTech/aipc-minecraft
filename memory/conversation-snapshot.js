import { formatConversation } from "../decision/input-budget.js";


export function canonicalSnapshotJSON(value) {
  const normalized = JSON.parse(JSON.stringify(value));
  const sorted = item => Array.isArray(item) ? item.map(sorted) : item && typeof item === "object"
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sorted(item[key])])) : item;
  return JSON.stringify(sorted(normalized));
}
const fail = () => { throw new Error("The exact conversation snapshot is unavailable."); };
const integer = value => Number.isSafeInteger(value) && value > 0;
const fields = new Set(["speaker", "player_id", "identity", "at", "direction", "session_id", "session_started_at", "world_id", "world_name", "dimension", "delivery"]);
const same = (a, b) => canonicalSnapshotJSON(a ?? null) === canonicalSnapshotJSON(b ?? null);
const messageMap = parsed => new Map([...parsed].flatMap(([session, archive]) => archive.all_messages.map(message => [`${session}:${message.archive.n}`, message])));
const projectionBits = count => count <= 1 ? 0 : Math.ceil(Math.log2(count));
const MAX_SOURCE_SPAN = 1000000;


const MAX_REFERENCES = 8000000;
function base64(bytes) {
  let binary = "";
  for (let from = 0; from < bytes.length; from += 8192) binary += String.fromCharCode(...bytes.subarray(from, from + 8192));
  return btoa(binary);
}
function unbase64(stream, length, usedBits) {
  if (typeof stream !== "string" || stream.length !== Math.ceil(length / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(stream)) fail();
  let binary;
  try { binary = atob(stream); } catch { fail(); }
  if (binary.length !== length || btoa(binary) !== stream || usedBits && binary.charCodeAt(length - 1) >> usedBits) fail();
  return binary;
}
function encodeProjections(indices, count) {
  const bits = projectionBits(count), bytes = new Uint8Array(Math.ceil(indices.length * bits / 8));
  let offset = 0;
  for (const index of indices) for (let bit = 0; bit < bits; bit++, offset++)
    if (index & 2 ** bit) bytes[offset >> 3] |= 1 << (offset & 7);
  return base64(bytes);
}
function decodeProjections(reference) {
  const bits = projectionBits(reference.projections.length), count = reference.message_count;
  const length = Math.ceil(count * bits / 8), stream = reference.projection_stream;
  const binary = unbase64(stream, length, count * bits % 8);
  const indices = new Uint16Array(count);
  let offset = 0;
  for (let i = 0; i < count; i++) {
    for (let bit = 0; bit < bits; bit++, offset++) if (binary.charCodeAt(offset >> 3) & 1 << (offset & 7)) indices[i] |= 2 ** bit;
    if (indices[i] >= reference.projections.length) fail();
  }
  return indices;
}
function* selectedNumbers(selection) {
  const [, from, through, mask] = selection, span = Math.abs(through - from) + 1, direction = through < from ? -1 : 1;
  const binary = selection.length === 4 ? unbase64(mask, Math.ceil(span / 8), span % 8) : null;
  for (let offset = 0; offset < span; offset++)
    if (binary === null || binary.charCodeAt(offset >> 3) & 1 << (offset & 7)) yield from + direction * offset;
}

function checkBinding(reference, index, parsed, binding) {
  if (!reference || reference.kind !== "conversation_snapshot_ref" || reference.version !== 1 || !binding || reference.binding !== binding ||
    typeof reference.generation !== "string" || reference.generation !== index.generation || reference.active_session !== index.active_session ||
    !integer(reference.active_session) || reference.metadata?.archive_generation !== reference.generation ||
    reference.metadata?.current_world?.id !== reference.world_id ||
    parsed.get(reference.active_session)?.session?.world?.id !== reference.world_id) fail();
}

export function createConversationSnapshot(conversation, index, parsed, { binding, hash }) {
  const originals = messageMap(parsed), ranges = [], projections = [], variants = new Map(), indices = [];
  for (const message of conversation.messages) {
    const { session, n } = message.archive ?? {};
    const original = originals.get(`${session}:${n}`);
    if (!integer(session) || !integer(n) || !original || message.text !== original.text) fail();
    const omit = [], set = {};
    for (const key of new Set([...Object.keys(original), ...Object.keys(message)])) {
      if (["text", "archive"].includes(key)) continue;
      if (!fields.has(key)) fail();
      if (!Object.hasOwn(message, key) || message[key] === undefined) omit.push(key);
      else if (!Object.hasOwn(original, key) || !same(message[key], original[key])) set[key] = message[key];
    }


    if (message.delivery === undefined) { if (!omit.includes("delivery")) omit.push("delivery"); }
    else set.delivery = message.delivery;
    const projection = { omit, set }, key = canonicalSnapshotJSON(projection);
    if (!variants.has(key)) { variants.set(key, projections.length); projections.push(projection); }
    const variant = variants.get(key), previous = ranges.at(-1);
    indices.push(variant);
    const direction = previous ? Math.sign(n - previous.through) : 0;
    if (previous && previous.session === session && direction && (!previous.direction || previous.direction === direction) && Math.abs(n - previous.from) < MAX_SOURCE_SPAN) {
      previous.through = n; previous.direction = direction; previous.numbers.push(n);
    } else ranges.push({ session, from: n, through: n, numbers: [n] });
  }


  const selections = ranges.map(({ session, from, through, numbers }) => {
    if (numbers.length === Math.abs(through - from) + 1) return [session, from, through];
    const bits = new Uint8Array(Math.ceil((Math.abs(through - from) + 1) / 8));
    for (const n of numbers) { const offset = Math.abs(n - from); bits[offset >> 3] |= 1 << (offset & 7); }
    return [session, from, through, base64(bits)];
  });
  const { messages, transcript, current_world_text, ...metadata } = conversation;
  const reference = { kind: "conversation_snapshot_ref", version: 1, binding, generation: conversation.archive_generation,
    active_session: index.active_session, world_id: conversation.current_world?.id, metadata,
    formatted: { transcript: typeof transcript === "string", current_world_text: typeof current_world_text === "string" },
    selections, projections, projection_stream: encodeProjections(indices, projections.length),
    message_count: messages.length, sha256: hash(conversation) };
  checkBinding(reference, index, parsed, binding);

  resolveConversationSnapshot(reference, index, parsed, { binding, hash });
  return reference;
}

export function snapshotSessions(reference) {
  if (!reference || !Array.isArray(reference.selections) || reference.selections.length > MAX_REFERENCES ||
    !integer(reference.active_session) || !Array.isArray(reference.projections) || reference.projections.length > 10000 ||
    !Number.isSafeInteger(reference.message_count) || reference.message_count < 0 || reference.message_count > MAX_REFERENCES ||
    typeof reference.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(reference.sha256)) fail();
  let count = 0, totalSpan = 0;
  for (const selection of reference.selections) {
    if (!Array.isArray(selection) || ![3, 4].includes(selection.length) || !selection.slice(0, 3).every(integer)) fail();
    const span = Math.abs(selection[2] - selection[1]) + 1;
    totalSpan += span;
    if (span > MAX_SOURCE_SPAN || totalSpan > MAX_REFERENCES) fail();
    let selected = 0;
    for (const _n of selectedNumbers(selection)) selected++;
    if (!selected) fail();
    count += selected;
    if (count > reference.message_count) fail();
  }
  if (count !== reference.message_count) fail();
  decodeProjections(reference);
  return [...new Set([reference.active_session, ...reference.selections.map(selection => selection[0])])];
}

export function resolveConversationSnapshot(reference, index, parsed, { binding, hash }) {
  snapshotSessions(reference);
  checkBinding(reference, index, parsed, binding);
  const originals = messageMap(parsed), selected = [], seen = new Set(), indices = decodeProjections(reference);
  for (const selection of reference.selections) {
    const [session, from, through] = selection;
    const archived = index.sessions.find(item => item.id === session);
    if (!archived || Math.max(from, through) > archived.through) fail();
    for (const n of selectedNumbers(selection)) {
      const projection = reference.projections[indices[selected.length]];
      if (!projection || !Array.isArray(projection.omit) || !projection.set || typeof projection.set !== "object" || Array.isArray(projection.set) ||
        projection.omit.some(key => !fields.has(key)) || Object.entries(projection.set).some(([key, value]) =>
          !fields.has(key) || value !== null && !["string", "number", "boolean"].includes(typeof value))) fail();
      const key = `${session}:${n}`, original = originals.get(key);
      if (!original || seen.has(key)) fail();
      seen.add(key);
      const message = { ...original, ...projection.set };
      for (const key of projection.omit) delete message[key];
      selected.push(message);
    }
  }
  if (selected.length !== reference.message_count || !reference.metadata || Object.hasOwn(reference.metadata, "messages") ||
    Object.hasOwn(reference.metadata, "transcript") || Object.hasOwn(reference.metadata, "current_world_text")) fail();
  let conversation = { ...reference.metadata, messages: selected };
  if (reference.formatted?.transcript || reference.formatted?.current_world_text) {
    const formatted = formatConversation(conversation);
    if (reference.formatted.transcript) conversation.transcript = formatted.transcript;
    if (reference.formatted.current_world_text) conversation.current_world_text = formatted.current_world_text;
  }
  if (hash(conversation) !== reference.sha256) fail();
  return conversation;
}
