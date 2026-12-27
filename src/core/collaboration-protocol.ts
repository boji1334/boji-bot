import { createHash } from "node:crypto";
import type { Member } from "./groups.js";
import type { CollaborationReceipt } from "../store/db.js";
import type { CollaborationParticipant, CollaborationPhase, CollaborationRole } from "../store/collaboration.js";

export class CollaborationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const all = ["所有人", "全体成员", "everyone", "all"];
const ascii = (c?: string) => !!c && /[a-z0-9_]/i.test(c);
const roles = new Set<CollaborationRole>(["lead", "worker", "wrap"]);
export const requestKey = (value: unknown) => typeof value === "string" && /^[\w-]{14,80}$/.test(value);

/** Same boundaries as ordinary @, but reserved mentions and duplicate names fail closed. */
export function explicitParticipants(text: string, members: Member[], payload: unknown): Array<Omit<CollaborationParticipant, "binding">> {
  const mentions = new Set<string>();
  const lower = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`\n]*`/g, " ").toLowerCase();
  const candidates = [...members.map(m => ({ id: m.id, name: m.name.trim().toLowerCase() })), ...all.map(name => ({ id: "", name }))]
    .filter(m => m.name).sort((a, b) => b.name.length - a.name.length);
  for (let i = lower.indexOf("@"); i >= 0; i = lower.indexOf("@", i + 1)) {
    if (ascii(lower[i - 1])) continue;
    const hit = candidates.find(m => lower.startsWith(m.name, i + 1) && !(ascii(m.name.at(-1)) && ascii(lower[i + 1 + m.name.length])));
    if (!hit) continue;
    if (!hit.id || all.includes(hit.name)) throw new CollaborationError(400, "协作任务请逐个 @ 参与机器人，不使用 @所有人。");
    if (candidates.filter(m => m.name === hit.name).length !== 1) throw new CollaborationError(400, "群里有同名机器人，请先区分名字再发协作任务。");
    mentions.add(hit.id);
  }
  if (mentions.size < 2 || !Array.isArray(payload) || payload.length !== mentions.size) {
    throw new CollaborationError(400, "请至少 @ 两个群成员，并明确填写每位参与者的分工。");
  }
  const graph = payload.some(p => p?.dependsOn !== undefined);
  const order = [...mentions];
  const assigned = new Map<string, Omit<CollaborationParticipant, "binding">>();
  for (const x of payload) {
    const assignment = typeof x?.assignment === "string" ? x.assignment.trim() : "";
    if (!mentions.has(x?.botId) || assigned.has(x.botId) || (!graph && !roles.has(x.role)) || !assignment || assignment.length > 1000) {
      throw new CollaborationError(400, "协作分工有遗漏或重复。请只给已 @ 的成员分配角色，每人填写一项职责。");
    }
    if (graph) {
      const deps = x.dependsOn;
      const earlier = order.slice(0, order.indexOf(x.botId));
      if (x.role !== "worker" || !Array.isArray(deps) || deps.length > earlier.length ||
          new Set(deps).size !== deps.length || deps.some(id => !earlier.includes(id))) {
        throw new CollaborationError(400, "请重新选择依赖，只能等待排在自己前面的群成员。");
      }
      assigned.set(x.botId, { botId: x.botId, role: "worker", assignment, dependsOn: [...deps] });
    } else {
      assigned.set(x.botId, { botId: x.botId, role: x.role, assignment });
    }
  }
  if (!graph && (payload.filter(x => x.role === "lead").length !== 1 || !payload.some(x => x.role === "worker"))) {
    throw new CollaborationError(400, "请指定一位负责计划和验收的 Bot，以及至少一位执行 Bot。");
  }
  // Worker and wrap order is the order in which the human @mentioned them.
  return [...mentions].map(id => assigned.get(id)!);
}

export function receiptFor(phase: CollaborationPhase, input: any): CollaborationReceipt | undefined {
  const kind = input?.handoff;
  const action = typeof input?.next_action === "string" ? input.next_action.trim().slice(0, 2000) : "";
  const verification = typeof input?.verification === "string" ? input.verification.trim().slice(0, 2000) : "";
  if (typeof input?.summary !== "string" || !input.summary.trim()) return;
  if (kind === "pause") return { kind, action: "", verification };
  if (!verification) return;
  if ((kind === "plan" && phase === "plan") || (kind === "continue" && phase === "review")) {
    if (!action || !planFingerprint(action)) return;
    return { kind, action, verification };
  }
  if ((phase === "execute" && kind === "result") || ((phase === "review" || phase === "wrap") && kind === "complete")) {
    return { kind, action: "", verification };
  }
}

export function planFingerprint(action: string): string {
  const normalized = action.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return normalized ? createHash("sha256").update(normalized).digest("hex") : "";
}

/** Only task-local artifacts can be handed off, including on a paired execution device. */
export function artifactName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 400) return;
  const parts = value.replaceAll("\\", "/").replace(/^\.\//, "").split("/");
  if (parts.some(s => !s || s === "." || s === ".." || /^[ .]|[ .]$/.test(s) || /[:<>|?*"\x00-\x1f]/.test(s))) return;
  if (parts.some(s => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))) return;
  return parts.join("/");
}

export const collaborationFolder = (taskId: string) => `tasks/group-${taskId.slice(5)}`;
