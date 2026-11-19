import fs from "node:fs";
import path from "node:path";
export type NativeMode = "default" | "plan";
export type ReviewTarget = { type: "uncommittedChanges" } | { type: "baseBranch"; branch: string } | { type: "commit"; sha: string } | { type: "custom"; instructions: string };
export type NativeOperation = { action: "compact" } | { action: "review"; target: ReviewTarget };
/** Parse only exact commands. Ordinary tasks mentioning a command stay ordinary tasks. */
export function nativeOperation(text: string): NativeOperation | undefined {
  const value = text.trim();
  if (/^\/compact$/i.test(value)) return { action: "compact" };
  if (!/^\/review(?:\s|$)/i.test(value)) return;
  const args = value.slice(7).trim();
  if (!args) return { action: "review", target: { type: "uncommittedChanges" } };
  const match = /^(branch|commit|custom)\s+([\s\S]+)$/i.exec(args);
  if (!match) throw new Error("代码审查格式：/review，或 /review branch 分支、/review commit SHA、/review custom 要求。");
  const arg = match[2].trim();
  if (match[1].toLowerCase() === "branch" && /^(?!-)[\w./-]{1,256}$/.test(arg)) return { action: "review", target: { type: "baseBranch", branch: arg } };
  if (match[1].toLowerCase() === "commit" && /^[a-f\d]{7,64}$/i.test(arg)) return { action: "review", target: { type: "commit", sha: arg } };
  if (match[1].toLowerCase() === "custom" && arg && arg.length <= 10000) return { action: "review", target: { type: "custom", instructions: arg } };
  throw new Error("请检查审查分支、提交 SHA 或自定义要求。");
}
export function nativeMode(value: unknown): NativeMode {
  if (value !== "default" && value !== "plan") throw new Error("请选择计划模式或执行模式。");
  return value;
}
/** Read-only snapshot. Does not resume a native thread or wake an active goal. */
export function cachedNativeSession(home: string, alias?: string): any {
  if (!alias) return null;
  try { return JSON.parse(fs.readFileSync(path.join(home, "codex-sessions.json"), "utf8")).sessions?.find((s: any) => s.alias === alias) ?? null; }
  catch (e: any) { if (e.code === "ENOENT") return null; throw new Error("Codex 会话记录读取失败，请检查设备状态后重试。"); }
}
export function nativeSnapshot(s: any, loaded = false): any {
  return { sessionId: s?.alias ?? null, threadId: s?.native ?? null, loaded, model: s?.appliedModel ?? (s?.native ? s?.model : null), effort: s?.appliedEffort ?? s?.effort ?? null, mode: s?.mode ?? "default", appliedMode: s?.appliedMode ?? null, turns: s?.count ?? 0, tokenUsage: s?.tokenUsage ?? null, goal: s?.goal ?? null };
}
