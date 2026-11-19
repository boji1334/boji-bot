import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { goalChange, cachedGoal } from "../src/agent/goals.js";
import { CodexHarness } from "../src/agent/codex.js";
import { ControlChannel } from "../src/agent/control.js";
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });
function harness() {
 const home = fs.mkdtempSync(path.join(os.tmpdir(), "boji-goals-")); roots.push(home);
 const h = new CodexHarness({ home, cwd: home, model: "test-model", env: {}, scripts: "connector", runtimeDir: "dsh-runtime", control: new ControlChannel(), permission: "full", prompt: () => "fixture", requestApproval: async () => ({ approved: false }) });
 return { h, home };
}
describe("native goal admission and persistence", () => {
 it("validates objective and budget without inventing a default budget", () => { expect(goalChange({ action: "set", objective: "  test  " })).toEqual({ action: "set", objective: "test" }); expect(goalChange({ action: "resume", tokenBudget: 1000 })).toEqual({ action: "resume", tokenBudget: 1000 }); });
 it.each([null, {}, { action: "usageLimited" }, { action: "set", objective: "" }, { action: "set", objective: "x".repeat(10001) }, { action: "resume", tokenBudget: -1 }, { action: "resume", tokenBudget: 1.5 }, { action: "set", objective: "x", tokenBudget: "100" }])("rejects malformed goal changes %j", value => expect(() => goalChange(value)).toThrow());
 it("reads an empty cache without starting native Codex", async () => { const { h, home } = harness(); const rpc = vi.spyOn(h, "request"); expect(cachedGoal(home, "absent")).toBe(null); expect(await h.goal("absent")).toEqual({ goal: null, synced: false }); expect(rpc).not.toHaveBeenCalled(); });
 it("forwards native goal APIs and saves only native-confirmed state", async () => {
  const { h, home } = harness(); const s = h.session("alias");
  const native = { threadId: "thread-fixture", objective: "native goal", status: "active", tokenBudget: 1200, tokensUsed: 50, timeUsedSeconds: 1 };
  const rpc = vi.spyOn(h, "request").mockImplementation(async (method: string) => method === "thread/start" ? { thread: { id: "thread-fixture" } } : method === "thread/goal/set" || method === "thread/goal/get" ? { goal: native } : { cleared: true });
  const result = await h.goal(s.id, { action: "set", objective: "native goal", tokenBudget: 1200 });
  expect(result).toEqual({ goal: native, synced: true }); expect(rpc).toHaveBeenCalledWith("thread/goal/set", { threadId: native.threadId, status: "active", origin: "user", objective: native.objective, tokenBudget: 1200 });
  expect(cachedGoal(home, s.id)).toEqual(native);
  const restored = harness().h; // A separate fixture cannot see this goal.
  expect(await restored.goal(s.id)).toEqual({ goal: null, synced: false });
  (h as any).sessions.get(s.id).loaded = false; rpc.mockClear(); expect(await h.goal(s.id)).toEqual({ goal: native, synced: false }); expect(rpc).not.toHaveBeenCalled();
  (h as any).sessions.get(s.id).loaded = true; await h.goal(s.id, { action: "clear" }); expect(cachedGoal(home, s.id)).toBe(null); expect(rpc).toHaveBeenCalledWith("thread/goal/clear", { threadId: native.threadId, origin: "user" });
 });
 it("persists native goal-update notifications and counts autonomous turns", () => {
  const { h, home } = harness(); h.session("alias"); const s = (h as any).sessions.get("alias"); s.native = "native-fixture";
  const events: any[] = []; h.client.subscribe((n: any) => events.push(n));
  (h as any).notification("thread/goal/updated", { threadId: s.native, goal: { status: "complete", tokensUsed: 19, objective: "done" } });
  expect(cachedGoal(home, "alias").status).toBe("complete");
  for (const id of ["turn-1", "turn-2"]) { (h as any).notification("turn/started", { threadId: s.native, turn: { id } }); (h as any).notification("turn/completed", { threadId: s.native, turn: { id, status: "completed" } }); }
  expect(events.filter(n => n.params?.event?.type === "turn/start").map(n => n.params.event.data.turn)).toEqual([1, 2]);
  expect(s.turn).toBeUndefined(); expect((h as any).activeTurns.size).toBe(0);
 });
});
