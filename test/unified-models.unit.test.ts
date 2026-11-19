import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BotRuntime, type RuntimeOptions } from "../src/core/runtime.js";
import { Store } from "../src/store/db.js";
import { ApprovalCenter } from "../src/agent/approvals.js";
import { normalizeSettings } from "../src/agent/settings.js";
import type { AgentManager } from "../src/agent/manager.js";
import type { InboundEvent, OutboundOp } from "../src/core/types.js";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0)) close(); });
function fixture(generate?: RuntimeOptions["generateImage"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-unified-"));
  const store = new Store(":memory:"); const bot = store.createBot({ name: "Boji", defaultModel: "chat-model" });
  const approvals = new ApprovalCenter(store);
  cleanups.push(() => { approvals.stop(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const agent = { available: true, approvals, settings: (id: string) => normalizeSettings(store.getBot(id)?.settings), host: vi.fn(() => ({ workspace: dir })), runTurn: vi.fn(), canSteer: vi.fn(() => true), steer: vi.fn(), stopTurn: vi.fn(() => false) };
  const chat = vi.fn(async () => "chat reply");
  const image = vi.fn(generate ?? (async () => [{ path: path.join(dir, "image.png"), name: "image.png" }]));
  const runtime = new BotRuntime({ store, agent: agent as unknown as AgentManager, models: { listModels: async () => ["chat-model"], streamChat: chat }, defaultModel: () => "chat-model", extraModels: () => ["image-model"], modelKind: (m) => m === "image-model" ? "image" : m === "disabled-model" ? "unavailable" : "chat", generateImage: image, contextMessages: 30, contextChars: 10000 });
  const conv = store.ensureConversation(bot.id, "web", "console"); store.setConversationModel(conv.id, "image-model");
  const ops: OutboundOp[] = [];
  const event: InboundEvent = { receivedAt: Date.now(), id: "first", botId: bot.id, channel: "web", conversation: { id: "console", kind: "dm" }, sender: { id: "console" }, parts: [{ type: "text", text: "draw a cat" }], replyHandle: {} };
  const send = (ev = event, signal?: AbortSignal) => runtime.handle(ev, { apply: async (op) => { ops.push(op); } }, { signal });
  return { dir, store, bot, agent, approvals, runtime, image, chat, conv, event, ops, send };
}

describe("unified composer model routing", () => {
  it("bypasses a live agent and the chat model when an image model is explicitly selected", async () => {
    const f = fixture(); await f.send();
    expect(f.image).toHaveBeenCalledOnce(); expect(f.image.mock.calls[0][0]).toMatchObject({ model: "image-model", prompt: "draw a cat" });
    expect(f.agent.runTurn).not.toHaveBeenCalled(); expect(f.chat).not.toHaveBeenCalled();
    expect(f.ops.some((o) => o.type === "file" && o.name === "image.png")).toBe(true);
    expect(f.store.listMessages(f.conv.id).at(-1)?.files).toEqual([path.join(f.dir, "image.png")]);
    expect(f.runtime.busySince(f.conv.id)).toBeUndefined(); expect(f.ops.at(-1)).toEqual({ type: "typing", on: false });
  });
  it("uses the bot's selected image default too, not an independent image-tool default", async () => {
    const f = fixture(); f.store.setConversationModel(f.conv.id, ""); f.store.updateBot(f.bot.id, { defaultModel: "image-model" });
    await f.send(); expect(f.image.mock.calls[0][0].model).toBe("image-model"); expect(f.chat).not.toHaveBeenCalled();
  });
  it("never retries or falls back to chat when image generation fails", async () => {
    const f = fixture(async () => { throw Error("fixture rejected"); }); await f.send();
    expect(f.image).toHaveBeenCalledOnce(); expect(f.chat).not.toHaveBeenCalled(); expect(f.agent.runTurn).not.toHaveBeenCalled();
    expect(f.store.listMessages(f.conv.id).at(-1)?.content).toContain("fixture rejected");
    expect(f.ops.at(-1)).toEqual({ type: "typing", on: false });
  });
  it("rejects a deselected or disconnected model without silently using another model", async () => {
    const f = fixture(); f.store.setConversationModel(f.conv.id, "disabled-model"); await f.send();
    expect(f.image).not.toHaveBeenCalled(); expect(f.chat).not.toHaveBeenCalled(); expect(f.agent.runTurn).not.toHaveBeenCalled();
    expect(JSON.stringify(f.ops)).toContain("disabled-model");
  });
  it("includes enabled image models in the same inventory used by /model", async () => {
    const f = fixture(); expect(await f.runtime.listModels()).toEqual(["chat-model", "image-model"]);
    await f.send({ ...f.event, parts: [{ type: "text", text: "/model" }] }); expect(JSON.stringify(f.ops)).toContain("image-model");
  });
  it("queues image prompts individually instead of steering them into a chat agent turn", async () => {
    let release!: () => void; const ready = new Promise<void>((r) => { release = r; });
    const f = fixture(async () => { await ready; return [{ path: "image.png", name: "image.png" }]; });
    const first = f.send(); await vi.waitFor(() => expect(f.image).toHaveBeenCalledOnce());
    const next = f.send({ ...f.event, id: "next", parts: [{ type: "text", text: "draw a dog" }] });
    await new Promise((r) => setTimeout(r, 20)); expect(f.image).toHaveBeenCalledOnce(); release(); await Promise.all([first, next]);
    expect(f.image).toHaveBeenCalledTimes(2); expect(f.agent.steer).not.toHaveBeenCalled(); expect(f.chat).not.toHaveBeenCalled();
    expect(f.store.listMessages(f.conv.id).filter((m) => m.role === "user")).toHaveLength(2);
  });
  it("propagates cancellation to the selected image request and cleans up typing state", async () => {
    let began!: () => void; const started = new Promise<void>((r) => { began = r; });
    const f = fixture(({ signal }) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true }); began(); }));
    const ac = new AbortController(), running = f.send(f.event, ac.signal); await started; ac.abort(); await running;
    expect(f.chat).not.toHaveBeenCalled(); expect(f.image).toHaveBeenCalledOnce(); expect(f.runtime.busySince(f.conv.id)).toBeUndefined();
    expect(f.ops.at(-1)).toEqual({ type: "typing", on: false }); expect(f.ops.some((o) => o.type === "file")).toBe(false);
  });
});


