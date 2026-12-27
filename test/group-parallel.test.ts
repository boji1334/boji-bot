import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { beforeEach, afterEach, it, expect } from "vitest";
import { Store, groupPeer } from "../src/store/db.js";
import { LiveTurns, type LiveTurn } from "../src/web/live.js";
import { GroupWeb } from "../src/web/group-service.js";
import type { App } from "../src/app.js";

let store: Store, live: LiveTurns, service: GroupWeb, server: http.Server, origin: string, dir: string, groupId: string;
let turns: Array<{ turn: LiveTurn; finish(text?: string): void }>;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "boji-group-parallel-"));
  store = new Store(path.join(dir, "db.sqlite"));
  store.createBot({ id: "a", name: "小红" }); store.createBot({ id: "b", name: "小蓝" });
  groupId = store.createGroup("并行验收", ["a", "b"]).id;
  live = new LiveTurns(store); turns = [];
  service = new GroupWeb({ app: { store, tasks: {groupBackground: {isReceipt: () => false, linkForeground() {}, latest: () => 0}}, config: { llm: { defaultModel: "global/model" } } } as unknown as App, live, publicMessage: (m) => m, publicApproval: (r) => r,
    stopConversation: (id) => live.stop(id) > 0,
    runLive: async (turn) => {
      await turn.apply({ type: "stream.update", text: turn.botId + " 独立输出" });
      await new Promise<void>((resolve) => {
        const finish = (text = turn.botId + " 完成") => { store.addMessage(turn.conversationId, "assistant", text); live.end(turn, "done", {}); resolve(); };
        turns.push({ turn, finish });
        turn.abort.signal.addEventListener("abort", () => finish("已停止"), { once: true });
      });
    },
  });
  server = http.createServer((req, res) => { service.api(req, res, new URL(req.url!, "http://local")).catch((e) => { if (!res.headersSent) res.writeHead(e.status || 500).end(JSON.stringify({ error: e.message })); }); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as any).port}/amb/api/groups/${groupId}`;
});
afterEach(async () => {
  service.stopAll();
  await new Promise((r) => setTimeout(r, 5));
  server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r()));
  store.close(); fs.rmSync(dir, { recursive: true, force: true });
});
const req = async (suffix = "", body?: unknown, method = "POST") => {
  const r = await fetch(origin + suffix, body === undefined ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json() as any };
};
it("rejects unavailable Orca recipients before saving the group message", async () => {
  const response = await req("/messages", { text: "@已离群 请看看" });
  expect(response.status).toBe(400);
  expect(store.listGroupMessages(groupId)).toHaveLength(0);
  expect(turns).toHaveLength(0);
});
const start = async () => { await req("/messages", { text: "@所有人 分别处理" }); await expect.poll(() => turns.length).toBe(2); };
it("starts three peer checks while the sender is active and resumes it once after all three replies", async () => {
  store.createBot({ id: "c", name: "C" });
  store.createBot({ id: "d", name: "D" });
  store.updateGroup(groupId, { members: ["a", "b", "c", "d"] });
  await req("/messages", { text: "@小红 请三人独立核对" });
  await expect.poll(() => turns.length).toBe(1);
  const [sender] = service.groups.deliveries.pending(groupId, "started");
  for (const to of ["小蓝", "C", "D"]) {
    const receipt = service.groups.sendPeer(groupId, "a", {
      room_turn: sender.id, type: "question", to, message: `check ${to}`,
    });
    expect(receipt.error).toBeUndefined();
  }
  expect(service.groups.currentIds(groupId).sort()).toEqual(["a", "b", "c", "d"]);
  await expect.poll(() => turns.length).toBe(4);
  turns[0].finish("waiting");
  turns[3].finish("D checked");
  turns[1].finish("B checked");
  await expect.poll(() => service.groups.currentIds(groupId)).toEqual(["c"]);
  expect(turns).toHaveLength(4);
  turns[2].finish("C checked");
  await expect.poll(() => turns.length).toBe(5);
  expect(turns[4].turn.botId).toBe("a");
  turns[4].finish("combined");
  await expect.poll(() => service.groups.isRunning(groupId)).toBe(false);
  expect(turns).toHaveLength(5);
});
it("persists a model for one member in one group and uses its conversation for the next turn", async () => {
  const direct = store.ensureConversation("a", "web", "console");
  store.setConversationModel(direct.id, "direct/model");
  expect((await req()).data.memberModels).toEqual([
    { botId: "a", model: "", effective: "global/model" },
    { botId: "b", model: "", effective: "global/model" },
  ]);
  expect((await req("/model", { botId: "outside", model: "invalid" }, "PUT")).status).toBe(400);
  expect((await req("/model", { botId: "a", model: {} }, "PUT")).status).toBe(400);
  expect((await req("/model", { botId: "a", model: " provider/model " }, "PUT")).status).toBe(200);
  expect((await req()).data.memberModels[0]).toEqual({ botId: "a", model: "provider/model", effective: "provider/model" });
  expect(store.getConversation(direct.id)?.model).toBe("direct/model");
  expect(store.getConversation(`b:web:${groupPeer(groupId)}`)).toBeUndefined();
  await req("/messages", { text: "@小红 回复" });
  await expect.poll(() => turns.length).toBe(1);
  expect(store.getConversation(turns[0].turn.conversationId)?.model).toBe("provider/model");
  expect((await req("/model", { botId: "a", model: "" }, "PUT")).data.memberModels[0].effective).toBe("global/model");
});
it("GET 恢复全部回合，结束 A 保留 B，历史不重复", async () => {
  await start();
  let d = (await req()).data;
  expect(d.group.currentIds).toEqual(["a", "b"]);
  expect(d.lives.map((x: any) => x.botId)).toEqual(["a", "b"]);
  expect(new Set(d.lives.map((x: any) => x.turnId)).size).toBe(2);
  store.addMessage(turns[1].turn.conversationId, "assistant", "B 临时保存");
  expect((await req()).data.messages.map((m: any) => m.content)).not.toContain("B 临时保存");
  turns[0].finish(); await expect.poll(() => service.groups.currentIds(groupId)).toEqual(["b"]);
  d = (await req()).data;
  expect(d.lives).toHaveLength(1); expect(d.lives[0].botId).toBe("b");
  expect(d.messages.filter((m: any) => m.content === "a 完成")).toHaveLength(1);
});
it("SSE 快照及文本、活动、附件、审批、停止、结束事件各自带身份", async () => {
  await start();
  const ac = new AbortController(), events: any[] = [];
  const response = await fetch(origin + "/live", { signal: ac.signal });
  const reader = response.body!.getReader(); let buffer = "";
  const reading = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) break; buffer += new TextDecoder().decode(value); const blocks = buffer.split("\n\n"); buffer = blocks.pop()!; for (const block of blocks) { const event = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1]; if (event && data) events.push({ event, data: JSON.parse(data) }); } } })();
  await expect.poll(() => events.filter((e) => e.event === "turn").length).toBe(2);
  const a = turns[0].turn, b = turns[1].turn;
  await a.apply({ type: "interim", text: "A 中间进展" });
  await b.apply({ type: "stream.update", text: "B 独立更新" });
  await b.apply({ type: "interactive", kind: "ask_user", prompt: "B 的问题", requestId: "B-approval" });
  await a.apply({ type: "activity", step: { id: "A-step", kind: "tool", label: "A 检查", state: "running", startedAt: Date.now() } as any });
  const file = path.join(dir, "A.txt"); fs.writeFileSync(file, "A");
  await a.apply({ type: "file", path: file, name: "A.txt" });
  await req("/stop", { botId: "a" });
  await expect.poll(() => events.some((e) => e.event === "turnEnd")).toBe(true);
  for (const event of ["interim", "text", "prompt", "activity", "file", "stopping", "turnEnd"]) {
    const e = events.find((x) => x.event === event);
    expect(e, event).toBeTruthy();
    expect(e.data).toMatchObject({ turnId: event === "text" || event === "prompt" ? b.id : a.id, botId: event === "text" || event === "prompt" ? "b" : "a", conversationId: expect.any(String) });
  }
  expect((await req()).data.lives[0].botId).toBe("b");
  ac.abort(); await reading.catch(() => {});
  const reconnect = await fetch(origin + "/live");
  const reconnectReader = reconnect.body!.getReader();
  const initial = new TextDecoder().decode((await reconnectReader.read()).value);
  expect(initial).toContain("B 独立更新"); expect(initial).toContain("B-approval"); expect(initial).not.toContain(a.id);
  await reconnectReader.cancel();
});
it("单停与全停分别作用于对应成员，非法成员不会停其它任务", async () => {
  await start();
  expect((await req("/stop", { botId: "outside" })).status).toBe(400);
  expect(service.groups.currentIds(groupId)).toHaveLength(2);
  await req("/stop", { botId: "a" });
  await expect.poll(() => service.groups.currentIds(groupId)).toEqual(["b"]);
  expect(turns[1].turn.abort.signal.aborted).toBe(false);
  await req("/stop", {});
  await expect.poll(() => service.groups.isRunning(groupId)).toBe(false);
});

