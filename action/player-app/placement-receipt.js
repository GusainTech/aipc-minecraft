


const pendingByBot = new WeakMap();

export class PlacementReceiptPending extends Error {}

export async function placeWithReceipt(bot, reference, face, options, signal) {
  if (signal?.aborted) throw signal.reason || new Error("Placement stopped.");
  const destination = reference.position.plus(face), key = destination.toString();
  let pending = pendingByBot.get(bot);
  if (!pending) { pending = new Map(); pendingByBot.set(bot, pending); }
  if (pending.has(key)) throw new PlacementReceiptPending("A previous placement at that block is still being confirmed.");

  const original = bot.blockAt(destination), referenceEvent = `blockUpdate:${reference.position}`, destinationEvent = `blockUpdate:${destination}`;
  let acked = false, closed = false, clickFinished = false, candidate = null, timer;
  let resolveReceipt, rejectReceipt;
  const receipt = new Promise((resolve, reject) => { resolveReceipt = resolve; rejectReceipt = reject; });

  receipt.catch(() => {});
  const close = (error, block) => {
    if (closed) return;
    closed = true; clearTimeout(timer);
    bot.removeListener(referenceEvent, onReference);
    bot.removeListener(destinationEvent, onDestination);
    bot.removeListener("end", onEnd);
    pending.delete(key);
    if (error) rejectReceipt(error); else resolveReceipt(block);
  };
  const onReference = () => { acked = true; };
  const onDestination = (before, after) => {
    if (before && after && before.type === after.type && !acked) return;
    candidate = { block: after };
    if (clickFinished) close(null, after);
  };
  const onEnd = () => close(new Error("The connection ended before placement was confirmed."));
  pending.set(key, receipt);


  bot.on(referenceEvent, onReference); bot.on(destinationEvent, onDestination); bot.on("end", onEnd);
  try {


    await bot._genericPlace(reference, face, options);
    clickFinished = true;
    if (candidate) close(null, candidate.block);
    else if (!closed) timer = setTimeout(() => close(new Error(`The server did not confirm placement at ${destination}.`)), 5000);
  } catch (error) { close(error); throw error; }

  let aborted;
  try {
    const newBlock = await Promise.race([receipt, new Promise((_, reject) => {
      aborted = () => reject(signal.reason || new Error("Placement stopped."));
      signal?.addEventListener("abort", aborted, { once: true });
      if (signal?.aborted) aborted();
    })]);
    if (signal?.aborted) throw signal.reason || new Error("Placement stopped.");
    if (!newBlock) return;
    if (newBlock.type === original?.type) throw new Error(`The server did not place a different block at ${destination}.`);
    bot.emit("blockPlaced", original, newBlock);
  } finally { if (aborted) signal?.removeEventListener("abort", aborted); }
}
