import { isDeepStrictEqual } from "node:util";

const copy = value => structuredClone(value);


const identity = item => item ? copy({ name: item.name, type: item.type,
  metadata: item.metadata ?? null, nbt: item.nbt ?? null,
  components: item.components ?? [], removedComponents: item.removeComponents ?? item.removedComponents ?? [],
  durabilityUsed: item.durabilityUsed ?? null, enchants: item.enchants ?? [] }) : null;
const snapshot = item => item ? { identity: identity(item), count: item.count } : null;
const exact = (a, b) => isDeepStrictEqual(a, b);
function withoutWear(value, legacyMetadata) {
  const result = copy(value);
  result.durabilityUsed = null;
  if (legacyMetadata) result.metadata = null;
  if (result.nbt?.value) delete result.nbt.value.Damage;
  result.components = result.components.filter(component => component.type !== 'damage');
  return result;
}




export class BatchItemReferences {
  constructor(bot) {
    this.bot = bot;
    this.refs = bot.inventory.slots.map((item, slot) => ({ slot, item: snapshot(item), valid: true, tracked: false, wearBudget: 0 }));
  }
  check() {
    for (const ref of this.refs) {
      if (!ref.valid || !ref.item) continue;
      const current = snapshot(this.bot.inventory.slots[ref.slot]);
      const damage = current?.identity.durabilityUsed - ref.item.identity.durabilityUsed;
      const legacy = this.bot.supportFeature?.('whereDurabilityIsSerialized') === 'metadata';
      const worn = current && Number.isInteger(damage) && damage > 0 && damage <= ref.wearBudget
        && Number.isFinite(current.identity.durabilityUsed) && Number.isFinite(ref.item.identity.durabilityUsed)
        && exact(withoutWear(current.identity, legacy), withoutWear(ref.item.identity, legacy));
      if (!current || !(exact(current.identity, ref.item.identity) || worn) || current.count > ref.item.count) ref.valid = false;
      else { ref.item = current; if (worn) ref.wearBudget -= damage; }
    }
  }
  beginAction() {
    this.check();
    for (const ref of this.refs) ref.wearBudget = 0;
  }
  toolUse() {
    this.check();
    const item = this.bot.heldItem;
    if (!item || !(this.bot.registry?.items?.[item.type]?.maxDurability > 0 || item.maxDurability > 0)) return;
    for (const ref of this.refs) if (ref.valid && ref.item && ref.slot === item.slot && exact(ref.item.identity, identity(item))) ref.wearBudget++;
  }
  resolve(selector) {
    if (selector.slot == null) return selector;
    const ref = this.refs[selector.slot];
    if (!ref || !ref.tracked) return selector;
    this.check();
    if (!ref.valid) return null;
    return { ...selector, slot: ref.slot };
  }
  beforeEquip() {
    this.check();
    return this.bot.inventory.slots.map(snapshot);
  }
  afterEquip(before, source, destination) {
    if (source === destination) return;
    const after = this.bot.inventory.slots.map(snapshot);


    const swap = before[source] && exact(before[source], after[destination])
      && exact(before[destination], after[source])
      && before.every((item, slot) => slot === source || slot === destination || exact(item, after[slot]));
    if (swap) for (const ref of this.refs) {
      if (!ref.valid || !ref.item) continue;
      if (ref.slot === source && exact(ref.item, before[source])) { ref.slot = destination; ref.tracked = true; }
      else if (ref.slot === destination && exact(ref.item, before[destination])) { ref.slot = source; ref.tracked = true; }
    }
    this.check();
  }
}
