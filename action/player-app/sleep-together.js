







export const SLEEP_TOGETHER_POLICY = Object.freeze({


  notice_valid_ms: 600000,


  dusk_tick: 12000,



  settle_ms: 300,


  attempts: 2,
  timeout_ms: 120000,

  pickup_max_blocks: 48,
});





export function othersAsleep(status, now, policy = SLEEP_TOGETHER_POLICY) {
  const notice = status?.notice;
  if (!notice || notice.skipping || status.self_asleep || !(notice.sleeping > 0) || !(notice.required > notice.sleeping)) return null;
  if (!(now - notice.at <= policy.notice_valid_ms) || daytime(status, policy)) return null;
  return { sleeping: notice.sleeping, required: notice.required, at: notice.at };
}

export const daytime = (status, policy = SLEEP_TOGETHER_POLICY) => !status?.thundering
  && Number.isFinite(status?.time_of_day) && status.time_of_day < policy.dusk_tick;

export const sleepRequest = (policy = SLEEP_TOGETHER_POLICY) => ({ name: "sleep", args: { target: null, timeout_ms: policy.timeout_ms } });




export const ownBedPickup = bed => ({ name: "collect", args: { names: [bed.name], center: { ...bed.foot }, radius: 1, max_blocks: 1, timeout_ms: null } });
