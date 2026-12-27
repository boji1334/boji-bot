import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { CodexTextStream, mergeAssistantText, type AssistantTextUpdate } from "../src/agent/reply-stream.js";
import { CodexHarness } from "../src/agent/codex.js";
import { ControlChannel } from "../src/agent/control.js";
import { ActivityLog } from "../src/agent/activity.js";
import { AgentHost } from "../src/agent/host.js";
import { TurnSaid } from "../src/core/runtime.js";
import { LiveTurn } from "../src/web/live.js";
import { opEvent } from "../src/web/sse-reply.js";
// @ts-expect-error Native browser module.
import { reduceLiveReply } from "../ui/lib/live-reply.js";
// @ts-expect-error Native browser module.
import { visibleAssistantText } from "../ui/lib/assistant-stream.js";
// @ts-expect-error Native browser module.
import { chronologicalItems } from "../ui/lib/chat-timeline.js";
// @ts-expect-error Entry proxy is a native JavaScript module.
import { compactEvents, compactLive } from "../deploy/chat-fast-transport.mjs";
const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const p of roots.splice(0)) {
  if (path.dirname(p) !== path.resolve(os.tmpdir())) throw Error("Unexpected fixture root");
  fs.rmSync(p, { recursive: true, force: true });
} });
function stream() { const updates: AssistantTextUpdate[] = []; return { updates, native: new CodexTextStream((_id, update) => updates.push(update)) }; }
function update(extra = {}): AssistantTextUpdate { return { id: "message", turnId: "native-turn", phase: "final_answer", at: 100, updatedAt: 101, offset: 0, delta: "第一段", version: 1, status: "streaming", ...extra }; }

describe("native text streaming", () => {
  it("delivers the first real delta immediately and coalesces later deltas without losing Unicode", () => {
    vi.useFakeTimers(); const { native, updates } = stream();
    native.start("root", "turn", "item", "commentary");
    native.delta("root", "turn", "item", "我先");
    expect(updates).toHaveLength(1); expect(updates[0].phase).toBe("commentary");
    for (const ch of "检查 GPU 🦊。") native.delta("root", "turn", "item", ch);
    expect(updates).toHaveLength(1); vi.advanceTimersByTime(60); expect(updates).toHaveLength(2);
    const message = updates.reduce((p, u) => mergeAssistantText(p, u), undefined as any);
    expect(message.text).toBe("我先检查 GPU 🦊。"); expect(updates[1].offset).toBe(2);
    native.close();
  });
  it("ends an item immediately even while its turn and persistent goal are still running", () => {
    vi.useFakeTimers(); const { native, updates } = stream();
    native.delta("root", "turn", "item", "draft"); native.delta("root", "turn", "item", " pending");
    native.complete("root", "turn", "item", "Exact completed answer.", "final_answer");
    expect(updates.at(-1)).toMatchObject({ text: "Exact completed answer.", status: "complete" });
    const count = updates.length; vi.advanceTimersByTime(1000);
    native.complete("root", "turn", "item", "duplicate"); native.delta("root", "turn", "item", "late");
    expect(updates).toHaveLength(count); native.close();
  });
  it("keeps identical item IDs independent across native turns and child threads", () => {
    const { native, updates } = stream();
    native.delta("root", "one", "same", "one"); native.complete("root", "one", "same", "one");
    native.delta("root", "two", "same", "two"); native.delta("child", "two", "same", "child");
    expect(updates.map(x => x.delta)).toEqual(["one", "", "two", "child"]); native.close();
  });
  it("preserves an interrupted draft without calling it complete and cleans pending timers", () => {
    vi.useFakeTimers(); const { native, updates } = stream(); native.delta("root", "turn", "item", "已收到的内容");
    native.delta("root", "turn", "item", "尚未结束"); native.finishTurn("root", "turn");
    expect(updates.at(-1)).toMatchObject({ status: "interrupted", text: "已收到的内容尚未结束" });
    native.delta("root", "new-turn", "next", "next"); native.delta("root", "new-turn", "next", " buffered");
    const count = updates.length; native.close(); vi.advanceTimersByTime(1000); expect(updates).toHaveLength(count);
  });
  it("bounds completed identities while retaining only active text buffers", () => {
    const { native } = stream(); for (let i = 0; i < 700; i++) native.complete("root", String(i), "item", "done");
    expect((native as any).pending.size).toBe(0); expect((native as any).completed.size).toBe(512); native.close();
  });
});

