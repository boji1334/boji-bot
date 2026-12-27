export const officeOwnerName = "波吉"; // i18n-ignore: proper name
// Stable identity colours and conservative display state. No timers, network or model calls.
export function officePalette(id) {
  let hash = 0;
  for (const c of String(id)) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
  return hash % 4;
}
export function officeState(agent, stale) {
  return !agent || stale ? "unknown" : ["idle", "working", "waiting", "attention", "offline", "unknown"].includes(agent.state) ? agent.state : "unknown";
}
export function officeIsStale(snapshot, error, now = Date.now()) {
  return !!error || !snapshot || !Number.isFinite(snapshot.receivedAt) || now - snapshot.receivedAt > 12000;
}

// Only real Bot identities and observed states enter the scene. Decorative wandering
// is not a task, a new session, or evidence of agent collaboration.
export function officeSceneData(agents, avatarForBot = _bot => null) {
  const colors = ["#728c72", "#a78058", "#698e86", "#b57964", "#9b806a", "#8d986b"];
  return { agents: agents.map(({ bot, info, state }) => {
    const avatar = avatarForBot(bot);
    return {
      id: bot.id, name: bot.name, kind: "robot", avatar,
      color: avatar?.color || (state === "unknown" || state === "offline" ? "#8d9da9" : colors[officePalette(bot.id)]),
      status: state === "working" ? "working" : state === "offline" ? "offline" : state === "unknown" ? "unknown" : state === "attention" ? "attention" : "idle",
      pending: state === "waiting" ? Math.max(1, Number(info?.waiting) || 0) : 0,
      currentTask: "", isBoss: false,
    };
  }) };
}
