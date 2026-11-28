











export const ENDERMAN_GAZE_POLICY = Object.freeze({ radius_blocks: 64, cone: 0.025, margin: 2, step_radians: 0.04, max_steps: 60,
  body_heights: Object.freeze([0.1, 0.6, 1.1, 1.6, 2.1, 2.55, 2.9]) });

const lookVector = (yaw, pitch) => ({ x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) });
export function meetsEyes(eye, yaw, pitch, endermen, { margin = 1 } = {}) {
  const look = lookVector(yaw, pitch);
  return endermen.some(target => {
    const dx = target.x - eye.x, dy = target.y - eye.y, dz = target.z - eye.z, distance = Math.hypot(dx, dy, dz);
    if (!(distance > 0) || distance > ENDERMAN_GAZE_POLICY.radius_blocks) return false;
    return (look.x * dx + look.y * dy + look.z * dz) / distance > 1 - ENDERMAN_GAZE_POLICY.cone * margin / distance;
  });
}

export function avertedPitch(eye, yaw, pitch, endermen) {
  if (!endermen.length || !meetsEyes(eye, yaw, pitch, endermen, { margin: ENDERMAN_GAZE_POLICY.margin })) return pitch;
  for (let step = 1; step <= ENDERMAN_GAZE_POLICY.max_steps; step++)
    for (const next of [pitch - step * ENDERMAN_GAZE_POLICY.step_radians, pitch + step * ENDERMAN_GAZE_POLICY.step_radians])
      if (Math.abs(next) <= Math.PI / 2 && !meetsEyes(eye, yaw, next, endermen, { margin: ENDERMAN_GAZE_POLICY.margin })) return next;
  return -Math.PI / 2;
}
const wearsPumpkin = bot => bot.inventory?.slots?.[5]?.name === "carved_pumpkin";
export function endermanPoints(bot) {
  const self = bot.entity?.position;
  if (!self) return [];
  return Object.values(bot.entities || {}).filter(entity => entity?.name === "enderman" && entity.isValid !== false && entity.position
    && entity.position.distanceTo(self) <= ENDERMAN_GAZE_POLICY.radius_blocks)
    .flatMap(entity => ENDERMAN_GAZE_POLICY.body_heights.map(height => ({ x: entity.position.x, y: entity.position.y + height, z: entity.position.z })));
}
export function installEndermanGaze(bot) {
  const look = bot?.look;
  if (typeof look !== "function" || look.endermanGaze) return;
  const guarded = function (yaw, pitch, ...rest) {
    if (Number.isFinite(yaw) && Number.isFinite(pitch) && bot.entity?.position && !wearsPumpkin(bot)) {
      const points = endermanPoints(bot);
      if (points.length) {
        const eye = { x: bot.entity.position.x, y: bot.entity.position.y + (bot.entity.eyeHeight || 1.62), z: bot.entity.position.z };
        pitch = avertedPitch(eye, yaw, pitch, points);
      }
    }
    return look.call(this, yaw, pitch, ...rest);
  };
  guarded.endermanGaze = true;
  bot.look = guarded;


  if (typeof bot.on === "function") bot.on("physicsTick", () => {
    const entity = bot.entity;
    if (!entity?.position || !Number.isFinite(entity.yaw) || !Number.isFinite(entity.pitch) || wearsPumpkin(bot)) return;
    const points = endermanPoints(bot);
    if (!points.length) return;
    const eye = { x: entity.position.x, y: entity.position.y + (entity.eyeHeight || 1.62), z: entity.position.z };
    const pitch = avertedPitch(eye, entity.yaw, entity.pitch, points);
    if (pitch !== entity.pitch) Promise.resolve(look.call(bot, entity.yaw, pitch, true)).catch(() => {});
  });
}