describe("app-server adapter event contract", () => {
  it("separates text deltas from command stdout and preserves exit code and original turn", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-stream-adapter-")); roots.push(root);
    const h = new CodexHarness({ home: root, cwd: root, model: "fixture", env: {}, scripts: path.resolve("connector"), runtimeDir: root, control: new ControlChannel(), permission: "ask", prompt: () => "fixture", requestApproval: async () => ({ approved: false }) });
    h.session("chat"); const session = (h as any).sessions.get("chat"); session.native = "root";
    const events: any[] = []; h.client.subscribe((n: any) => events.push(n.params?.event));
    const notify = (method: string, extra: any) => (h as any).notification(method, { threadId: "root", turnId: "original-turn", ...extra });
    try {
      notify("turn/started", { turn: { id: "original-turn" } });
      notify("item/started", { item: { type: "agentMessage", id: "commentary", phase: "commentary" } });
      notify("item/agentMessage/delta", { itemId: "commentary", delta: "正在检查" });
      expect(events.find(e => e?.type === "assistant/stream").data).toMatchObject({ id: "commentary", turnId: "original-turn", phase: "commentary", delta: "正在检查" });
      notify("item/completed", { item: { type: "agentMessage", id: "commentary", phase: "commentary", text: "正在检查。" } });
      notify("item/started", { item: { type: "commandExecution", id: "command", command: "fixture" } });
      notify("item/commandExecution/outputDelta", { itemId: "command", delta: "epoch 1/200" });
      notify("item/completed", { item: { type: "commandExecution", id: "command", status: "completed", exitCode: 0, aggregatedOutput: "epoch 200/200" } });
      expect(events.find(e => e?.type === "tool/output").data.delta).toBe("epoch 1/200");
      expect(events.find(e => e?.type === "tool/result").data.exitCode).toBe(0);
      expect(events.filter(e => e?.type === "codex/progress")).toHaveLength(0);
    } finally { await h.close(); }
  });
});

describe("host observer text routing", () => {
  it("forwards root item deltas immediately, keeps canonical answers and isolates child text", () => {
    const host = Object.create(AgentHost.prototype), onMessage = vi.fn(), onInterim = vi.fn();
    const { st, onNotification } = host.tracker("root", { limits: { window: 1000, maxTokens: 500 } }, { onMessage, onInterim });
    const send = (id: string, type: string, data: any) => onNotification({ method: "session.event", params: { sessionId: id, event: { type, data } } });
    send("root", "assistant/stream", update()); expect(onMessage).toHaveBeenCalledWith(update());
    send("child", "assistant/stream", update({ delta: "child text" })); expect(onMessage).toHaveBeenCalledTimes(1);
    send("root", "assistant/message", { message: { phase: "commentary", content: [{ type: "text", text: "检查完成。" }] } });
    send("root", "assistant/message", { message: { phase: "final_answer", content: [{ type: "text", text: "最终结果" }] } });
    expect(onInterim).toHaveBeenCalledWith("检查完成。"); expect(st.answers).toEqual(["最终结果"]);
  });
});

