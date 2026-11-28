import { fireballApproach, FireballWatch } from "../../observation/player-app/dimension-hazards.js";






export const DEFLECT_POLICY = Object.freeze({ reach_blocks: 3.2, wait_ms: 8000, sample_ms: 50, confirm_ms: 600, coming_blocks: 2.5 });

export function createDeflect({ ActionProblem, result }) {
  return async function deflect(ctx, args) {
    const bot = ctx.bot, watch = new FireballWatch(() => Date.now()), until = Date.now() + (args.timeout_ms ?? DEFLECT_POLICY.wait_ms);
    const eye = () => bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
    const chosen = args.target?.entity_id ?? null;
    let fireball = null;
    while (Date.now() < until) {
      watch.sample(bot);
      const body = { x: bot.entity.position.x, y: bot.entity.position.y + 0.9, z: bot.entity.position.z };
      fireball = Object.values(bot.entities || {}).filter(entity => entity?.name === "fireball" && entity.position && (chosen == null || entity.id === chosen))
        .map(entity => ({ entity, velocity: watch.velocity(entity.id) }))
        .filter(({ entity, velocity }) => velocity && (fireballApproach(entity.position, velocity, body)?.closest_blocks ?? Infinity) <= DEFLECT_POLICY.coming_blocks)
        .sort((a, b) => a.entity.position.distanceTo(eye()) - b.entity.position.distanceTo(eye()))[0] ?? null;
      if (fireball && fireball.entity.position.distanceTo(eye()) <= DEFLECT_POLICY.reach_blocks) break;
      await ctx.sleep(DEFLECT_POLICY.sample_ms);
    }
    if (!fireball || fireball.entity.position.distanceTo(eye()) > DEFLECT_POLICY.reach_blocks)
      throw new ActionProblem("No fireball came within reach of me in time.", { reason: "no_fireball" }, "failed");
    const ball = fireball.entity;

    const ghast = Object.values(bot.entities || {}).filter(entity => entity?.name === "ghast" && entity.position)
      .sort((a, b) => a.position.distanceTo(ball.position) - b.position.distanceTo(ball.position))[0];
    await ctx.call(() => bot.lookAt(ghast ? ghast.position.offset(0, 2, 0) : ball.position, true));
    ctx.check(); bot.attack(ball);

    const after = new FireballWatch(() => Date.now());
    const confirmBy = Date.now() + DEFLECT_POLICY.confirm_ms;
    let away = null;
    while (Date.now() < confirmBy && bot.entities?.[ball.id]) {
      after.sample(bot);
      const velocity = after.velocity(ball.id);
      if (velocity) {
        const body = { x: bot.entity.position.x, y: bot.entity.position.y + 0.9, z: bot.entity.position.z };
        away = fireballApproach(ball.position, velocity, body)?.moving_away === true;
        if (away) break;
      }
      await ctx.sleep(DEFLECT_POLICY.sample_ms);
    }
    return result(away ? "completed" : "unknown", away ? `I hit the fireball back${ghast ? " toward the ghast" : ""}.` : "I swung at the fireball, but couldn't confirm it flew away.",
      { fireball: ball.id, toward_ghast: ghast?.id ?? null, flying_away: away, position: { x: +bot.entity.position.x.toFixed(2), y: +bot.entity.position.y.toFixed(2), z: +bot.entity.position.z.toFixed(2) } });
  };
}
