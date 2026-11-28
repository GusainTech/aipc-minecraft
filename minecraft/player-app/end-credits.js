








export function answerEndCredits(bot) {
  const client = bot?._client;
  if (!client?.on || typeof client.write !== "function") return () => {};
  const write = client.write;
  const guarded = function (name, packet, ...rest) {
    if (name === "client_command" && packet && Object.keys(packet).length === 1 && packet.action === 0) return;
    return write.call(this, name, packet, ...rest);
  };
  client.write = guarded;
  const answer = packet => {
    if (packet?.reason !== 4 && packet?.reason !== "win_game") return;
    try { write.call(client, "client_command", bot.supportFeature?.("respawnIsPayload") ? { payload: 0 } : { actionId: 0 }); }
    catch { /* A closed connection has no world to return to. */ }
  };
  client.on("game_state_change", answer);
  return () => { client.removeListener?.("game_state_change", answer); if (client.write === guarded) client.write = write; };
}