describe("browser text projection and reconnect", () => {
  it("uses the same version/offset reducer on server and browser, including duplicate frames and terminal corrections", async () => {
    const turn = new LiveTurn("conv", "bot", "input", 0); let view: any = { text: "" };
    turn.subscribe((name, data) => { view = reduceLiveReply(view, name, data); });
    for (const u of [update(), update(), update({ offset: 3, delta: "🦊第二段", version: 2 }), update({ offset: 0, delta: "", text: "最终文本", version: 3, status: "complete" }), update({ version: 2 })]) {
      await turn.apply({ type: "assistant.stream", update: u });
    }
    expect(view.assistantMessages).toEqual(turn.snapshot().assistantMessages);
    expect(view.assistantMessages[0].text).toBe("最终文本");
    expect(opEvent({ type: "assistant.stream", update: update() })).toEqual(["assistant", update()]);
  });
  it("restores a disconnected draft from a snapshot, then appends only unseen text", async () => {
    const turn = new LiveTurn("conv", "bot", "input", 0);
    await turn.apply({ type: "assistant.stream", update: update() });
    let view = reduceLiveReply({}, "snapshot", turn.snapshot());
    view = reduceLiveReply(view, "assistant", update());
    const next = update({ offset: 3, delta: "继续", version: 2 });
    await turn.apply({ type: "assistant.stream", update: next }); view = reduceLiveReply(view, "assistant", next);
    expect(view.assistantMessages[0].text).toBe("第一段继续");
    expect(view.assistantMessages).toEqual(turn.snapshot().assistantMessages);
  });
  it("repairs a missing prefix from authoritative completion without inventing gap text", () => {
    let view = reduceLiveReply({}, "assistant", update({ offset: 100 }));
    expect(view.assistantMessages[0].text).toBe("");
    view = reduceLiveReply(view, "assistant", update({ text: "完整回复", status: "complete", version: 3 }));
    expect(view.assistantMessages[0].text).toBe("完整回复");
  });
  it("replaces completed commentary with canonical interim text and final drafts with saved text", async () => {
    const turn = new LiveTurn("conv", "bot", "input", 0); const said = new TurnSaid(turn);
    said.observer.onMessage(update({ phase: "commentary" }));
    expect(turn.snapshot().assistantMessages).toHaveLength(1);
    said.observer.onMessage(update({ phase: "commentary", status: "complete", version: 2, text: "第一段" }));
    said.observer.onInterim("第一段"); expect(turn.snapshot().assistantMessages).toBeUndefined();
    said.observer.onMessage(update({ id: "final" }));
    await turn.apply({ type: "stream.finish", text: "完整回复", messageId: 7 });
    expect(turn.snapshot()).toMatchObject({ text: "完整回复", interim: ["第一段"] });
    expect(turn.snapshot().assistantMessages).toBeUndefined();
    const view = reduceLiveReply({ assistantMessages: [update()] }, "text", { text: "完整回复", final: true });
    expect(view.assistantMessages).toEqual([]);
  });
  it("retains completed answers in original order if later work fails without duplicating successful saved answers", () => {
    const said = new TurnSaid({ apply: async () => undefined });
    said.observer.onInterim("开始检查");
    const final = update({ status: "complete", text: "已经完成的结果表", version: 2 });
    said.observer.onMessage(final); said.observer.onMessage(final);
    said.observer.onInterim("后续还在执行");
    expect(said.received).toEqual(["开始检查", "已经完成的结果表", "后续还在执行"]);
    expect(said.reply("已经完成的结果表", "empty")).toEqual({ text: "已经完成的结果表", interim: ["开始检查", "后续还在执行"] });
  });
  it("avoids duplicates with the existing native completion journal while preserving distinct messages", () => {
    const first = { ...update(), text: "结果表", status: "complete" };
    const item = { assistantMessages: [first, { ...first, id: "second", text: "另一段" }], nativeReplies: [{ id: "native-turn", text: "结果表" }] };
    expect(visibleAssistantText(item).map((m: any) => m.text)).toEqual(["另一段"]);
  });
  it("keeps streaming messages on their original side of accepted input anchors", () => {
    const original = { kind: "msg", id: "original", role: "assistant", text: "", interim: [], live: true, at: 100, turn: "web-turn", assistantMessages: [{ ...update(), text: "之前的回复" }, { ...update(), id: "after", at: 300, text: "之后的回复" }], interruptions: [{ id: "hint", startedAt: 200, userText: "补充", interimCount: 0, fileCount: 0, text: "", activityIds: [] }] };
    const split = chronologicalItems([original]);
    expect(split.map((i: any) => i.role)).toEqual(["assistant", "user", "assistant"]);
    expect(split[0].assistantMessages[0].text).toBe("之前的回复"); expect(split[2].assistantMessages[0].text).toBe("之后的回复");
  });
});

