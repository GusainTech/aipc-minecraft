const xyz = value => value ? { x: value.x, y: value.y, z: value.z } : null;
const positionKey = value => value && [value.x, value.y, value.z].every(Number.isFinite) ? `${value.x},${value.y},${value.z}` : null;
const sameState = (actual, known) => actual?.name === known?.name && (actual.state_id == null || known.state_id == null || actual.state_id === known.state_id)
  && Object.entries(actual.properties || {}).every(([key,value]) => known.properties?.[key] === value);



export function isActionBlockRecord(value) {
  return !!value && typeof value === 'object' && positionKey(value.position) != null && typeof value.name === 'string'
    && !('entity_id' in value) && !('uuid' in value) && !('username' in value) && !('slot' in value)
    && ['state_id', 'diggable', 'bounding_box', 'properties'].some(key => key in value);
}

export function createBlockOutputBoundary(getSnapshot, getDimension, { recordBlockInteraction } = {}) {
  let captured, indexedSnapshot, indexedRecords = new Map();
  const interactions = new Map();
  const lookup = position => {
    const snapshot = captured === undefined ? getSnapshot?.() : captured, dimension = getDimension?.();
    if (!snapshot || !dimension || snapshot.dimension !== dimension) return null;
    if (indexedSnapshot !== snapshot) {
      indexedSnapshot = snapshot; indexedRecords = new Map();
      for (const value of snapshot.blocks || []) {
        if (!value?.position || ![value.position.x,value.position.y,value.position.z].every(Number.isInteger) || !['direct_view','self_interaction'].includes(value.source) || !Number.isFinite(Date.parse(value.last_seen_at))) continue;
        const key = positionKey(value.position), previous = indexedRecords.get(key);
        if (!previous || Date.parse(previous.last_seen_at) <= Date.parse(value.last_seen_at)) indexedRecords.set(key,value);
      }
    }
    return indexedRecords.get(positionKey(position)) || null;
  };
  const current = value => { const known = lookup(value.position); return known?.source === 'direct_view' && known.currently_visible === true && sameState(value, known) ? known : null; };
  const interaction = value => { const proof = interactions.get(positionKey(value?.position)); return proof && sameState(value,proof.record) ? proof : null; };
  const confirmed = value => current(value) || interaction(value);
  const confirmBlock = (value, basis) => {
    if (!isActionBlockRecord(value)) return;
    interactions.set(positionKey(value.position), { record: structuredClone(value), knowledge: { kind: 'interaction_confirmed', source: 'self_interaction', confirmed_at: new Date().toISOString(), basis } });
    recordBlockInteraction?.({ position: xyz(value.position), name: value.name, state_id: value.state_id, properties: value.properties || {} }, { basis });
  };
  const remembered = known => known && { position: xyz(known.position), name: known.name, state_id: known.state_id, properties: known.properties || {}, last_seen_at: known.last_seen_at, source: known.source };
  const block = value => {
    if (!value) return value;
    const known = lookup(value.position), visible = current(value);
    if (visible) return { ...value, knowledge: { kind: 'current_view', source: 'direct_view', last_seen_at: visible.last_seen_at } };
    const proof = interaction(value);
    if (proof) return { ...value, knowledge: { ...proof.knowledge } };
    return { position: xyz(value.position), current_state_known: false, knowledge: { kind: known ? 'last_seen' : 'unobserved', source: known?.source || null }, ...(known ? { last_seen: remembered(known) } : {}) };
  };
  const label = (value, fallback = 'a block') => current(value) ? value.name.replaceAll('_', ' ') : fallback;
  const visit = value => {
    if (!value || typeof value !== 'object') return value;
    if (value.current_state_known === false && ['last_seen','unobserved'].includes(value.knowledge?.kind)) return value;


    if (isActionBlockRecord(value) && value.knowledge?.source === 'direct_view' && ['current_view','last_seen'].includes(value.knowledge.kind)) return value;
    if (isActionBlockRecord(value) && value.knowledge?.source === 'self_interaction' && ['interaction_confirmed','last_seen'].includes(value.knowledge.kind)) return value;
    if (isActionBlockRecord(value)) return block(value);
    if (Array.isArray(value)) return value.map(visit);
    const output = Object.fromEntries(Object.entries(value).map(([key,child]) => [key,visit(child)]));

    const hiddenActual = ['actual','block','after','block_after'].some(key => isActionBlockRecord(value[key]) && !confirmed(value[key]));
    if (hiddenActual) for (const key of ['matches','already_matches','already_empty','location_confirmed','block_changed']) if (key in output) output[key] = null;
    return output;
  };
  const project = (value, { action = null } = {}) => {
    captured = getSnapshot?.() ?? null;
    try {
    const output = visit(value);
    if (!output || typeof output !== 'object') return output;
    if (action === 'build' && value.details) {
      const details = value.details, verified = (details.verified_blocks || []).filter(confirmed);
      const differences = (details.differences || []).filter(entry => isActionBlockRecord(entry.actual) && confirmed(entry.actual));
      const unverified = [
        ...(details.verified_blocks || []).filter(entry => !confirmed(entry)).map(entry => ({ position: xyz(entry.position), observation: block(entry) })),
        ...(details.differences || []).filter(entry => !isActionBlockRecord(entry.actual) || !confirmed(entry.actual)).map(entry => ({ position: xyz(entry.position), observation: entry.actual ? block(entry.actual) : { position: xyz(entry.position), current_state_known: false } })),
      ];
      output.details.verified_blocks = verified.map(block);
      output.details.matching = verified.length;
      output.details.differences = differences.map(visit);
      output.details.unverified = unverified;
      if (unverified.length && output.status === 'completed') output.status = 'partial';
      if (unverified.length) output.message = 'I finished the attempt, but some cells are outside my current direct view, so I cannot confirm their present state.';
    }

    if (action === 'build_schematic' && value.details?.verified_blocks) {
      const details = value.details, verified = details.verified_blocks.filter(confirmed);
      output.details.verified_blocks = verified.length;
      output.details.matching = verified.length;
      output.details.unverified = details.verified_blocks.length - verified.length;
      if (output.details.unverified && output.status === 'completed') output.status = 'partial';
      if (output.details.unverified) output.message = `${output.message} Some finished cells are outside my current direct view, so I can only confirm ${verified.length} of them now.`;
    }
    if (action === 'place' && value.status === 'completed' && (output.details?.already_matches === null || output.details?.matches === null)) {
      output.status = 'unknown'; output.message = 'I cannot confirm the current block state at that spot without a direct view.';
    }
    if (action === 'dig' && value.status === 'completed' && output.details?.changes?.some(entry => entry.already_empty === null)) {
      output.status = 'unknown'; output.message = 'I finished the attempt, but cannot confirm every selected cell without a direct view.';
    }
    return output;
    } finally { captured = undefined; }
  };
  return { block, current, label, project, confirmBlock };
}
