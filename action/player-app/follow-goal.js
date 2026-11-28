import pathfinderPackage from 'mineflayer-pathfinder';

const { GoalFollow } = pathfinderPackage.goals;





class ResponsiveFollowGoal extends GoalFollow {
  constructor(bot, entity, range) {
    super(entity, range);
    this.bot = bot;
    this.range = range;
    this.capture();
  }
  capture() {
    this.targetPosition = this.entity.position.clone();
    Object.assign(this, this.coordinates(this.targetPosition));
  }
  coordinates(point) {
    const nearest = Math.hypot(Math.floor(point.x) + .5 - point.x, Math.floor(point.y) - point.y, Math.floor(point.z) + .5 - point.z);
    const centered = nearest <= this.range;
    return { x: centered ? point.x - .5 : Math.floor(point.x), y: centered ? point.y : Math.floor(point.y), z: centered ? point.z - .5 : Math.floor(point.z) };
  }
  within(node, point) {
    const target = this.coordinates(point);
    return Math.hypot(node.x - target.x, node.y - target.y, node.z - target.z) <= this.range + .05;
  }
  isEnd(node) {



    return this.within(node, this.entity.position);
  }
  hasChanged() {
    const point = this.entity.position, moved = point.distanceTo(this.targetPosition);
    const stoppedAtOldGoal = this.within(this.bot.entity.position.floored(), this.targetPosition);
    const outsideNow = this.bot.entity.position.distanceTo(point) > this.range + .05;


    if (moved >= .5 || (moved > 1e-4 && stoppedAtOldGoal && outsideNow)) {
      this.capture();
      return true;
    }
    return false;
  }
}

export function followGoal(bot, entity, range) {

  return range > 0 ? new ResponsiveFollowGoal(bot, entity, range) : new GoalFollow(entity, range);
}
