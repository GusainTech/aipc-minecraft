import { SCHEMATIC_BYTES_MAX, isSchematicFile } from '../companion/companion-transport.js';

// Schematics (.litematic files) the player dropped into the app, for Aro's build_schematic
// action. They stay in this process's memory while the app runs (owner, 2026-10-24: no need to
// remember where a schematic was) and are never written to disk. The companion in the world gets each
// file at once; a companion that joins later gets the ones held so far.
//   session: CompanionSession (giveSchematic, state, events 'state').
//   notice({ level, message }): what the player reads about each file.
//   measure(bytes): the engine's count of the cells Aro's build_schematic would place (schematic-sizer.js),
//     { ok: true, cells, max }, { ok: false, code: 'unreadable' } or null when unknown. A file over one job's
//     limit is refused here with the reason (#219), so neither Give to Aro nor a drop hands Aro a build it would refuse.

export const SCHEMATICS_HELD = 20;
// Litematica writes gzip streams; some other tools write the NBT plain, which starts with a compound tag.
const isNbtFile = (data) => (data[0] === 0x1f && data[1] === 0x8b) || data[0] === 0x0a;
const UNSUPPORTED = 'ERR_SCHEMATICS_UNSUPPORTED';

const label = (name) => `“${name.replace(/\.litematic$/i, '')}”`;
// The one line a player reads when a schematic is over the limit: on its Builds card and in the chat.
export const tooBigMessage = ({ cells, max }) => `Too big for Aro: ${cells.toLocaleString('en-US')} blocks (${max.toLocaleString('en-US')} at most)`;
const sizeOf = (summary) => (summary?.size ? `${summary.size.x}×${summary.size.y}×${summary.size.z}, ${summary.blocks} blocks` : null);

export function createSchematicFiles({ session, notice = () => {}, measure = null }) {
    const held = new Map();
    const key = (name) => name.toLowerCase();

    // What the companion said, as the player's notice. A file it cannot read is not kept.
    function answered(name, result) {
        if (result.ok) {
            const size = sizeOf(result.summary);
            return { ok: true, given: true, message: `Aro has ${label(name)}${size ? ` (${size})` : ''}. Ask Aro in chat to build it.` };
        }
        if (result.error?.code === UNSUPPORTED) return { ok: false, error: 'This version of Aro cannot build schematics yet. Update Aro to use them.' };
        if (result.error?.code === 'ERR_COMPANION_NOT_READY' || result.error?.code === 'ERR_COMPANION_EXITED') {
            return { ok: true, given: false, message: `Aro will have ${label(name)} when Aro joins your world.` };
        }
        held.delete(key(name));
        return { ok: false, error: `Aro could not read ${label(name)}. Check that it is a Litematica schematic.` };
    }

    async function give(name, bytes) {
        try { return answered(name, await session.giveSchematic?.(name, bytes) ?? { ok: false, error: { code: 'ERR_COMPANION_NOT_READY' } }); }
        catch { return answered(name, { ok: false, error: { code: 'ERR_COMPANION_NOT_READY' } }); }
    }

    // name: the file's name (no folder); bytes: its contents. Resolves to { ok, given, message } or { ok: false, error }.
    async function add(name, bytes) {
        const data = bytes instanceof Uint8Array ? bytes : null;
        if (!isSchematicFile(name, data)) {
            return { ok: false, error: data && data.length > SCHEMATIC_BYTES_MAX ? 'That schematic is too large (16 MB at most).' : 'Aro can take only Litematica schematics (.litematic files).' };
        }
        if (!isNbtFile(data)) return { ok: false, error: `Aro could not read ${label(name)}. Check that it is a Litematica schematic.` };
        let size = null;
        try { size = await measure?.(data) ?? null; } catch { size = null; }
        if (size?.ok === false) return { ok: false, error: `Aro could not read ${label(name)}. Check that it is a Litematica schematic.` };
        if (size?.ok && size.cells > size.max) return { ok: false, tooBig: { blocks: size.cells, max: size.max }, error: tooBigMessage(size) };
        // A copy, so the caller's buffer can be reused; the newest file wins a repeated name.
        held.delete(key(name));
        held.set(key(name), { name, bytes: Uint8Array.from(data) });
        while (held.size > SCHEMATICS_HELD) held.delete(held.keys().next().value);
        return await give(name, held.get(key(name)).bytes);
    }

    // A companion that just joined gets every held file, oldest first.
    let wasInGame = false;
    function onState({ state } = {}) {
        const inGame = state === 'in-game';
        if (inGame && !wasInGame && held.size) {
            void (async () => {
                const given = [];
                for (const { name, bytes } of [...held.values()]) {
                    const result = await give(name, bytes);
                    if (result.ok && result.given) given.push(label(name));
                    else if (!result.ok) { notice({ level: 'warn', message: result.error }); if (/cannot build schematics/.test(result.error)) break; }
                }
                if (given.length) notice({ level: 'info', message: `Aro has ${given.length === 1 ? 'the schematic' : `${given.length} schematics`} you added: ${given.join(', ')}.` });
            })();
        }
        wasInGame = inGame;
    }
    session.on?.('state', onState);

    return {
        add,
        list: () => [...held.values()].map(({ name, bytes }) => ({ name, bytes: bytes.length })),
        clear: () => held.clear(),
        dispose: () => { session.removeListener?.('state', onState); held.clear(); }
    };
}
