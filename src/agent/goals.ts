import fs from "node:fs";
import path from "node:path";
export type GoalChange = { action: "set" | "pause" | "resume" | "complete" | "clear"; objective?: string; tokenBudget?: number };
export function goalChange(value: any): GoalChange {
  if (!value || !["set", "pause", "resume", "complete", "clear"].includes(value.action)) throw new Error("请选择有效的目标操作。");
  const out: GoalChange = { action: value.action };
  if (value.action === "set") {
    if (typeof value.objective !== "string" || !value.objective.trim() || value.objective.length > 10000) throw new Error("请填写目标，最多 10000 字。");
    out.objective = value.objective.trim();
  }
  if (value.tokenBudget !== undefined && value.tokenBudget !== null) {
    if (!Number.isSafeInteger(value.tokenBudget) || value.tokenBudget < 1 || value.tokenBudget > 1000000000) throw new Error("Token 预算须为 1 到 1000000000 的整数。");
    out.tokenBudget = value.tokenBudget;
  }
  return out;
}
/** Last native-confirmed state; reading it never starts a process, a turn or a model call. */
export function cachedGoal(home: string, alias?: string): any {
  if (!alias) return null;
  try { return JSON.parse(fs.readFileSync(path.join(home, "codex-sessions.json"), "utf8")).sessions?.find((s: any) => s.alias === alias)?.goal ?? null; }
  catch (e: any) { if (e.code === "ENOENT") return null; throw new Error("Codex 目标记录读取失败，请检查设备状态后重试。"); }
}