describe("command stdout visibility and bounded traffic", () => {
  it("flushes the first output immediately and a trailing burst within 200 ms even if the command becomes silent", () => {
    vi.useFakeTimers(); const changes: any[] = [], log = new ActivityLog(s => changes.push(s));
    log.apply("tool/call", { callId: "command", name: "bash" }, 1000);
    log.apply("tool/output", { itemId: "command", delta: "epoch 1\n" }, 1001);
    expect(changes.at(-1).output).toBe("epoch 1\n");
    log.apply("tool/output", { itemId: "command", delta: "epoch 2\n" }, 1002);
    expect(changes.at(-1).output).not.toContain("epoch 2"); vi.advanceTimersByTime(200);
    expect(changes.at(-1).output).toContain("epoch 2"); expect(changes.at(-1).updatedAt).toBe(1002);
    log.end("fixture stopped", 2000);
  });
  it("preserves whitespace between chunks, redacts split keys and strips terminal escape codes", () => {
    vi.useFakeTimers(); const log = new ActivityLog(); log.apply("tool/call", { callId: "c", name: "bash" }, 1000);
    for (const [i, delta] of ["sk-", "fixture-secret", "\n", "\u001b[31mred\u001b[0m"].entries()) log.apply("tool/output", { itemId: "c", delta }, 1001 + i);
    vi.advanceTimersByTime(200); expect(log.last?.output).toBe("sk-f***\nred"); log.end("stop");
  });
  it("flushes pending output on completion, preserves exact exit status, and sends no delayed running update", () => {
    vi.useFakeTimers(); const changes: any[] = [], log = new ActivityLog(s => changes.push(s));
    log.apply("tool/call", { callId: "c", name: "bash" }, 1000);
    log.apply("tool/output", { itemId: "c", delta: "before" }, 1001);
    log.apply("tool/output", { itemId: "c", delta: " after" }, 1002);
    log.apply("tool/result", { exitCode: 2, message: { toolCallId: "c", isError: true, content: [{ type: "text", text: "final failure" }] } }, 1003);
    expect(log.last).toMatchObject({ status: "error", exitCode: 2, output: "final failure" });
    const count = changes.length; vi.advanceTimersByTime(1000); expect(changes).toHaveLength(count);
  });
  it("keeps only recent output for visible commands in snapshots and leaves historical payloads lazy", () => {
    const steps = Array.from({ length: 500 }, (_, i) => ({ id: String(i), kind: "tool", title: "bash", status: i === 499 ? "running" : "ok", input: "input ".repeat(1000), output: "line\n".repeat(3000), outputTail: "line\n".repeat(400), outputChars: 15000 }));
    const original = JSON.stringify(steps), compact = compactLive({ steps, text: "" });
    expect(compact.steps.filter((s: any) => s.outputPreview)).toHaveLength(1);
    expect(compact.steps[499].outputPreview).toHaveLength(2000);
    expect(JSON.stringify(compact).length).toBeLessThan(120000);
    expect(JSON.stringify(steps)).toBe(original);
  });
  it("passes assistant deltas byte-for-byte through compact SSE while exposing only bounded command tails", async () => {
    const assistant = "event: assistant\ndata: " + JSON.stringify(update()) + "\n\n";
    const activity = "event: activity\ndata: " + JSON.stringify({ id: "c", kind: "tool", title: "bash", status: "running", output: "x".repeat(30000), outputTail: "recent output", input: "private input" }) + "\n\n";
    let text = ""; for await (const chunk of Readable.from([Buffer.from(assistant + activity)]).pipe(compactEvents())) text += String(chunk);
    expect(text).toContain(assistant); expect(text).toContain('"outputPreview":"recent output"'); expect(text).not.toContain("private input"); expect(text.length).toBeLessThan(2500);
  });
});
