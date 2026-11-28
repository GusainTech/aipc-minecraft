// Only Aro's camera effects, in the private Java wire's fixed order. No world sampling.
const EFFECTS = ['NightVision', 'Blindness', 'Darkness', 'ConduitPower', 'Nausea', 'FireResistance'];
const MAX_DURATION = 0x7fffffff;

export function nativeViewState(bot, now = Date.now()) {
    const effects = EFFECTS.map(() => [0, 0]);
    for (const effect of Object.values(bot?.entity?.effects ?? {})) {
        const index = EFFECTS.indexOf(bot.registry?.effects?.[effect?.id]?.name);
        if (index < 0 || !Number.isInteger(effect.amplifier) || effect.amplifier < 0 || effect.amplifier > 255
            || !Number.isInteger(effect.duration) || effect.duration < -1 || effect.duration > MAX_DURATION) continue;
        const began = bot.companionEffectStarts?.get(effect.id);
        const elapsed = Number.isFinite(began) && Number.isFinite(now) ? Math.max(0, Math.floor((now - began) / 50)) : 0;
        const duration = effect.duration === -1 ? -1 : Math.max(0, effect.duration - elapsed);
        effects[index] = duration === 0 ? [0, 0] : [duration, effect.amplifier];
    }
    return { effects };
}