describe("direct image operation approval", () => {
  const request = (f: ReturnType<typeof fixture>) => new Promise<any>(resolve => {
    const off = f.approvals.listen(event => { if (event.type === "created") { off(); resolve(event.row); } });
  });
  it("request mode waits before an image request, rejects without generation, and does not grant later calls", async () => {
    const f = fixture();
    f.store.updateBot(f.bot.id, { settings: normalizeSettings({ permission: "ask" }) });
    const created = request(f); const running = f.send(); const row = await created;
    expect(row.tool).toBe("generate_image"); expect(f.image).not.toHaveBeenCalled();
    expect(f.ops.some(op => op.type === "interactive")).toBe(true);
    f.approvals.decide(row.id, false, "fixture"); await running;
    expect(f.image).not.toHaveBeenCalled();
    const second = request(f); const again = f.send({ ...f.event, id: "second" }); const another = await second;
    expect(another.id).not.toBe(row.id); expect(f.image).not.toHaveBeenCalled();
    f.approvals.decide(another.id, true, "fixture"); await again;
    expect(f.image).toHaveBeenCalledOnce();
  });
  it("stopping while approval is pending cancels it and sends no model request", async () => {
    const f = fixture(); f.store.updateBot(f.bot.id, { settings: normalizeSettings({ permission: "ask" }) });
    const ac = new AbortController(); const created = request(f); const running = f.send(f.event, ac.signal); const row = await created;
    ac.abort(); await running;
    expect(f.store.getApproval(row.id)?.status).toBe("cancelled"); expect(f.image).not.toHaveBeenCalled();
  });
  it("full mode generates without creating any operation approval", async () => {
    const f = fixture(); f.store.updateBot(f.bot.id, { settings: normalizeSettings({ permission: "full" }) });
    await f.send(); expect(f.image).toHaveBeenCalledOnce(); expect(f.approvals.pendingAll()).toEqual([]);
  });
});
