// Keep name matching in sync with src/core/collaboration-protocol.ts. The server
// always revalidates; client assignments never add a participant by themselves.
const EVERYONE = ["所有人", "全体成员", "everyone", "all"]; // i18n-ignore
const ascii = c => !!c && /[a-z0-9_]/i.test(c);

export function collaborationPlan(text, members, draft) {
  const prose = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`\n]*`/g, " ").toLowerCase();
  const candidates = [...members.map(bot => ({ id: bot.id, name: bot.name.trim().toLowerCase() })), ...EVERYONE.map(name => ({ id: "", name }))]
    .filter(m => m.name).sort((a, b) => b.name.length - a.name.length);
  const botIds = new Set();
  let issue = "";
  for (let i = prose.indexOf("@"); i >= 0; i = prose.indexOf("@", i + 1)) {
    if (ascii(prose[i - 1])) continue;
    const hit = candidates.find(m => prose.startsWith(m.name, i + 1) && !(ascii(m.name.at(-1)) && ascii(prose[i + 1 + m.name.length])));
    if (!hit) continue;
    if (!hit.id || EVERYONE.includes(hit.name)) { issue ||= "everyone"; continue; }
    if (candidates.filter(m => m.name === hit.name).length !== 1) { issue ||= "ambiguous"; continue; }
    botIds.add(hit.id);
  }
  const order = [...botIds];
  const participants = order.map((botId, index) => {
    const entry = draft?.assignments?.[botId];
    const earlier = order.slice(0, index);
    const after = entry?.after ?? (entry?.role ? "?" : "");
    if (after === "*" ? !earlier.length : after && !earlier.includes(after)) issue ||= "dependencyChanged";
    const dependsOn = after === "*" ? earlier : after ? [after] : [];
    return { botId, role: "worker", assignment: (entry?.assignment || "").trim(), dependsOn };
  });
  if (!issue) {
    if (text.trim().length > 16000) issue = "tooLong";
    else if (participants.length < 2) issue = "mentionTwo";
    else if (participants.some(p => !p.assignment || p.assignment.length > 1000)) issue = "assign";
  }
  return { participants, issue };
}
